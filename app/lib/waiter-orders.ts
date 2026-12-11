import { z } from 'zod'
import { orderSubmissionSchema, identifierSchema, orderNoteSchema, type OrderSubmission } from '#shared/validation/orders'

export const PENDING_KEY = 'gourmet-asie:pending-order:v1'
export const MAX_PENDING_BYTES = 16000
export const euro = (cents: number) => new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(cents / 100)
const cents = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
export const catalogSchema = z.array(z.object({ categoryId: identifierSchema, categoryName: z.string(), productId: identifierSchema, productName: z.string(), variantId: identifierSchema, variantName: z.string(), priceCents: cents.max(10000000) }))
export type Drink = z.infer<typeof catalogSchema>[number]
export type CartLine = OrderSubmission['items'][number]
export const overviewSchema = z.object({ serverNow: z.iso.datetime(), alertAfterSeconds: z.literal(120), tables: z.array(z.object({ tableId: identifierSchema, tableName: z.string(), active: z.boolean(), visitId: identifierSchema.nullable(), openedAt: z.iso.datetime().nullable(), effectiveOrderCount: cents, totalCents: cents, displayStatus: z.enum(['Libre', 'Occupée', 'À vérifier']), needsReview: z.boolean() })) })
const pendingSchema = z.object({ version: z.literal(1), actorId: identifierSchema, tableId: identifierSchema, visitId: identifierSchema, key: identifierSchema, createdAt: z.iso.datetime(), payload: orderSubmissionSchema }).strict()
export type PendingOrder = z.infer<typeof pendingSchema>
const receiptSchema = z.object({ replayed: z.boolean(), order: z.object({ id: identifierSchema, visitId: identifierSchema, createdBy: identifierSchema, status: z.enum(['DRAFT', 'SUBMITTED', 'PREPARING', 'READY', 'SERVED', 'CANCELLED']), totalCents: cents, items: z.array(z.object({ id: identifierSchema, variantId: identifierSchema, productName: z.string(), variantName: z.string(), quantity: z.number().int().min(1).max(30), unitPriceCents: cents, notes: z.array(orderNoteSchema).nullish() })) }) })
export type OrderReceipt = z.infer<typeof receiptSchema>['order']
export interface PendingStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }
export interface FlowLease { generation: number; signal: AbortSignal }
// All protected actions and logout share one synchronous gate, before the first await.
export class StaffFlow {
  phase: 'ready' | 'working' | 'sending' | 'logging-out' | 'ended' = 'ready'
  private generation = 0
  private controller: AbortController | null = null
  begin(phase: 'working' | 'sending'): FlowLease | null {
    if (this.phase !== 'ready') return null
    this.phase = phase; this.controller = new AbortController()
    return { generation: ++this.generation, signal: this.controller.signal }
  }
  current(lease: FlowLease) { return lease.generation === this.generation && !lease.signal.aborted && this.controller?.signal === lease.signal }
  finish(lease: FlowLease) { if (this.current(lease)) { this.phase = 'ready'; this.controller = null } }
  cancel() {
    this.generation++; this.controller?.abort(); this.controller = null
    if (this.phase === 'working' || this.phase === 'sending') this.phase = 'ready'
  }
  logout() {
    if (this.phase === 'logging-out' || this.phase === 'ended') return false
    this.cancel(); this.phase = 'logging-out'; return true
  }
  dispose() { this.cancel(); this.phase = 'ended' }
}
export function secureOrderId() {
  if (globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID()
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6]! & 15) | 64; bytes[8] = (bytes[8]! & 63) | 128
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
export function changeCart(lines: CartLine[], drink: Drink, quantity: number): CartLine[] {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 30) throw new Error('Choisissez une quantité de 1 à 30.')
  // A line keeps its place when its quantity changes, so the order does not jump on screen.
  const changed = { variantId: drink.variantId, quantity, expectedPriceCents: drink.priceCents }
  const known = lines.some(line => line.variantId === drink.variantId)
  const next = known ? lines.flatMap(line => line.variantId !== drink.variantId ? [line] : quantity ? [changed] : []) : quantity ? [...lines, changed] : [...lines]
  if (next.length > 30) throw new Error('Une commande peut contenir 30 lignes au maximum.')
  return next
}
export function canonicalPayload(lines: CartLine[]): OrderSubmission {
  const parsed = orderSubmissionSchema.parse({ items: lines })
  return { items: parsed.items.sort((a, b) => a.variantId.localeCompare(b.variantId)) }
}
export function refreshCart(lines: CartLine[], catalog: Drink[]) {
  return lines.map(line => {
    const drink = catalog.find(d => d.variantId === line.variantId)
    return { ...line, available: !!drink, previousPriceCents: line.expectedPriceCents, expectedPriceCents: drink?.priceCents ?? line.expectedPriceCents }
  })
}
export function requestFailure(error: unknown) {
  const e = error as { statusCode?: number; status?: number; response?: { status?: number }; data?: { code?: string; data?: { code?: string } } }
  return { status: e?.statusCode ?? e?.status ?? e?.response?.status, code: e?.data?.data?.code ?? e?.data?.code }
}

// No password, cookie, email or session token belongs in this persisted record.
// A validated reply is not a displayed receipt. Keep tracking until the mounted view acknowledges it.
export class OrderAttempt {
  pending: PendingOrder | null = null
  receipt: OrderReceipt | null = null
  blocked = false
  busy = false
  message = ''
  authFailure: 'unauthorized' | 'forbidden' | null = null
  private live = true
  private revision = 0
  private receiptRevision = -1
  constructor(readonly storage: PendingStorage, readonly actorId: string) {}
  suspend() { this.live = false; this.revision++; this.receipt = null }
  deny(reason: 'unauthorized' | 'forbidden') {
    this.revision++; this.authFailure = reason; this.receipt = null
    this.message = reason === 'unauthorized' ? 'Votre session a expiré. Reconnectez-vous avec le même compte pour vérifier cet envoi.' : 'Autorisation refusée. Le suivi est conservé. Faites vérifier vos droits avant de réessayer.'
  }
  authorize(actorId: string, role: string) {
    if (!this.live || actorId !== this.actorId || !['ADMIN', 'WAITER'].includes(role)) {
      this.blocked = true; this.suspend(); return false
    }
    if (this.authFailure) this.revision++
    this.authFailure = null; return true
  }
  restore() {
    try {
      const raw = this.storage.getItem(PENDING_KEY)
      if (!raw) return
      if (new TextEncoder().encode(raw).length > MAX_PENDING_BYTES) throw new Error('Oversize tracking record')
      const record = pendingSchema.parse(JSON.parse(raw))
      if (record.actorId !== this.actorId) throw new Error('Another account owns this attempt')
      this.pending = record
      this.message = 'Un envoi reste à vérifier. Vérifiez-le avant de créer une autre commande.'
    } catch {
      this.blocked = true
      this.message = 'Le suivi local ne peut pas être utilisé avec ce compte. Contactez le responsable avant un nouvel envoi.'
    }
  }
  prepare(tableId: string, visitId: string, lines: CartLine[], key = secureOrderId()) {
    if (!this.live || this.authFailure || this.blocked || this.pending || this.busy) throw new Error('Vérifiez d’abord l’envoi précédent.')
    const record = pendingSchema.parse({ version: 1, actorId: this.actorId, tableId, visitId, key, createdAt: new Date().toISOString(), payload: canonicalPayload(lines) })
    const raw = JSON.stringify(record)
    try {
      if (this.storage.getItem(PENDING_KEY)) throw new Error('Unresolved record already stored')
      if (new TextEncoder().encode(raw).length > MAX_PENDING_BYTES) throw new Error('Too large')
      this.storage.setItem(PENDING_KEY, raw)
      if (this.storage.getItem(PENDING_KEY) !== raw) throw new Error('Storage did not retain attempt')
      this.pending = record; this.receipt = null
    } catch {
      this.blocked = true
      throw new Error('Le suivi de l’envoi ne peut pas être enregistré. Aucun envoi effectué.')
    }
  }
  private clear(record: PendingOrder) {
    const current = this.storage.getItem(PENDING_KEY)
    if (current && JSON.stringify(pendingSchema.parse(JSON.parse(current))) !== JSON.stringify(record)) throw new Error('Tracking record changed')
    this.storage.removeItem(PENDING_KEY)
    if (this.storage.getItem(PENDING_KEY)) throw new Error('Tracking record was not cleared')
    this.pending = null
  }
  acknowledgeReceipt(id: string) {
    if (!this.live || this.authFailure || this.receiptRevision !== this.revision || this.receipt?.id !== id || !this.pending) return false
    try { this.clear(this.pending); this.message = 'Commande enregistrée par le serveur.'; return true }
    catch { this.message = 'Commande enregistrée. Le suivi local reste à vérifier avant une autre commande.'; return false }
  }
  async send(transport: (record: PendingOrder) => Promise<unknown>): Promise<'confirmed' | 'unknown' | 'price-changed' | 'busy' | 'unauthorized' | 'forbidden' | 'interrupted'> {
    if (!this.live) return 'interrupted'
    if (this.authFailure) return this.authFailure
    if (this.busy) return 'busy'
    if (this.blocked || !this.pending) throw new Error('Aucun envoi vérifiable.')
    this.busy = true
    const revision = this.revision
    // Clone: neither a reactive cart nor the transport can mutate the persisted intent.
    const record = pendingSchema.parse(JSON.parse(JSON.stringify(this.pending)))
    try {
      const response = await transport(pendingSchema.parse(JSON.parse(JSON.stringify(record))))
      if (!this.live || revision !== this.revision) return 'interrupted'
      const reply = receiptSchema.parse(response)
      if (reply.order.visitId !== record.visitId || reply.order.createdBy !== record.actorId || reply.order.status === 'DRAFT') throw new Error('Unconfirmed identity')
      if (reply.order.items.length !== record.payload.items.length || new Set(reply.order.items.map(item => item.variantId)).size !== reply.order.items.length) throw new Error('Unconfirmed lines')
      for (const item of reply.order.items) {
        const requested = record.payload.items.find(line => line.variantId === item.variantId)
        if (!requested || requested.quantity !== item.quantity || requested.expectedPriceCents !== item.unitPriceCents) throw new Error('Unconfirmed price or quantity')
        if (JSON.stringify(requested.notes ?? []) !== JSON.stringify(item.notes ?? [])) throw new Error('Unconfirmed notes')
      }
      const total = reply.order.items.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0)
      if (!Number.isSafeInteger(total) || total !== reply.order.totalCents) throw new Error('Inconsistent receipt')
      this.receipt = reply.order
      this.receiptRevision = revision
      this.message = 'Commande enregistrée par le serveur.'
      return 'confirmed'
    } catch (error) {
      if (!this.live || revision !== this.revision) return 'interrupted'
      const failure = requestFailure(error)
      if (failure.status === 401 || failure.status === 403) {
        const reason = failure.status === 401 ? 'unauthorized' : 'forbidden'
        this.deny(reason); return reason
      }
      if (failure.status === 409 && failure.code === 'PRICE_CHANGED') {
        try { this.clear(record) } catch { this.message = 'Le suivi local doit être vérifié avant un nouvel envoi.'; return 'unknown' }
        this.message = 'Le prix a changé. Vérifiez le catalogue et confirmez les nouveaux prix.'
        return 'price-changed'
      }
      this.message = failure.status === 401 ? 'Votre session a expiré. Reconnectez-vous avec le même compte pour vérifier cet envoi.' : 'Résultat de l’envoi inconnu. Vérifiez cet envoi avec la même clé avant toute nouvelle commande.'
      return 'unknown'
    } finally { this.busy = false }
  }
}

export function createPoller<T>(options: { fetch: (signal: AbortSignal) => Promise<T>; receive: (data: T) => void; error: (error: unknown) => void; eligible: () => boolean }) {
  let active = false, disposed = false, failures = 0, generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let flight: Promise<void> | null = null
  let controller: AbortController | null = null
  let queued: { generation: number; promise: Promise<void>; resolve: () => void } | null = null
  const clear = () => { if (timer) clearTimeout(timer); timer = undefined }
  const eligible = () => active && !disposed && options.eligible()
  const cancelQueued = () => { queued?.resolve(); queued = null }
  function launch(): Promise<void> {
    const requestGeneration = generation
    controller = new AbortController()
    const signal = controller.signal
    flight = (async () => {
      try { const data = await Promise.resolve().then(() => options.fetch(signal)); if (eligible() && requestGeneration === generation) { options.receive(data); failures = 0 } }
      catch (error) { if (eligible() && requestGeneration === generation) { failures++; options.error(error) } }
      finally {
        flight = null; controller = null
        const next = queued; queued = null
        if (next) {
          if (eligible() && next.generation === generation) void launch().then(next.resolve)
          else next.resolve()
        } else if (eligible() && requestGeneration === generation) {
          timer = setTimeout(() => { void refresh() }, Math.min(3000 * 2 ** Math.max(0, failures - 1), 30000))
        }
      }
    })()
    return flight
  }
  function refresh(): Promise<void> {
    if (!eligible()) return Promise.resolve()
    clear()
    if (!flight) return launch()
    if (queued?.generation === generation) return queued.promise
    cancelQueued()
    let resolve!: () => void
    const promise = new Promise<void>(done => { resolve = done })
    queued = { generation, promise, resolve }; return promise
  }
  function pause() { active = false; generation++; controller?.abort(); clear(); cancelQueued() }
  return { refresh, start() { if (disposed) return Promise.resolve(); generation++; cancelQueued(); active = true; failures = 0; return refresh() }, pause, stop() { pause(); disposed = true } }
}
