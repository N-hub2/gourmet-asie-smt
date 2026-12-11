import { createHash } from 'node:crypto'
import type { OrderSubmission } from '../../shared/validation/orders'
import type { orders } from '../database/schema'

export type OrderStatus = typeof orders.$inferSelect.status
export const transitions: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  DRAFT: ['SUBMITTED'], SUBMITTED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['READY', 'CANCELLED'], READY: ['SERVED', 'CANCELLED'],
  SERVED: [], CANCELLED: [],
}
export function submissionHash(actorId: string, visitId: string, input: OrderSubmission) {
  const items = input.items.map(item => ({ variantId: item.variantId.toLowerCase(), quantity: item.quantity, expectedPriceCents: item.expectedPriceCents, ...(item.notes ? { notes: item.notes.map(note => ({ text: note.text, quantity: note.quantity })) } : {}) })).sort((a, b) => a.variantId.localeCompare(b.variantId))
  return createHash('sha256').update(JSON.stringify({ actorId: actorId.toLowerCase(), visitId: visitId.toLowerCase(), items })).digest('hex')
}
