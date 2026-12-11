import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { eq, sql } from 'drizzle-orm'
import { randomBytes, randomUUID } from 'node:crypto'
import { createApp, createRouter, toNodeListener } from 'h3'
import { createServer } from 'node:http'
import * as schema from '../server/database/schema'
import type { AdminOrdersPage, TableOverview } from '../shared/types/management-read'
import { adminOrdersQuerySchema, encodeOrderCursor } from '../shared/validation/management-read'
import { tokenHash } from '../server/auth/password'
import { adminOrders, tableOverview } from '../server/services/management-read'
const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../server/database/client', () => ({ getDb: () => state.db }))
import security from '../server/middleware/security'
import overviewRoute from '../server/api/table-overview.get'
import adminRoute from '../server/api/admin/orders.get'
import submitRoute from '../server/api/visits/[id]/orders.post'
import transitionRoute from '../server/api/orders/[id]/transitions.post'
import detailRoute from '../server/api/orders/[id]/index.get'

const pg = new PGlite()
const queries: string[] = []
const db = drizzle(pg, { schema, logger: { logQuery(query) { queries.push(query) } } })
state.db = db
const router = createRouter().get('/api/table-overview', overviewRoute).get('/api/admin/orders', adminRoute)
  .post('/api/visits/:id/orders', submitRoute).post('/api/orders/:id/transitions', transitionRoute).get('/api/orders/:id', detailRoute)
const server = createServer(toNodeListener(createApp().use(security).use(router)))
const origin = 'http://localhost:3000'
let base: string, adminId: string, waiterId: string, adminCookie: string, waiterCookie: string
beforeAll(async () => {
  process.env.APP_ORIGIN = origin
  await migrate(db, { migrationsFolder: './drizzle' })
  for (const role of ['ADMIN', 'WAITER'] as const) {
    const [u] = await db.insert(schema.users).values({ email: `${role.toLowerCase()}@read-model.example.test`, passwordHash: 'unused-session-fixture', role }).returning()
    const token = randomBytes(32).toString('hex')
    await db.insert(schema.sessions).values({ userId: u!.id, tokenHash: tokenHash(token), expiresAt: new Date(Date.now() + 3600000) })
    if (role === 'ADMIN') { adminId = u!.id; adminCookie = 'gourmet_session=' + token }
    else { waiterId = u!.id; waiterCookie = 'gourmet_session=' + token }
  }
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw new Error('Test server unavailable')
  base = `http://127.0.0.1:${addr.port}`
})
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); await pg.close() })
const get = (path: string, cookie = adminCookie) => fetch(base + path, { headers: cookie ? { cookie } : {} })
async function post(path: string, body: unknown, cookie = adminCookie, key?: string) {
  return fetch(base + path, { method: 'POST', headers: { cookie, origin, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) }, body: JSON.stringify(body) })
}
async function table(active = true) {
  const [row] = await db.insert(schema.restaurantTables).values({ name: 'Table fictive ' + randomUUID(), capacity: 2, active }).returning()
  return row!
}
async function fixture() {
  const t = await table()
  const [v] = await db.insert(schema.tableVisits).values({ tableId: t.id, openedBy: waiterId }).returning()
  const [c] = await db.insert(schema.categories).values({ name: 'Catégorie fictive ' + randomUUID() }).returning()
  const [p] = await db.insert(schema.products).values({ categoryId: c!.id, name: 'Boisson fictive' }).returning()
  const [variant] = await db.insert(schema.productVariants).values({ productId: p!.id, name: 'Volume fictif', priceCents: 123 }).returning()
  return { table: t, visit: v!, product: p!, variant: variant! }
}
type Fixture = Awaited<ReturnType<typeof fixture>>
async function order(f: Fixture, status: typeof schema.orders.$inferSelect.status = 'SUBMITTED', prices = [123, 456]) {
  const [o] = await db.insert(schema.orders).values({ visitId: f.visit.id, createdBy: waiterId, clientRequestId: randomUUID(), requestHash: 'a'.repeat(64) }).returning()
  await db.insert(schema.orderItems).values(prices.map((price, i) => ({ orderId: o!.id, productId: f.product.id, variantId: f.variant.id, productName: 'Nom historique fictif', variantName: 'Volume historique', unitPriceCents: price, quantity: i + 1 })))
  if (status !== 'DRAFT') {
    await db.update(schema.orders).set({ status: 'SUBMITTED', submittedAt: new Date() }).where(eq(schema.orders.id, o!.id))
    let version = 1
    for (const next of status === 'CANCELLED' ? ['CANCELLED'] as const : status === 'SUBMITTED' ? [] : status === 'PREPARING' ? ['PREPARING'] as const : status === 'READY' ? ['PREPARING', 'READY'] as const : ['PREPARING', 'READY', 'SERVED'] as const) {
      await db.update(schema.orders).set({ status: next, version: ++version }).where(eq(schema.orders.id, o!.id))
    }
  }
  return o!
}
async function overview(tid: string) {
  const r = await get('/api/table-overview', waiterCookie)
  expect(r.status).toBe(200)
  const response = await r.json() as TableOverview
  expect(response.serverNow).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/)
  return response.tables.find(t => t.tableId === tid)!
}

describe('Lecture HTTP et agrégations isolées sur PGlite', () => {
  it('returns a valid server clock even without tables', async () => {
    const response = await get('/api/table-overview')
    expect(response.status).toBe(200)
    const body = await response.json() as TableOverview
    expect(Number.isFinite(Date.parse(body.serverNow))).toBe(true)
    expect(body).toMatchObject({ alertAfterSeconds: 120, tables: [] })
  })
  it('shows free active and inactive tables without inventing a visit', async () => {
    for (const active of [true, false]) {
      const t = await table(active)
      expect(await overview(t.id)).toEqual({ tableId: t.id, tableName: t.name, active, visitId: null, openedAt: null, effectiveOrderCount: 0, totalCents: 0, displayStatus: 'Libre', needsReview: false })
    }
  })
  it('shows a recently opened visit as occupied', async () => {
    const f = await fixture()
    expect(await overview(f.table.id)).toMatchObject({ visitId: f.visit.id, effectiveOrderCount: 0, displayStatus: 'Occupée', needsReview: false })
  })
  it.each([['119.999999', 'Occupée', false], ['120', 'À vérifier', true], ['120.000001', 'À vérifier', true]] as const)('uses the database clock at exactly %s seconds', async (seconds, displayStatus, needsReview) => {
    const f = await fixture()
    await db.transaction(async tx => {
      // transaction_timestamp() stays fixed across setup and the nested read service.
      await tx.update(schema.tableVisits).set({ openedAt: sql`transaction_timestamp()-${seconds}::numeric * interval '1 second'` }).where(eq(schema.tableVisits.id, f.visit.id))
      const body = await tableOverview(tx)
      expect(body.tables.find(t => t.tableId === f.table.id)).toMatchObject({ displayStatus, needsReview })
    })
  })
  it('does not count DRAFT and counts each effective order once despite multiple lines', async () => {
    const f = await fixture()
    await db.update(schema.tableVisits).set({ openedAt: sql`now()-interval '5 minutes'` }).where(eq(schema.tableVisits.id, f.visit.id))
    await order(f, 'DRAFT', [9999]); await order(f, 'CANCELLED', [8888])
    expect(await overview(f.table.id)).toMatchObject({ effectiveOrderCount: 0, totalCents: 0, needsReview: true })
    for (const status of ['SUBMITTED', 'PREPARING', 'READY', 'SERVED'] as const) await order(f, status)
    expect(await overview(f.table.id)).toMatchObject({ effectiveOrderCount: 4, totalCents: 4140, displayStatus: 'Occupée', needsReview: false })
  })
  it('counts a free effective order and suppresses the overdue warning', async () => {
    const f = await fixture()
    await db.update(schema.tableVisits).set({ openedAt: sql`now()-interval '5 minutes'` }).where(eq(schema.tableVisits.id, f.visit.id))
    await order(f, 'SERVED', [0])
    expect(await overview(f.table.id)).toMatchObject({ effectiveOrderCount: 1, totalCents: 0, needsReview: false, displayStatus: 'Occupée' })
  })
  it('reactivates the warning when all effective orders are cancelled through the existing API', async () => {
    const f = await fixture()
    await db.update(schema.tableVisits).set({ openedAt: sql`now()-interval '5 minutes'` }).where(eq(schema.tableVisits.id, f.visit.id))
    const payload = { items: [{ variantId: f.variant.id, quantity: 2, expectedPriceCents: 123 }] }
    const key = randomUUID()
    const submitted = await post(`/api/visits/${f.visit.id}/orders`, payload, waiterCookie, key)
    expect(submitted.status).toBe(200)
    const body = await submitted.json()
    expect(await overview(f.table.id)).toMatchObject({ effectiveOrderCount: 1, totalCents: 246, needsReview: false })
    expect((await post(`/api/orders/${body.order.id}/transitions`, { status: 'CANCELLED', expectedVersion: 1, reason: 'Erreur fictive' })).status).toBe(200)
    expect(await overview(f.table.id)).toMatchObject({ effectiveOrderCount: 0, totalCents: 0, needsReview: true })
    const replay = await post(`/api/visits/${f.visit.id}/orders`, payload, waiterCookie, key)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toMatchObject({ replayed: true, order: { id: body.order.id, status: 'CANCELLED' } })
    expect((await get('/api/orders/' + body.order.id, waiterCookie)).status).toBe(200)
  })
  it('ignores closed visits but retains open visits on inactive tables', async () => {
    const f = await fixture(); await order(f, 'SERVED')
    await db.update(schema.tableVisits).set({ closedAt: new Date(), closedBy: adminId }).where(eq(schema.tableVisits.id, f.visit.id))
    expect(await overview(f.table.id)).toMatchObject({ visitId: null, totalCents: 0, displayStatus: 'Libre' })
    const [visit] = await db.insert(schema.tableVisits).values({ tableId: f.table.id, openedBy: waiterId }).returning()
    await db.update(schema.restaurantTables).set({ active: false }).where(eq(schema.restaurantTables.id, f.table.id))
    expect(await overview(f.table.id)).toMatchObject({ active: false, visitId: visit!.id, effectiveOrderCount: 0 })
  })
  it('requires a session for both endpoints and ADMIN for the central order list', async () => {
    expect((await get('/api/table-overview', '')).status).toBe(401)
    expect((await get('/api/admin/orders', '')).status).toBe(401)
    expect((await get('/api/admin/orders', waiterCookie)).status).toBe(403)
    expect((await get('/api/table-overview', waiterCookie)).status).toBe(200)
    expect((await get('/api/admin/orders', adminCookie)).status).toBe(200)
    await expect(adminOrders(db, { id: waiterId, email: 'unused@example.test', role: 'WAITER' }, { limit: 1 })).rejects.toMatchObject({ statusCode: 403 })
  })
  it('returns historical totals, line counts and unit counts without internal identities', async () => {
    const f = await fixture(), o = await order(f, 'CANCELLED')
    await db.update(schema.productVariants).set({ priceCents: 9999 }).where(eq(schema.productVariants.id, f.variant.id))
    const response = await get('/api/admin/orders?status=CANCELLED&limit=100')
    expect(response.status).toBe(200)
    const body = await response.json() as AdminOrdersPage
    const row = body.orders.find(r => r.id === o.id)!
    expect(row).toMatchObject({ tableId: f.table.id, tableName: f.table.name, visitId: f.visit.id, status: 'CANCELLED', version: 2, lineCount: 2, itemCount: 3, totalCents: 1035 })
    expect(Object.keys(row).sort()).toEqual(['id', 'tableId', 'tableName', 'visitId', 'status', 'version', 'createdAt', 'submittedAt', 'lineCount', 'itemCount', 'totalCents'].sort())
    expect(JSON.stringify(body)).not.toMatch(/clientRequestId|client_request_id|requestHash|request_hash|password|token/i)
  })
  it.each(['DRAFT', 'SUBMITTED', 'PREPARING', 'READY', 'SERVED', 'CANCELLED'] as const)('filters %s orders', async status => {
    const f = await fixture(), o = await order(f, status)
    const response = await get('/api/admin/orders?status=' + status + '&limit=100')
    const body = await response.json() as AdminOrdersPage
    expect(response.status).toBe(200)
    expect(body.orders.some(row => row.id === o.id)).toBe(true)
    expect(body.orders.every(row => row.status === status)).toBe(true)
    if (status === 'DRAFT') expect(body.orders.find(row => row.id === o.id)?.submittedAt).toBeNull()
  })
  it('paginates ties and PostgreSQL microseconds without duplicates or omissions', async () => {
    const f = await fixture(), ids: string[] = []
    for (let i = 0; i < 4; i++) {
      const o = await order(f, 'READY'); ids.push(o.id)
      const time = i === 0 ? '2090-01-01T00:00:00.000002Z' : '2090-01-01T00:00:00.000001Z'
      await db.execute(sql`update orders set created_at=${time}::timestamptz where id=${o.id}`)
    }
    const seen: string[] = []; let cursor: string | null = null
    for (let i = 0; i < 4; i++) {
      const response = await get('/api/admin/orders?status=READY&limit=1' + (cursor ? '&cursor=' + cursor : ''))
      expect(response.status).toBe(200)
      const body = await response.json() as AdminOrdersPage
      expect(body.orders).toHaveLength(1)
      seen.push(body.orders[0]!.id); cursor = body.page.nextCursor
      expect(body.orders[0]!.createdAt).toMatch(/\.00000[12]Z$/)
    }
    expect(seen).toEqual([ids[0], ...ids.slice(1).sort().reverse()])
    expect(new Set(seen).size).toBe(4)
  })
  it('returns an empty final page with bounded defaults and no next cursor', async () => {
    const cursor = encodeOrderCursor({ createdAt: '1900-01-01T00:00:00.000000Z', id: randomUUID() })
    const response = await get('/api/admin/orders?cursor=' + cursor)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ orders: [], page: { limit: 50, hasMore: false, nextCursor: null } })
    const normal = await (await get('/api/admin/orders')).json() as AdminOrdersPage
    expect(normal.orders.length).toBeLessThanOrEqual(50)
  })
  it.each(['limit=0', 'limit=101', 'limit=-1', 'limit=1.5', 'limit=', 'limit=1e2', 'limit=1&limit=2', 'status=UNKNOWN', 'status=READY&status=SERVED', 'offset=0', 'cursor=abc', 'cursor=' + 'x'.repeat(257), 'unknown=1'])('rejects invalid query %s', async query => {
    expect((await get('/api/admin/orders?' + query)).status).toBe(400)
  })
  it('rejects malformed cursor values and unwanted overview parameters', async () => {
    for (const value of [{ createdAt: 'not-a-date', id: randomUUID() }, { createdAt: '0000-01-01T00:00:00.000000Z', id: randomUUID() }, { createdAt: '2090-01-01T00:00:00.000001Z', id: 'bad' }, { createdAt: '2090-01-01T00:00:00.000001Z', id: randomUUID(), extra: true }]) {
      const cursor = Buffer.from(JSON.stringify(value)).toString('base64url')
      expect((await get('/api/admin/orders?cursor=' + cursor)).status).toBe(400)
    }
    expect((await get('/api/table-overview?now=2090-01-01')).status).toBe(400)
    expect((await get('/api/table-overview?alertAfterSeconds=0')).status).toBe(400)
    expect(adminOrdersQuerySchema.safeParse({ status: "READY' OR true --" }).success).toBe(false)
  })
  it('has a constant query count, a page-first bound, and a read-only snapshot', async () => {
    const counts: number[] = []
    for (const limit of [1, 10]) {
      queries.length = 0
      expect((await get('/api/admin/orders?limit=' + limit)).status).toBe(200)
      counts.push(queries.length)
      expect(queries.filter(q => q.includes('with "order_page"'))).toHaveLength(1)
      expect(queries.some(q => q.includes('read only') && q.includes('repeatable read'))).toBe(true)
      expect(queries.some(q => /\b(insert|update|delete|alter|grant)\b/i.test(q))).toBe(false)
    }
    expect(counts[0]).toBe(counts[1]); expect(counts[0]).toBeLessThan(10)
    queries.length = 0; await get('/api/table-overview')
    expect(queries.filter(q => q.includes('with "effective_totals"'))).toHaveLength(1)
  })
  it('does not change application rows or the migration journal on reads', async () => {
    async function snapshot() {
      const rows = await pg.query<{ value: string }>(`select jsonb_build_object(
        'tables',(select jsonb_agg(to_jsonb(t) order by id) from restaurant_tables t),
        'visits',(select jsonb_agg(to_jsonb(t) order by id) from table_visits t),
        'orders',(select jsonb_agg(to_jsonb(t) order by id) from orders t),
        'items',(select jsonb_agg(to_jsonb(t) order by id) from order_items t),
        'audit',(select jsonb_agg(to_jsonb(t) order by id) from audit_logs t),
        'history',(select jsonb_agg(to_jsonb(t) order by id) from order_status_history t),
        'journal',(select jsonb_agg(to_jsonb(t) order by id) from drizzle.__drizzle_migrations t))::text as value`)
      return rows.rows[0]!.value
    }
    const before = await snapshot()
    await get('/api/table-overview'); await get('/api/admin/orders?limit=3')
    expect(await snapshot()).toBe(before)
  })
})
