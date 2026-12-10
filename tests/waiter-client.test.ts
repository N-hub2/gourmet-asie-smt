import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { OrderAttempt, StaffFlow, PENDING_KEY, canonicalPayload, changeCart, createPoller, euro, refreshCart, secureOrderId, type Drink, type PendingOrder, type PendingStorage } from '../app/lib/waiter-orders'

const actor = randomUUID(), visit = randomUUID(), table = randomUUID()
const drink = (priceCents = 123): Drink => ({ categoryId: randomUUID(), categoryName: 'Catégorie fictive', productId: randomUUID(), productName: 'Boisson fictive', variantId: randomUUID(), variantName: 'Volume fictif', priceCents })
const memory = () => {
  const values = new Map<string, string>()
  const storage: PendingStorage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value) }, removeItem: key => { values.delete(key) } }
  return { values, storage }
}
function pending() {
  const { storage, values } = memory(), d = drink()
  const attempt = new OrderAttempt(storage, actor)
  attempt.prepare(table, visit, changeCart([], d, 2))
  return { attempt, storage, values, d }
}
function receipt(record: PendingOrder) {
  return { replayed: false, order: { id: randomUUID(), visitId: record.visitId, createdBy: record.actorId, status: 'SUBMITTED', totalCents: 246, items: [{ id: randomUUID(), variantId: record.payload.items[0]!.variantId, productName: 'Boisson fictive', variantName: 'Volume fictif', quantity: 2, unitPriceCents: 123 }] } }
}
afterEach(() => vi.useRealTimers())

describe('Panier et suivi sécurisé de l’envoi', () => {
  it('regression: retains the request until a visible receipt is acknowledged', async () => {
    const { attempt, storage } = pending()
    expect(await attempt.send(async record => receipt(record))).toBe('confirmed')
    expect(storage.getItem(PENDING_KEY)).not.toBeNull()
    expect(attempt.acknowledgeReceipt(attempt.receipt!.id)).toBe(true)
    expect(storage.getItem(PENDING_KEY)).toBeNull()
  })
  it.each([401, 403])('regression: latches POST %s without erasing the request', async statusCode => {
    const { attempt, storage } = pending(), original = storage.getItem(PENDING_KEY)
    const transport = vi.fn(async () => { throw { statusCode } })
    const expected = statusCode === 401 ? 'unauthorized' : 'forbidden'
    expect(await attempt.send(transport)).toBe(expected)
    expect(await attempt.send(transport)).toBe(expected)
    expect(transport).toHaveBeenCalledTimes(1)
    expect(storage.getItem(PENDING_KEY)).toBe(original)
  })
  it('formats integer cents in French euros', () => { expect(euro(123).replace(/\s/g, ' ')).toBe('1,23 €') })
  it('adds, changes and removes a variant without duplicate lines', () => {
    const d = drink(); const lines = changeCart(changeCart([], d, 1), d, 3)
    expect(lines).toEqual([{ variantId: d.variantId, quantity: 3, expectedPriceCents: 123 }])
    expect(changeCart(lines, d, 0)).toEqual([])
  })
  it.each([-1, 31, 1.5, NaN])('rejects invalid quantity %s', quantity => expect(() => changeCart([], drink(), quantity)).toThrow())
  it('allows 30 units and 30 lines, rejecting a 31st distinct line', () => {
    const drinks = Array.from({ length: 31 }, () => drink())
    let lines = changeCart([], drinks[0]!, 30)
    for (const d of drinks.slice(1, 30)) lines = changeCart(lines, d, 1)
    expect(lines).toHaveLength(30)
    expect(() => changeCart(lines, drinks[30]!, 1)).toThrow()
    expect(changeCart(lines, drinks[0]!, 2)).toHaveLength(30)
  })
  it('canonicalises line order and rejects duplicate variants or an empty cart', () => {
    const a = drink(), b = drink()
    const lines = [...changeCart([], a, 1), ...changeCart([], b, 2)]
    expect(canonicalPayload(lines)).toEqual(canonicalPayload([...lines].reverse()))
    expect(() => canonicalPayload([lines[0]!, lines[0]!])).toThrow()
    expect(() => canonicalPayload([])).toThrow()
  })
  it('refreshes changed prices and flags missing variants without silently dropping them', () => {
    const d = drink(), missing = drink()
    const current = refreshCart([...changeCart([], d, 1), ...changeCart([], missing, 2)], [{ ...d, priceCents: 456 }])
    expect(current[0]).toMatchObject({ previousPriceCents: 123, expectedPriceCents: 456, available: true })
    expect(current[1]).toMatchObject({ variantId: missing.variantId, available: false, quantity: 2 })
  })
  it('generates separate valid UUIDs using browser cryptography', () => {
    const a = secureOrderId(), b = secureOrderId()
    expect(a).not.toBe(b); expect(a).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  })
  it('persists a bounded allowlist before sending, with no credentials or names', () => {
    const { attempt, values } = pending()
    expect(Object.keys(JSON.parse(values.get(PENDING_KEY)!)).sort()).toEqual(['version', 'actorId', 'tableId', 'visitId', 'key', 'createdAt', 'payload'].sort())
    expect(values.get(PENDING_KEY)).not.toMatch(/password|cookie|token|email|productName/i)
    expect(values.get(PENDING_KEY)!.length).toBeLessThan(12000)
    expect(attempt.pending?.actorId).toBe(actor)
  })
  it('restores the same key and payload only for its original actor', () => {
    const { attempt, storage } = pending()
    const restored = new OrderAttempt(storage, actor); restored.restore()
    expect(restored.pending).toEqual(attempt.pending)
    const other = new OrderAttempt(storage, randomUUID()); other.restore()
    expect(other.blocked).toBe(true); expect(other.pending).toBeNull()
    expect(() => other.prepare(table, visit, changeCart([], drink(), 1))).toThrow()
    expect(storage.getItem(PENDING_KEY)).not.toBeNull()
  })
  it.each(['{broken', 'x'.repeat(12001), JSON.stringify({ token: 'forbidden' })])('blocks malformed or oversized tracking data without erasing it', raw => {
    const { storage } = memory(); storage.setItem(PENDING_KEY, raw)
    const a = new OrderAttempt(storage, actor); a.restore()
    expect(a.blocked).toBe(true); expect(storage.getItem(PENDING_KEY)).toBe(raw)
  })
  it('blocks sending when sessionStorage is unavailable', () => {
    const a = new OrderAttempt({ getItem() { throw Error('Denied') }, setItem() {}, removeItem() {} }, actor)
    a.restore(); expect(a.blocked).toBe(true)
  })
  it('blocks sending when storage cannot retain the request', () => {
    const a = new OrderAttempt({ getItem: () => null, setItem() { throw Error('Quota') }, removeItem() {} }, actor)
    expect(() => a.prepare(table, visit, changeCart([], drink(), 1))).toThrow()
    expect(a.pending).toBeNull(); expect(a.blocked).toBe(true)
  })
  it('does not overwrite a pre-existing record even if restore was not called', () => {
    const { storage } = pending(), b = new OrderAttempt(storage, actor), raw = storage.getItem(PENDING_KEY)
    expect(() => b.prepare(table, visit, changeCart([], drink(), 1))).toThrow()
    expect(storage.getItem(PENDING_KEY)).toBe(raw)
  })
  it('does not permit a replacement key while any outcome is unresolved', () => {
    const { attempt } = pending(), key = attempt.pending!.key
    expect(() => attempt.prepare(table, visit, changeCart([], drink(), 1))).toThrow()
    expect(attempt.pending!.key).toBe(key)
  })
  it.each([new Error('TimeoutError'), new Error('Offline'), { statusCode: 503 }, { statusCode: 409 }])('preserves an unknown request on network, permission or generic conflict errors', async error => {
    const { attempt, storage } = pending(), original = storage.getItem(PENDING_KEY)
    expect(await attempt.send(async () => { throw error })).toBe('unknown')
    expect(storage.getItem(PENDING_KEY)).toBe(original); expect(attempt.receipt).toBeNull()
  })
  it('retries a lost reply with identical content and key, then uses the server receipt', async () => {
    const { attempt, storage } = pending(), seen: PendingOrder[] = []
    await attempt.send(async record => { seen.push(record); throw Error('Lost response') })
    const reloaded = new OrderAttempt(storage, actor); reloaded.restore()
    expect(await reloaded.send(async record => { seen.push(record); return { ...receipt(record), replayed: true } })).toBe('confirmed')
    expect(seen[0]).toEqual(seen[1]); expect(reloaded.receipt!.totalCents).toBe(246)
    expect(storage.getItem(PENDING_KEY)).not.toBeNull()
    expect(reloaded.acknowledgeReceipt(reloaded.receipt!.id)).toBe(true)
    expect(storage.getItem(PENDING_KEY)).toBeNull()
  })
  it('prevents two overlapping send calls', async () => {
    const { attempt } = pending()
    let finish!: (value: unknown) => void
    const send = vi.fn((record: PendingOrder) => new Promise(resolve => { finish = () => resolve(receipt(record)) }))
    const first = attempt.send(send)
    expect(await attempt.send(send)).toBe('busy'); expect(send).toHaveBeenCalledTimes(1)
    finish(null); expect(await first).toBe('confirmed')
  })
  it('requires a new explicit attempt after a definitive PRICE_CHANGED rejection', async () => {
    const { attempt, d } = pending(), previous = attempt.pending!.key
    expect(await attempt.send(async () => { throw { statusCode: 409, data: { data: { code: 'PRICE_CHANGED' } } } })).toBe('price-changed')
    expect(attempt.pending).toBeNull(); expect(attempt.receipt).toBeNull()
    attempt.prepare(table, visit, changeCart([], { ...d, priceCents: 456 }, 2))
    expect(attempt.pending!.key).not.toBe(previous)
    expect(attempt.pending!.payload.items[0]!.expectedPriceCents).toBe(456)
  })
  it('does not accept an unconfirmed 200 response or a receipt for another identity', async () => {
    const { attempt } = pending()
    expect(await attempt.send(async () => ({ success: true }))).toBe('unknown')
    expect(await attempt.send(async record => { const r = receipt(record); r.order.createdBy = randomUUID(); return r })).toBe('unknown')
    expect(attempt.receipt).toBeNull(); expect(attempt.pending).not.toBeNull()
  })
  it('does not allow a new order if confirmed receipt tracking cannot be cleared', async () => {
    const { attempt, storage } = pending()
    storage.removeItem = () => { throw Error('Denied') }
    expect(await attempt.send(async record => receipt(record))).toBe('confirmed')
    expect(attempt.acknowledgeReceipt(attempt.receipt!.id)).toBe(false)
    expect(attempt.receipt).not.toBeNull(); expect(attempt.pending).not.toBeNull()
    expect(() => attempt.prepare(table, visit, changeCart([], drink(), 1))).toThrow()
  })
  it.each(['price', 'quantity', 'variant', 'total'])('does not confirm a server receipt with an unexpected %s', async field => {
    const { attempt } = pending()
    expect(await attempt.send(async record => {
      const r = receipt(record)
      if (field === 'price') r.order.items[0]!.unitPriceCents = 999
      if (field === 'quantity') r.order.items[0]!.quantity = 3
      if (field === 'variant') r.order.items[0]!.variantId = randomUUID()
      if (field === 'total') r.order.totalCents = 999
      return r
    })).toBe('unknown')
    expect(attempt.receipt).toBeNull(); expect(attempt.pending).not.toBeNull()
  })
})

describe('Polling sans chevauchement', () => {
  it('regression: discards a pre-reconnect reply and awaits the fresh generation', async () => {
    let finishA!: (value: number) => void, finishB!: (value: number) => void
    const receive = vi.fn()
    let calls = 0
    const p = createPoller({ fetch: () => new Promise<number>(resolve => { if (++calls === 1) finishA = resolve; else finishB = resolve }), receive, error: vi.fn(), eligible: () => true })
    const first = p.start(); await Promise.resolve()
    p.pause(); let resumed = false
    const second = p.start().then(() => { resumed = true })
    try {
      finishA(1); await first; await Promise.resolve()
      expect(receive).not.toHaveBeenCalled()
      expect(resumed).toBe(false)
      finishB(2); await second
      expect(receive).toHaveBeenCalledExactlyOnceWith(2)
    } finally { p.stop(); finishB?.(2) }
  })
  it('polls every three seconds and stops on unmount', async () => {
    vi.useFakeTimers(); const fetch = vi.fn(async () => 1), receive = vi.fn()
    const p = createPoller({ fetch, receive, error: vi.fn(), eligible: () => true })
    await p.start(); expect(fetch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(3000); expect(fetch).toHaveBeenCalledTimes(2)
    p.stop(); await vi.advanceTimersByTimeAsync(30000); expect(fetch).toHaveBeenCalledTimes(2)
  })
  it('backs off at 3, 6, 12, 24, 30 seconds and resets after success', async () => {
    vi.useFakeTimers(); let fail = true
    const fetch = vi.fn(async () => { if (fail) throw Error('Offline'); return 1 })
    const p = createPoller({ fetch, receive: vi.fn(), error: vi.fn(), eligible: () => true })
    await p.start()
    for (const delay of [3000, 6000, 12000, 24000, 30000]) {
      const before = fetch.mock.calls.length
      await vi.advanceTimersByTimeAsync(delay - 1); expect(fetch).toHaveBeenCalledTimes(before)
      await vi.advanceTimersByTimeAsync(1); expect(fetch).toHaveBeenCalledTimes(before + 1)
    }
    fail = false; await p.refresh(); const before = fetch.mock.calls.length
    await vi.advanceTimersByTimeAsync(3000); expect(fetch).toHaveBeenCalledTimes(before + 1); p.stop()
  })
  it('never overlaps requests and coalesces refreshes into one follow-up', async () => {
    let finish!: (value: number) => void
    const fetch = vi.fn(() => new Promise<number>(resolve => { finish = resolve }))
    const p = createPoller({ fetch, receive: vi.fn(), error: vi.fn(), eligible: () => true })
    const first = p.start(); await Promise.resolve(); void p.refresh(); void p.refresh()
    expect(fetch).toHaveBeenCalledTimes(1)
    finish(1); await first; await Promise.resolve(); expect(fetch).toHaveBeenCalledTimes(2)
    p.stop(); finish(2)
  })
  it('pauses offline and refreshes immediately when resumed', async () => {
    vi.useFakeTimers(); let eligible = true
    const fetch = vi.fn(async () => 1)
    const p = createPoller({ fetch, receive: vi.fn(), error: vi.fn(), eligible: () => eligible })
    await p.start(); eligible = false; p.pause()
    await vi.advanceTimersByTimeAsync(30000); expect(fetch).toHaveBeenCalledTimes(1)
    eligible = true; await p.start(); expect(fetch).toHaveBeenCalledTimes(2); p.stop()
  })
  it('ignores responses after disposal', async () => {
    let finish!: (value: number) => void
    const receive = vi.fn(), p = createPoller({ fetch: () => new Promise<number>(r => { finish = r }), receive, error: vi.fn(), eligible: () => true })
    const first = p.start(); await Promise.resolve(); p.stop(); finish(1); await first
    expect(receive).not.toHaveBeenCalled()
  })
})

describe('Logout, identity and late responses', () => {
  it('logout-first synchronously rejects protected actions', () => {
    const flow = new StaffFlow()
    expect(flow.logout()).toBe(true)
    expect(flow.begin('sending')).toBeNull()
    expect(flow.begin('working')).toBeNull()
    expect(flow.logout()).toBe(false)
  })
  it('order-first logout aborts immediately without waiting for the request', () => {
    const flow = new StaffFlow(), lease = flow.begin('sending')!
    expect(flow.logout()).toBe(true)
    expect(lease.signal.aborted).toBe(true)
    expect(flow.current(lease)).toBe(false)
    flow.finish(lease)
    expect(flow.phase).toBe('logging-out')
    flow.dispose(); expect(flow.begin('sending')).toBeNull()
  })
  it('an old completion cannot release a newer action lease', () => {
    const flow = new StaffFlow(), old = flow.begin('working')!
    flow.cancel(); const fresh = flow.begin('sending')!
    flow.finish(old); expect(flow.current(fresh)).toBe(true)
    expect(flow.phase).toBe('sending')
  })
  it.each(['success', 'price-conflict'])('preserves tracking on late %s after logout, then restores the same intent', async mode => {
    const { attempt, storage } = pending(), original = storage.getItem(PENDING_KEY)
    let finish!: () => void
    const first = attempt.send(record => new Promise((resolve, reject) => {
      finish = () => mode === 'success' ? resolve(receipt(record)) : reject({ statusCode: 409, data: { code: 'PRICE_CHANGED' } })
    }))
    attempt.suspend(); finish()
    expect(await first).toBe('interrupted'); expect(attempt.receipt).toBeNull()
    expect(storage.getItem(PENDING_KEY)).toBe(original)
    const restored = new OrderAttempt(storage, actor); restored.restore()
    expect(restored.pending).toEqual(attempt.pending)
  })
  it('never clears another identity record from a late visible receipt', async () => {
    const { attempt, storage } = pending()
    await attempt.send(async record => receipt(record))
    const id = attempt.receipt!.id
    attempt.suspend()
    const replacement = JSON.stringify({ ...attempt.pending, actorId: randomUUID() })
    storage.setItem(PENDING_KEY, replacement)
    expect(attempt.acknowledgeReceipt(id)).toBe(false)
    expect(storage.getItem(PENDING_KEY)).toBe(replacement)
  })
  it.each([401, 403])('requires explicit same-identity verification after %s', async statusCode => {
    const { attempt } = pending(), original = structuredClone(attempt.pending)
    await attempt.send(async () => { throw { statusCode } })
    expect(attempt.authorize(actor, 'WAITER')).toBe(true)
    const transport = vi.fn(async (record: PendingOrder) => receipt(record))
    expect(transport).not.toHaveBeenCalled()
    expect(await attempt.send(transport)).toBe('confirmed')
    expect(transport.mock.calls[0]![0]).toEqual(original)
  })
  it('rejects recovery by a different identity without sending', async () => {
    const { attempt, storage } = pending(), original = storage.getItem(PENDING_KEY)
    await attempt.send(async () => { throw { statusCode: 403 } })
    expect(attempt.authorize(randomUUID(), 'ADMIN')).toBe(false)
    const transport = vi.fn()
    expect(await attempt.send(transport)).toBe('interrupted')
    expect(transport).not.toHaveBeenCalled(); expect(storage.getItem(PENDING_KEY)).toBe(original)
  })
})

describe('Polling generation invalidation', () => {
  it('discards old errors after repeated pause/start and keeps only one fresh follow-up', async () => {
    let rejectOld!: (reason: unknown) => void
    const error = vi.fn(), receive = vi.fn()
    const fetch = vi.fn().mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = reject })).mockResolvedValue(3)
    const p = createPoller({ fetch, receive, error, eligible: () => true })
    const first = p.start(); await Promise.resolve()
    p.pause(); void p.start(); p.pause(); const fresh = p.start()
    expect(fetch).toHaveBeenCalledTimes(1)
    rejectOld(Error('Old failure')); await first; await fresh
    expect(error).not.toHaveBeenCalled(); expect(receive).toHaveBeenCalledExactlyOnceWith(3)
    expect(fetch).toHaveBeenCalledTimes(2); p.stop()
  })
  it('aborts the old signal on pause and never accepts a disposed reply', async () => {
    let finish!: (value: number) => void, signal!: AbortSignal
    const receive = vi.fn()
    const p = createPoller({ fetch: s => { signal = s; return new Promise<number>(resolve => { finish = resolve }) }, receive, error: vi.fn(), eligible: () => true })
    const first = p.start(); await Promise.resolve(); p.stop()
    expect(signal.aborted).toBe(true); finish(1); await first
    expect(receive).not.toHaveBeenCalled(); await p.start(); expect(receive).not.toHaveBeenCalled()
  })
})
