import { z } from 'zod'
import { cancellationReasonSchema, identifierSchema, orderNoteSchema } from '#shared/validation/orders'
import { requestFailure } from './waiter-orders'

export const orderStatuses = ['DRAFT', 'SUBMITTED', 'PREPARING', 'READY', 'SERVED', 'CANCELLED'] as const
export type OrderStatus = typeof orderStatuses[number]
export const statusLabels: Readonly<Record<OrderStatus, string>> = { DRAFT: 'Brouillon', SUBMITTED: 'Envoyée', PREPARING: 'En préparation', READY: 'Prête', SERVED: 'Servie', CANCELLED: 'Annulée' }
// Colour is never the only signal: every status also has text and a symbol.
export const statusIcons: Readonly<Record<OrderStatus, string>> = { DRAFT: '✎', SUBMITTED: '➤', PREPARING: '◔', READY: '★', SERVED: '✓', CANCELLED: '✕' }
export type NextStatus = 'PREPARING' | 'READY' | 'SERVED'
export const nextSteps: Readonly<Partial<Record<OrderStatus, { status: NextStatus; label: string }>>> = {
  SUBMITTED: { status: 'PREPARING', label: 'Commencer la préparation' },
  PREPARING: { status: 'READY', label: 'Marquer comme prête' },
  READY: { status: 'SERVED', label: 'Marquer comme servie' },
}
export const canCancel = (status: OrderStatus) => status === 'SUBMITTED' || status === 'PREPARING' || status === 'READY'
export const MAX_KNOWN_ORDERS = 500

const cents = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)
const status = z.enum(orderStatuses)
const summarySchema = z.object({
  id: identifierSchema, tableId: identifierSchema, tableName: z.string(), visitId: identifierSchema,
  status, version: z.number().int().positive(), createdAt: z.string().min(1), submittedAt: z.string().min(1).nullable(),
  lineCount: count, itemCount: count, totalCents: cents,
})
export type OrderSummary = z.infer<typeof summarySchema>
export const adminOrdersPageSchema = z.object({
  serverNow: z.string().min(1), orders: z.array(summarySchema).max(100),
  page: z.object({ limit: z.number().int().min(1).max(100), hasMore: z.boolean(), nextCursor: z.string().min(1).max(256).nullable() }),
}).refine(value => !value.page.hasMore || !!value.page.nextCursor, 'Curseur manquant.')
export type AdminOrdersReply = z.infer<typeof adminOrdersPageSchema>
export const orderDetailSchema = z.object({
  id: identifierSchema, visitId: identifierSchema, createdBy: identifierSchema, status, version: z.number().int().positive(),
  submittedAt: z.string().min(1).nullable(), createdAt: z.string().min(1), totalCents: cents,
  items: z.array(z.object({ id: identifierSchema, productName: z.string(), variantName: z.string(), unitPriceCents: cents, quantity: z.number().int().min(1), notes: z.array(orderNoteSchema).nullish() })),
  history: z.array(z.object({ id: identifierSchema, status, changedBy: identifierSchema, reason: z.string().nullable().optional(), createdAt: z.string().min(1) })),
}).refine(value => value.items.reduce((sum, item) => sum + item.unitPriceCents * item.quantity, 0) === value.totalCents, 'Total incohérent.')
export type OrderDetail = z.infer<typeof orderDetailSchema>
export const closedVisitSchema = z.object({ id: identifierSchema, closedAt: z.string().min(1) })

// Fixed-width UTC timestamps from the server compare correctly as text.
const newerFirst = (a: OrderSummary, b: OrderSummary) => a.createdAt === b.createdAt ? b.id.localeCompare(a.id) : b.createdAt.localeCompare(a.createdAt)
const isOlder = (row: OrderSummary, boundary: OrderSummary) => newerFirst(boundary, row) < 0

/**
 * Merge the polled newest page into the rows already shown.
 * Rows inside the polled window that the server no longer returns have left the
 * active filter and are dropped. Older rows loaded with « Charger plus » are kept;
 * they are refreshed only by an explicit reload or by opening their detail.
 */
export function reconcileOrders(known: OrderSummary[], page: AdminOrdersReply): OrderSummary[] {
  const fresh = new Map(page.orders.map(row => [row.id, row]))
  const boundary = page.orders.at(-1)
  const older = page.page.hasMore && boundary ? known.filter(row => !fresh.has(row.id) && isOlder(row, boundary)) : []
  return [...page.orders, ...older].sort(newerFirst).slice(0, MAX_KNOWN_ORDERS)
}
/** Append an older page without replacing fresher copies of the same order. */
export function appendOrders(known: OrderSummary[], page: AdminOrdersReply): OrderSummary[] {
  const seen = new Set(known.map(row => row.id))
  return [...known, ...page.orders.filter(row => !seen.has(row.id))].sort(newerFirst).slice(0, MAX_KNOWN_ORDERS)
}
/** Mirror a verified detail reply in the list so both views agree immediately. */
export function applyDetail(known: OrderSummary[], detail: OrderDetail): OrderSummary[] {
  return known.map(row => row.id === detail.id && row.version <= detail.version ? { ...row, status: detail.status, version: detail.version } : row)
}
/** Returns a French error, or null when the server would accept the reason. */
export function reasonProblem(value: string): string | null {
  return cancellationReasonSchema.safeParse(value).success ? null : 'Saisissez un motif lisible de 1 à 500 caractères.'
}
export type MutationFailure = 'unauthorized' | 'forbidden' | 'conflict' | 'rejected' | 'unknown'
/** Only a definitive server answer is a rejection; everything else is an unknown outcome. */
export function mutationFailure(error: unknown): MutationFailure {
  const { status: code } = requestFailure(error)
  if (code === 401) return 'unauthorized'
  if (code === 403) return 'forbidden'
  if (code === 409) return 'conflict'
  if (code === 400 || code === 404 || code === 413 || code === 415) return 'rejected'
  return 'unknown'
}
const clock = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })
const day = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
export function orderTime(value: string, now = new Date()): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toDateString() === now.toDateString() ? clock.format(date) : day.format(date)
}
