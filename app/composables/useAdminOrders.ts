import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { StaffSession } from '../../shared/types/auth'
import type { TableOverview } from '../../shared/types/management-read'
import { createPoller, overviewSchema, requestFailure } from '../lib/waiter-orders'
import { MAX_KNOWN_ORDERS, adminOrdersPageSchema, appendOrders, applyDetail, canCancel, closedVisitSchema, mutationFailure, nextSteps, orderDetailSchema, reasonProblem, reconcileOrders, statusLabels, type NextStatus, type OrderDetail, type OrderStatus, type OrderSummary } from '../lib/admin-orders'

type Table = TableOverview['tables'][number]
const UNKNOWN = 'Résultat inconnu. L’état affiché vient d’être relu sur le serveur : vérifiez-le avant toute nouvelle action.'

export function useAdminOrders(staff: StaffSession) {
  const tables = ref<Table[]>([]), orders = ref<OrderSummary[]>([])
  const statusFilter = ref<OrderStatus | ''>(''), tableFilter = ref('')
  const olderCursor = ref<string | null>(null), olderLoaded = ref(false), loadingMore = ref(false)
  const selectedId = ref<string | null>(null), detail = ref<OrderDetail | null>(null), loadingDetail = ref(false), detailError = ref('')
  const online = ref(true), stale = ref(true), loading = ref(true), working = ref(false), loggingOut = ref(false)
  const error = ref(''), notice = ref(''), lastValidAt = ref('')
  const authIssue = ref<'none' | 'unauthorized' | 'forbidden'>('none')
  const cancelOpen = ref(false), cancelReason = ref(''), cancelError = ref('')
  const closeTarget = ref<Table | null>(null)
  let alive = true, receivedAt = 0, listGeneration = 0, detailGeneration = 0
  let freshnessTimer: ReturnType<typeof setInterval> | undefined

  const canAct = computed(() => online.value && !stale.value && !working.value && !loggingOut.value && authIssue.value === 'none')
  const visibleOrders = computed(() => tableFilter.value ? orders.value.filter(row => row.tableId === tableFilter.value) : orders.value)
  const canLoadMore = computed(() => !!olderCursor.value && orders.value.length < MAX_KNOWN_ORDERS)
  const selectedSummary = computed(() => orders.value.find(row => row.id === selectedId.value) ?? null)
  const nextStep = computed(() => detail.value ? nextSteps[detail.value.status] ?? null : null)
  const cancellable = computed(() => !!detail.value && canCancel(detail.value.status))
  const reviewCount = computed(() => tables.value.filter(table => table.active && table.needsReview).length)
  const get = <T>(url: string, signal?: AbortSignal) => $fetch<T, string>(url, { timeout: 10000, retry: 0, signal })
  const ordersUrl = (cursor?: string) => `/api/admin/orders?${new URLSearchParams({ limit: '50', ...(statusFilter.value ? { status: statusFilter.value } : {}), ...(cursor ? { cursor } : {}) })}`

  function denied(status: number | undefined) {
    if (status !== 401 && status !== 403) return false
    authIssue.value = status === 401 ? 'unauthorized' : 'forbidden'
    poller.pause(); stale.value = true; cancelOpen.value = false; closeTarget.value = null
    error.value = status === 401 ? 'Votre session a expiré. Reconnectez-vous pour continuer.' : 'Accès refusé. Ce tableau est réservé à l’administration.'
    return true
  }
  const poller = createPoller({
    fetch: async signal => {
      const generation = listGeneration
      const [overview, page] = await Promise.all([get('/api/table-overview', signal), get(ordersUrl(), signal)])
      return { generation, overview: overviewSchema.parse(overview), page: adminOrdersPageSchema.parse(page) }
    },
    eligible: () => alive && !loggingOut.value && authIssue.value === 'none' && navigator.onLine && document.visibilityState !== 'hidden',
    receive: data => {
      // A reply fetched for a previous filter must not repopulate the list.
      if (data.generation !== listGeneration) return
      tables.value = data.overview.tables
      orders.value = reconcileOrders(orders.value, data.page)
      if (!olderLoaded.value || !data.page.page.hasMore) { olderCursor.value = data.page.page.nextCursor; olderLoaded.value = false }
      lastValidAt.value = data.overview.serverNow; receivedAt = performance.now(); stale.value = false; loading.value = false
      const row = selectedSummary.value
      if (row && detail.value && !working.value && row.version !== detail.value.version) void loadDetail(row.id)
    },
    error: e => { stale.value = true; loading.value = false; denied(requestFailure(e).status) },
  })

  async function loadDetail(id: string) {
    const generation = ++detailGeneration
    loadingDetail.value = true; detailError.value = ''
    try {
      const reply = orderDetailSchema.parse(await get(`/api/orders/${id}`))
      if (!alive || generation !== detailGeneration || selectedId.value !== id) return false
      detail.value = reply; orders.value = applyDetail(orders.value, reply); return true
    } catch (e) {
      if (!alive || generation !== detailGeneration) return false
      // Never keep showing a state that could not be re-read as if it were current.
      detail.value = null
      if (!denied(requestFailure(e).status)) detailError.value = 'Le détail de la commande ne peut pas être chargé. Réessayez.'
      return false
    } finally { if (generation === detailGeneration) loadingDetail.value = false }
  }
  function select(id: string) {
    if (working.value) return
    selectedId.value = id; detail.value = null; cancelOpen.value = false; cancelReason.value = ''; cancelError.value = ''
    void loadDetail(id)
  }
  function closeDetail() {
    if (working.value) return
    detailGeneration++; selectedId.value = null; detail.value = null; detailError.value = ''; loadingDetail.value = false; cancelOpen.value = false
  }
  function resetList() {
    listGeneration++; orders.value = []; olderCursor.value = null; olderLoaded.value = false; loading.value = true; stale.value = true
    if (authIssue.value === 'none') void poller.start()
  }
  function setStatusFilter(value: OrderStatus | '') { if (statusFilter.value !== value) { statusFilter.value = value; resetList() } }
  function setTableFilter(id: string) { tableFilter.value = tableFilter.value === id ? '' : id }
  async function loadMore() {
    if (!canLoadMore.value || loadingMore.value || !online.value || authIssue.value !== 'none') return
    const generation = listGeneration, cursor = olderCursor.value!
    loadingMore.value = true
    try {
      const page = adminOrdersPageSchema.parse(await get(ordersUrl(cursor)))
      if (!alive || generation !== listGeneration || olderCursor.value !== cursor) return
      orders.value = appendOrders(orders.value, page); olderCursor.value = page.page.nextCursor; olderLoaded.value = true
    } catch (e) {
      if (alive && generation === listGeneration && !denied(requestFailure(e).status)) error.value = 'Les commandes plus anciennes ne peuvent pas être chargées.'
    } finally { loadingMore.value = false }
  }

  // Status changes have no idempotency key: after an unknown outcome the state is
  // re-read and shown; the same change is never repeated automatically.
  async function transition(status: NextStatus | 'CANCELLED', reason?: string) {
    const current = detail.value
    if (!canAct.value || !current || loadingDetail.value) return
    if (status === 'CANCELLED' ? !canCancel(current.status) : nextSteps[current.status]?.status !== status) return
    working.value = true; error.value = ''; notice.value = ''
    try {
      const reply = orderDetailSchema.parse(await $fetch<unknown, string>(`/api/orders/${current.id}/transitions`, { method: 'POST', body: { status, expectedVersion: current.version, ...(reason === undefined ? {} : { reason }) }, retry: 0, timeout: 10000 }))
      if (!alive) return
      if (reply.id !== current.id || reply.status !== status || reply.version !== current.version + 1) throw new Error('Unconfirmed transition')
      if (selectedId.value === current.id) detail.value = reply
      orders.value = applyDetail(orders.value, reply)
      cancelOpen.value = false; cancelReason.value = ''; cancelError.value = ''
      notice.value = `Commande mise à jour : ${statusLabels[status]}.`
    } catch (e) {
      if (!alive) return
      const failure = mutationFailure(e)
      if (failure === 'unauthorized' || failure === 'forbidden') { denied(failure === 'unauthorized' ? 401 : 403); return }
      cancelOpen.value = false
      await loadDetail(current.id)
      if (!alive || authIssue.value !== 'none') return
      error.value = failure === 'conflict' ? 'La commande a été modifiée. Vérifiez son état.' : failure === 'rejected' ? 'Changement refusé par le serveur. Vérifiez l’état de la commande.' : UNKNOWN
    } finally { working.value = false; if (alive) void poller.refresh() }
  }
  const advance = () => { const step = nextStep.value; if (step) void transition(step.status) }
  function openCancel() { if (canAct.value && cancellable.value) { cancelOpen.value = true; cancelReason.value = ''; cancelError.value = '' } }
  function abandonCancel() { if (!working.value) { cancelOpen.value = false; cancelError.value = '' } }
  function confirmCancel() {
    const problem = reasonProblem(cancelReason.value)
    cancelError.value = problem ?? ''
    if (!problem) void transition('CANCELLED', cancelReason.value)
  }
  function askClose(table: Table) { if (canAct.value && table.visitId) { closeTarget.value = table; error.value = ''; notice.value = '' } }
  function abandonClose() { if (!working.value) closeTarget.value = null }
  async function confirmClose() {
    const table = closeTarget.value
    if (!canAct.value || !table?.visitId) return
    working.value = true; error.value = ''; notice.value = ''
    try {
      const reply = closedVisitSchema.parse(await $fetch<unknown, string>(`/api/visits/${table.visitId}/close`, { method: 'POST', body: {}, retry: 0, timeout: 10000 }))
      if (!alive) return
      if (reply.id !== table.visitId) throw new Error('Unconfirmed closure')
      notice.value = `Visite fermée : ${table.tableName}.`
    } catch (e) {
      if (!alive) return
      const failure = mutationFailure(e)
      if (failure === 'unauthorized' || failure === 'forbidden') { denied(failure === 'unauthorized' ? 401 : 403); return }
      error.value = failure === 'conflict' ? `Fermeture impossible pour ${table.tableName} : des commandes sont encore en cours, ou la visite est déjà fermée.`
        : failure === 'rejected' ? 'Fermeture refusée par le serveur. Actualisez les tables.' : 'Résultat inconnu. Vérifiez l’état de la table après actualisation avant de réessayer.'
    } finally { working.value = false; closeTarget.value = null; stale.value = true; if (alive) void poller.refresh() }
  }
  async function logout() {
    if (loggingOut.value || working.value) return
    loggingOut.value = true; poller.pause(); stale.value = true
    try { await $fetch('/api/auth/logout', { method: 'POST', body: {}, retry: 0, timeout: 10000 }); if (alive) await navigateTo('/connexion') }
    catch { if (alive) { authIssue.value = 'unauthorized'; error.value = 'Déconnexion non confirmée. Reconnectez-vous pour vérifier votre session.' } }
  }
  function connectivity() {
    online.value = navigator.onLine; stale.value = true
    if (!online.value || document.visibilityState === 'hidden' || authIssue.value !== 'none' || loggingOut.value) poller.pause()
    else void poller.start()
  }
  onMounted(() => {
    connectivity()
    window.addEventListener('online', connectivity); window.addEventListener('offline', connectivity)
    document.addEventListener('visibilitychange', connectivity)
    freshnessTimer = setInterval(() => { if (!receivedAt || performance.now() - receivedAt >= 9000) stale.value = true }, 1000)
  })
  onUnmounted(() => {
    alive = false; listGeneration++; detailGeneration++; poller.stop(); clearInterval(freshnessTimer)
    window.removeEventListener('online', connectivity); window.removeEventListener('offline', connectivity)
    document.removeEventListener('visibilitychange', connectivity)
  })
  return { staff, tables, orders, visibleOrders, statusFilter, tableFilter, setStatusFilter, setTableFilter, canLoadMore, loadingMore, loadMore, selectedId, detail, loadingDetail, detailError, select, closeDetail, retryDetail: () => { if (selectedId.value) void loadDetail(selectedId.value) }, online, stale, loading, working, loggingOut, error, notice, lastValidAt, authIssue, canAct, nextStep, cancellable, reviewCount, advance, cancelOpen, cancelReason, cancelError, openCancel, abandonCancel, confirmCancel, closeTarget, askClose, abandonClose, confirmClose, logout, refresh: () => poller.refresh() }
}
