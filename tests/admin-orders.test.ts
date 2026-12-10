import { describe, expect, it } from 'vitest'
import { adminOrdersPageSchema, appendOrders, applyDetail, canCancel, mutationFailure, nextSteps, orderDetailSchema, orderStatuses, reasonProblem, reconcileOrders, statusIcons, statusLabels, MAX_KNOWN_ORDERS, type AdminOrdersReply, type OrderSummary } from '../app/lib/admin-orders'
import { transitions } from '../server/services/order-rules'

const uid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`
const at = (second: number) => `2026-11-01T10:00:${second.toString().padStart(2, '0')}.000000Z`
const row = (n: number, second: number, extra: Partial<OrderSummary> = {}): OrderSummary => ({ id: uid(n), tableId: uid(900), tableName: 'Table fictive', visitId: uid(901), status: 'SUBMITTED', version: 1, createdAt: at(second), submittedAt: at(second), lineCount: 1, itemCount: 2, totalCents: 246, ...extra })
const page = (orders: OrderSummary[], hasMore = false): AdminOrdersReply => ({ serverNow: at(59), orders, page: { limit: 50, hasMore, nextCursor: hasMore ? 'Y3Vyc29y' : null } })

describe('admin order rules shown in the dashboard', () => {
  it('offers only transitions that the server allows', () => {
    for (const status of orderStatuses) {
      const step = nextSteps[status]
      if (step) expect(transitions[status]).toContain(step.status)
      expect(canCancel(status)).toBe(transitions[status].includes('CANCELLED'))
      expect(statusLabels[status]).toBeTruthy(); expect(statusIcons[status]).toBeTruthy()
    }
    expect(nextSteps.DRAFT).toBeUndefined(); expect(nextSteps.SERVED).toBeUndefined(); expect(nextSteps.CANCELLED).toBeUndefined()
  })
  it.each(['', '   ', '​‍', '⠀', 'x'.repeat(501)])('refuses an unusable cancellation reason %#', value => expect(reasonProblem(value)).toBeTruthy())
  it.each(['Erreur de saisie', 'Client parti — boisson non préparée', 'x'.repeat(500)])('accepts a readable cancellation reason %#', value => expect(reasonProblem(value)).toBeNull())
  it('separates definitive refusals from unknown outcomes', () => {
    expect(mutationFailure({ statusCode: 401 })).toBe('unauthorized')
    expect(mutationFailure({ status: 403 })).toBe('forbidden')
    expect(mutationFailure({ response: { status: 409 } })).toBe('conflict')
    expect(mutationFailure({ statusCode: 400 })).toBe('rejected')
    for (const failure of [{ statusCode: 500 }, { statusCode: 503 }, new Error('timeout'), undefined]) expect(mutationFailure(failure)).toBe('unknown')
  })
})

describe('admin order list reconciliation', () => {
  it('replaces the list when the server has no older page', () => {
    expect(reconcileOrders([row(1, 1), row(2, 2)], page([row(3, 3)])).map(r => r.id)).toEqual([uid(3)])
  })
  it('keeps older loaded rows and never loses rows pushed out of the first page', () => {
    const known = appendOrders(reconcileOrders([], page([row(5, 5), row(4, 4)], true)), page([row(3, 3), row(2, 2)], true))
    expect(known.map(r => r.id)).toEqual([uid(5), uid(4), uid(3), uid(2)])
    // A new order arrives: the first page is now 6 and 5; order 4 left the polled window.
    const next = reconcileOrders(known, page([row(6, 6), row(5, 5, { status: 'PREPARING', version: 2 })], true))
    expect(next.map(r => r.id)).toEqual([uid(6), uid(5), uid(4), uid(3), uid(2)])
    expect(next[1]).toMatchObject({ status: 'PREPARING', version: 2 })
  })
  it('drops a row that left the active filter inside the polled window', () => {
    const known = [row(5, 5), row(4, 4), row(3, 3)]
    expect(reconcileOrders(known, page([row(5, 5), row(3, 3)], true)).map(r => r.id)).toEqual([uid(5), uid(3)])
  })
  it('orders rows sharing a timestamp by descending id and removes duplicates', () => {
    const merged = appendOrders([row(2, 7), row(1, 7)], page([row(1, 7, { version: 9 }), row(3, 7)]))
    expect(merged.map(r => r.id)).toEqual([uid(3), uid(2), uid(1)])
    expect(merged[2]!.version).toBe(1)
  })
  it('bounds the number of rows kept in the browser', () => {
    const many = Array.from({ length: 100 }, (_, i) => row(1000 + i, i % 60))
    let known: OrderSummary[] = []
    for (let i = 0; i < 7; i++) known = appendOrders(known, page(many.map(r => ({ ...r, id: uid(Number(r.id.slice(-6)) + i * 1000) }))))
    expect(known).toHaveLength(MAX_KNOWN_ORDERS)
  })
  it('mirrors a verified detail without going back to an older version', () => {
    const detail = orderDetailSchema.parse({ id: uid(1), visitId: uid(901), createdBy: uid(7), status: 'READY', version: 3, submittedAt: at(1), createdAt: at(1), totalCents: 246, items: [{ id: uid(8), productName: 'Boisson fictive', variantName: 'Volume fictif', unitPriceCents: 123, quantity: 2 }], history: [] })
    expect(applyDetail([row(1, 1, { version: 2 })], detail)[0]).toMatchObject({ status: 'READY', version: 3 })
    expect(applyDetail([row(1, 1, { status: 'SERVED', version: 4 })], detail)[0]).toMatchObject({ status: 'SERVED', version: 4 })
  })
})

describe('admin reply validation', () => {
  it('refuses a page that announces more rows without a cursor', () => {
    expect(adminOrdersPageSchema.safeParse({ ...page([row(1, 1)]), page: { limit: 50, hasMore: true, nextCursor: null } }).success).toBe(false)
    expect(adminOrdersPageSchema.safeParse(page([row(1, 1)], true)).success).toBe(true)
  })
  it('refuses a detail whose total does not match its historical lines', () => {
    const base = { id: uid(1), visitId: uid(2), createdBy: uid(3), status: 'SUBMITTED', version: 1, submittedAt: at(1), createdAt: at(1), history: [], items: [{ id: uid(4), productName: 'Boisson fictive', variantName: 'Volume fictif', unitPriceCents: 150, quantity: 2 }] }
    expect(orderDetailSchema.safeParse({ ...base, totalCents: 300 }).success).toBe(true)
    expect(orderDetailSchema.safeParse({ ...base, totalCents: 301 }).success).toBe(false)
  })
})
