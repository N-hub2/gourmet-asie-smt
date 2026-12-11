import { computed, onMounted, onUnmounted, reactive, ref, shallowRef, watch } from 'vue'
import type { StaffSession } from '../../shared/types/auth'
import type { TableOverview } from '../../shared/types/management-read'
import { OrderAttempt, StaffFlow, canonicalPayload, catalogSchema, changeCart, createPoller, overviewSchema, refreshCart, requestFailure, type FlowLease, type CartLine, type Drink, type PendingStorage } from '../lib/waiter-orders'
import { pruneChildDrinks, type ChildDrink } from '../lib/order-recap'
import { changeNote, linesWithNotes, pruneNotes, type DrinkNote } from '../lib/order-notes'

export function useWaiterOrders(staff: StaffSession) {
  const tables = ref<TableOverview['tables']>([]), catalog = ref<Drink[]>([]), cart = ref<CartLine[]>([])
  // Which child got which free drink, and how each drink is served. Always kept consistent with the cart.
  const links = shallowRef<ChildDrink[]>([]), notes = shallowRef<DrinkNote[]>([])
  watch(cart, lines => { links.value = pruneChildDrinks(links.value, lines); notes.value = pruneNotes(notes.value, lines, links.value) }, { flush: 'sync' })
  const selectedTable = ref<string | null>(null), visitId = ref<string | null>(null)
  const step = ref<'tables' | 'catalog' | 'review'>('tables')
  const online = ref(true), stale = ref(true), loadingTables = ref(true), loadingCatalog = ref(false)
  const flow = reactive(new StaffFlow())
  const busy = computed(() => flow.phase === 'working'), sending = computed(() => flow.phase === 'sending'), loggingOut = computed(() => flow.phase === 'logging-out')
  const error = ref(''), notice = ref(''), lastValidAt = ref(''), priceChanges = ref<Record<string, number>>({})
  const unavailable = ref<string[]>([]), authIssue = ref<'none' | 'unauthorized' | 'forbidden' | 'changed'>('none')
  const sessionExpired = computed(() => authIssue.value === 'unauthorized' || authIssue.value === 'changed')
  const reviewValid = ref(false), reviewRevision = ref(0), priceAcknowledged = ref(false), receiptVisible = ref(false)
  const storage: PendingStorage = {
    getItem: key => window.sessionStorage.getItem(key), setItem: (key, value) => window.sessionStorage.setItem(key, value), removeItem: key => window.sessionStorage.removeItem(key),
  }
  const attempt = reactive(new OrderAttempt(storage, staff.id))
  const receipt = computed(() => receiptVisible.value ? attempt.receipt : null)
  const table = computed(() => tables.value.find(t => t.tableId === selectedTable.value))
  const locked = computed(() => !!attempt.pending || attempt.blocked || flow.phase !== 'ready' || authIssue.value !== 'none')
  const canAct = computed(() => online.value && !stale.value && !locked.value)
  const totalCents = computed(() => cart.value.reduce((sum, line) => sum + line.expectedPriceCents * line.quantity, 0))
  let receivedAt = 0, freshnessTimer: ReturnType<typeof setInterval> | undefined
  const get = <T>(url: string, signal?: AbortSignal) => $fetch<T, string>(url, { timeout: 10000, retry: 0, signal })
  function check(lease: FlowLease) { if (!flow.current(lease)) throw new Error('Action interrupted') }
  function failed(errorValue: unknown, fallback: string) {
    const status = requestFailure(errorValue).status
    if (status === 401 || status === 403) {
      authIssue.value = status === 401 ? 'unauthorized' : 'forbidden'
      attempt.deny(authIssue.value); receiptVisible.value = false; flow.cancel(); poller.pause(); stale.value = true
      error.value = attempt.message
    } else if (authIssue.value === 'none') error.value = fallback
  }
  const poller = createPoller({
    fetch: async signal => overviewSchema.parse(await get('/api/table-overview', signal)),
    eligible: () => flow.phase !== 'logging-out' && flow.phase !== 'ended' && authIssue.value === 'none' && navigator.onLine && document.visibilityState !== 'hidden',
    receive: data => { tables.value = data.tables; lastValidAt.value = data.serverNow; receivedAt = performance.now(); stale.value = false; loadingTables.value = false },
    error: e => { stale.value = true; loadingTables.value = false; failed(e, '') },
  })
  async function authenticate(lease: FlowLease) {
    const current = await get<StaffSession>('/api/auth/me', lease.signal)
    check(lease)
    if (!attempt.authorize(current.id, current.role)) {
      authIssue.value = 'changed'; receiptVisible.value = false; poller.pause(); stale.value = true
      error.value = 'Le compte a changé. Reconnectez-vous avant de continuer.'
      throw new Error('Account changed')
    }
  }
  async function loadCatalog(lease: FlowLease) {
    loadingCatalog.value = true
    try {
      const rows = catalogSchema.parse(await get('/api/catalog', lease.signal)); check(lease)
      if (rows.length >= 1000 || new Set(rows.map(row => row.variantId)).size !== rows.length) throw new Error('Incomplete catalogue')
      catalog.value = rows
    } finally { if (flow.current(lease)) loadingCatalog.value = false }
  }
  async function selectTable(id: string) {
    if (!canAct.value) return
    const target = tables.value.find(t => t.tableId === id)
    if (!target?.active) return
    const lease = flow.begin('working'); if (!lease) return
    error.value = ''; notice.value = ''; cart.value = []; priceChanges.value = {}; unavailable.value = []; reviewValid.value = false
    try {
      await authenticate(lease)
      let opened = target.visitId
      if (!opened) {
        try {
          const visit = await $fetch<{ id: string }, string>(`/api/tables/${id}/visits`, { method: 'POST', body: {}, timeout: 10000, retry: 0, signal: lease.signal })
          check(lease); opened = visit.id
        } catch (e) {
          check(lease)
          if ([401, 403].includes(requestFailure(e).status ?? 0)) throw e
          // Resolve an ambiguous creation by reading; never blindly repeat POST.
          await poller.refresh(); check(lease)
          opened = tables.value.find(t => t.tableId === id && t.active)?.visitId ?? null
          if (!opened || stale.value) throw e
          notice.value = requestFailure(e).status === 409 ? 'La visite a été ouverte par un collègue. Vous utilisez la visite en cours.' : 'La visite en cours a été retrouvée.'
        }
      }
      selectedTable.value = id; visitId.value = opened
      await loadCatalog(lease); check(lease); step.value = 'catalog'
    } catch (e) { if (flow.current(lease)) failed(e, 'Ouverture impossible. Actualisez les tables avant de réessayer.') }
    finally { flow.finish(lease) }
  }
  function quantity(drink: Drink, value: number) {
    if (locked.value) return
    try { cart.value = changeCart(cart.value, drink, value); priceChanges.value = {}; error.value = ''; reviewValid.value = false }
    catch (e) { error.value = (e as Error).message }
  }
  function acceptNotes(nextNotes: DrinkNote[], nextLinks: ChildDrink[]) {
    if (locked.value) return
    try { canonicalPayload(linesWithNotes(cart.value, nextNotes, nextLinks)); notes.value = nextNotes; links.value = nextLinks; error.value = '' }
    catch { error.value = 'Cette note ne peut pas être ajoutée : trop de notes différentes sur cette commande.' }
  }
  const setNote = (next: DrinkNote, old?: DrinkNote) => acceptNotes(changeNote(notes.value, next, old), links.value)
  const setChildNote = (link: ChildDrink, text: string) => acceptNotes(notes.value, links.value.map(item => item === link ? { formula: link.formula, drink: link.drink, ...(text ? { note: text } : {}) } : item))
  function reprice() {
    const refreshed = refreshCart(cart.value, catalog.value)
    unavailable.value = refreshed.filter(line => !line.available).map(line => line.variantId)
    priceChanges.value = Object.fromEntries(refreshed.filter(line => line.expectedPriceCents !== line.previousPriceCents).map(line => [line.variantId, line.previousPriceCents]))
    priceAcknowledged.value = false
    cart.value = refreshed.map(({ variantId, quantity, expectedPriceCents }) => ({ variantId, quantity, expectedPriceCents }))
  }
  async function review() {
    if (!canAct.value || !cart.value.length) return
    const lease = flow.begin('working'); if (!lease) return
    error.value = ''; reviewValid.value = false
    try {
      await authenticate(lease); await loadCatalog(lease); check(lease); reprice()
      if (unavailable.value.length) { error.value = 'Une boisson est indisponible. Retirez-la du panier avant de continuer.'; return }
      canonicalPayload(linesWithNotes(cart.value, notes.value, links.value)); reviewValid.value = true; step.value = 'review'; reviewRevision.value++
    } catch (e) { if (flow.current(lease)) failed(e, 'Le catalogue ne peut pas être vérifié. Aucun envoi effectué.') }
    finally { flow.finish(lease) }
  }
  function remove(variantId: string) {
    if (locked.value) return
    cart.value = cart.value.filter(line => line.variantId !== variantId)
    unavailable.value = unavailable.value.filter(id => id !== variantId)
    reviewValid.value = false; step.value = 'catalog'
  }
  async function send() {
    if (flow.phase !== 'ready' || !online.value || attempt.blocked || authIssue.value !== 'none') return
    if (!attempt.pending && (stale.value || !visitId.value || !selectedTable.value || step.value !== 'review' || !reviewValid.value || unavailable.value.length || (Object.keys(priceChanges.value).length && !priceAcknowledged.value))) return
    const lease = flow.begin('sending'); if (!lease) return
    error.value = ''; receiptVisible.value = false
    try {
      await authenticate(lease)
      if (!attempt.pending) attempt.prepare(selectedTable.value!, visitId.value!, linesWithNotes(cart.value, notes.value, links.value))
      const outcome = await attempt.send(async record => {
        let reply: unknown
        try {
          reply = await $fetch<unknown, string>(`/api/visits/${record.visitId}/orders`, { method: 'POST', body: record.payload, headers: { 'Idempotency-Key': record.key }, retry: 0, timeout: 10000, signal: lease.signal })
        } catch (e) {
          check(lease)
          // Only a definitive rejection from the same authenticated identity may clear tracking.
          if (requestFailure(e).code === 'PRICE_CHANGED') await authenticate(lease)
          throw e
        }
        await authenticate(lease); check(lease); return reply
      })
      check(lease)
      if (outcome === 'confirmed') { receiptVisible.value = true; cart.value = []; priceChanges.value = {}; notice.value = ''; void poller.refresh() }
      else if (outcome === 'unauthorized' || outcome === 'forbidden') failed({ status: outcome === 'unauthorized' ? 401 : 403 }, '')
      else if (outcome === 'price-changed') {
        reviewValid.value = false; await loadCatalog(lease); check(lease); reprice()
        step.value = unavailable.value.length ? 'catalog' : 'review'; reviewValid.value = !unavailable.value.length; reviewRevision.value++
        notice.value = 'Le prix a changé. Vérifiez les nouveaux prix avant de confirmer à nouveau.'
      }
    } catch (e) { if (flow.current(lease)) failed(e, 'Vérification impossible. Conservez cet envoi et réessayez avec le même compte.') }
    finally { flow.finish(lease) }
  }
  function receiptDisplayed(id: string) {
    if (flow.phase === 'ready' && authIssue.value === 'none' && receiptVisible.value) attempt.acknowledgeReceipt(id)
  }
  async function recheckAuthorization() {
    if (authIssue.value !== 'forbidden' || !online.value) return
    const lease = flow.begin('working'); if (!lease) return
    try {
      await authenticate(lease); check(lease); authIssue.value = 'none'; error.value = ''; notice.value = 'Identité vérifiée. Vous pouvez vérifier le même envoi.'; void poller.start()
    } catch (e) { if (flow.current(lease)) failed(e, 'Vérification des droits impossible.') }
    finally { flow.finish(lease) }
  }
  async function logout() {
    if (!flow.logout()) return
    attempt.suspend(); receiptVisible.value = false; poller.pause(); stale.value = true
    notice.value = 'Déconnexion en cours. Le suivi des envois non confirmés reste conservé pour ce compte.'
    try {
      await $fetch('/api/auth/logout', { method: 'POST', body: {}, retry: 0, timeout: 10000 })
      if (flow.phase === 'logging-out') await navigateTo('/connexion')
    } catch {
      if (flow.phase === 'logging-out') { authIssue.value = 'unauthorized'; error.value = 'Déconnexion non confirmée. Reconnectez-vous avec le même compte. Le suivi est conservé.' }
    } finally { flow.dispose() }
  }
  function backToTables() {
    if (locked.value) return
    if (cart.value.length && !window.confirm('Abandonner ce panier non envoyé et revenir aux tables ?')) return
    step.value = 'tables'; cart.value = []; selectedTable.value = null; visitId.value = null; reviewValid.value = false
    receiptVisible.value = false; attempt.receipt = null; attempt.message = ''; error.value = ''; notice.value = ''; void poller.refresh()
  }
  function connectivity() {
    online.value = navigator.onLine
    if (!online.value || document.visibilityState === 'hidden' || authIssue.value !== 'none') { stale.value = true; poller.pause() }
    else { stale.value = true; void poller.start() }
  }
  onMounted(() => {
    attempt.restore()
    if (attempt.pending) {
      selectedTable.value = attempt.pending.tableId; visitId.value = attempt.pending.visitId
      cart.value = attempt.pending.payload.items.map(({ variantId, quantity, expectedPriceCents }) => ({ variantId, quantity, expectedPriceCents }))
      notes.value = attempt.pending.payload.items.flatMap(line => (line.notes ?? []).map(note => ({ variantId: line.variantId, ...note }))); step.value = 'review'
    }
    connectivity()
    window.addEventListener('online', connectivity); window.addEventListener('offline', connectivity)
    document.addEventListener('visibilitychange', connectivity)
    freshnessTimer = setInterval(() => { if (!receivedAt || performance.now() - receivedAt >= 9000) stale.value = true }, 1000)
  })
  onUnmounted(() => {
    flow.dispose(); attempt.suspend(); poller.stop(); clearInterval(freshnessTimer)
    window.removeEventListener('online', connectivity); window.removeEventListener('offline', connectivity)
    document.removeEventListener('visibilitychange', connectivity)
  })
  return { tables, catalog, cart, links, notes, setNote, setChildNote, step, table, visitId, attempt, receipt, receiptDisplayed, online, stale, loadingTables, loadingCatalog, busy, sending, loggingOut, logout, error, notice, lastValidAt, priceChanges, unavailable, sessionExpired, authIssue, recheckAuthorization, canAct, locked, reviewValid, reviewRevision, priceAcknowledged, totalCents, selectTable, quantity, remove, review, send, backToTables, edit: () => { if (!locked.value) step.value = 'catalog' }, refresh: () => poller.refresh() }
}
