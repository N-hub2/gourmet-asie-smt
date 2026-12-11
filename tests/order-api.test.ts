import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import { and, eq, sql } from 'drizzle-orm'
import { randomBytes, randomUUID } from 'node:crypto'
import { createApp, createRouter, toNodeListener } from 'h3'
import { createServer } from 'node:http'
import * as schema from '../server/database/schema'
import { tokenHash } from '../server/auth/password'
const state = vi.hoisted(() => ({ db: null as unknown, access: vi.fn() }))
vi.mock('../server/database/client', () => ({ getDb: () => { state.access(); return state.db } }))
import security from '../server/middleware/security'
import catalog from '../server/api/catalog.get'
import visits from '../server/api/visits/index.get'
import open from '../server/api/tables/[id]/visits.post'
import summary from '../server/api/visits/[id]/index.get'
import submit from '../server/api/visits/[id]/orders.post'
import listOrders from '../server/api/visits/[id]/orders.get'
import detail from '../server/api/orders/[id]/index.get'
import transition from '../server/api/orders/[id]/transitions.post'
import close from '../server/api/visits/[id]/close.post'

const pg = new PGlite()
const db = drizzle(pg, { schema })
state.db = db
const router = createRouter().get('/api/catalog', catalog).get('/api/visits', visits)
  .post('/api/tables/:id/visits', open).get('/api/visits/:id', summary)
  .post('/api/visits/:id/orders', submit).get('/api/visits/:id/orders', listOrders)
  .get('/api/orders/:id', detail).post('/api/orders/:id/transitions', transition)
  .post('/api/visits/:id/close', close)
const server = createServer(toNodeListener(createApp().use(security).use(router)))
const origin = 'http://localhost:3000'
let base: string, adminCookie: string, waiterCookie: string, adminId: string, waiterId: string
async function call(path: string, method = 'GET', body?: unknown, cookie = waiterCookie, key?: string) {
  return fetch(base + path, { method, headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'idempotency-key': key } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) })
}
async function fixture() {
  const [category] = await db.insert(schema.categories).values({ name: 'Test ' + randomUUID() }).returning()
  const [product] = await db.insert(schema.products).values({ categoryId: category!.id, name: 'Boisson test' }).returning()
  const [variant] = await db.insert(schema.productVariants).values({ productId: product!.id, name: 'Volume fictif', priceCents: 123 }).returning()
  const [table] = await db.insert(schema.restaurantTables).values({ name: 'Test ' + randomUUID(), capacity: 2 }).returning()
  const response = await call(`/api/tables/${table!.id}/visits`, 'POST')
  expect(response.status).toBe(200)
  const visit = await response.json() as { id: string }
  return { category: category!, product: product!, variant: variant!, table: table!, visit, body: { items: [{ variantId: variant!.id, quantity: 2, expectedPriceCents: 123 }] } }
}
async function place(f: Awaited<ReturnType<typeof fixture>>, key = randomUUID(), cookie = waiterCookie) {
  const response = await call(`/api/visits/${f.visit.id}/orders`, 'POST', f.body, cookie, key)
  expect(response.status).toBe(200)
  return response.json()
}
beforeAll(async () => {
  process.env.APP_ORIGIN = origin
  await migrate(db, { migrationsFolder: './drizzle' })
  for (const role of ['ADMIN', 'WAITER'] as const) {
    const [user] = await db.insert(schema.users).values({ email: `${role.toLowerCase()}@orders.example.test`, passwordHash: 'unused-session-fixture', role }).returning()
    const token = randomBytes(32).toString('hex')
    await db.insert(schema.sessions).values({ userId: user!.id, tokenHash: tokenHash(token), expiresAt: new Date(Date.now() + 3600000) })
    if (role === 'ADMIN') { adminId = user!.id; adminCookie = 'gourmet_session=' + token }
    else { waiterId = user!.id; waiterCookie = 'gourmet_session=' + token }
  }
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Test server unavailable')
  base = `http://127.0.0.1:${address.port}`
})
afterAll(async () => { await new Promise<void>(resolve => server.close(() => resolve())); await pg.close() })

describe('Commandes via HTTP et PostgreSQL embarqué isolé', () => {
  it('applique et rejoue les trois migrations sans modifier les comptes', async () => {
    await migrate(db, { migrationsFolder: './drizzle' })
    expect((await pg.query('select * from drizzle.__drizzle_migrations')).rows).toHaveLength(3)
    expect(await db.select().from(schema.users)).toHaveLength(2)
    expect((await pg.query("select * from pg_tables where schemaname='public'")).rows).toHaveLength(12)
    const foreignKeys = await pg.query<{ conname: string; definition: string }>("select conname,pg_get_constraintdef(oid) as definition from pg_constraint where connamespace='public'::regnamespace and contype='f'")
    expect(foreignKeys.rows).toHaveLength(15)
    expect(new Set(foreignKeys.rows.map(row => row.conname)).size).toBe(15)
    expect(foreignKeys.rows.find(row => row.conname === 'table_visits_closed_by_users_id_fk')?.definition).toContain('FOREIGN KEY (closed_by) REFERENCES users(id)')
  })
  it('préserve une ligne historique dépassant la nouvelle limite lors de la migration', async () => {
    const legacy = new PGlite()
    try {
      const migrations = readMigrationFiles({ migrationsFolder: './drizzle' })
      await legacy.exec(migrations[0]!.sql.join('\n'))
      expect((await legacy.query("select * from pg_constraint where connamespace='public'::regnamespace and contype='f'")).rows).toHaveLength(14)
      await legacy.exec(`with u as (insert into users(email,password_hash,role) values('legacy@example.test','unused-test-fixture','WAITER') returning id),
        c as (insert into categories(name) values('Test historique') returning id),
        p as (insert into products(category_id,name) select id,'Test' from c returning id),
        v as (insert into product_variants(product_id,name,price_cents) select id,'Test',123 from p returning id),
        t as (insert into restaurant_tables(name,capacity) values('Test',2) returning id),
        vis as (insert into table_visits(table_id,opened_by) select t.id,u.id from t,u returning id),
        o as (insert into orders(visit_id,created_by) select vis.id,u.id from vis,u returning id)
        insert into order_items(order_id,product_id,variant_id,product_name,variant_name,unit_price_cents,quantity)
        select o.id,p.id,v.id,'Nom historique','Volume historique',123,31 from o,p,v`)
      const before = await legacy.query('select * from order_items')
      await legacy.exec(migrations[1]!.sql.join('\n'))
      expect((await legacy.query("select * from pg_constraint where connamespace='public'::regnamespace and contype='f'")).rows).toHaveLength(15)
      expect((await legacy.query('select * from order_items')).rows).toEqual(before.rows)
      expect((await legacy.query('select version,client_request_id,request_hash,submitted_at from orders')).rows[0]).toEqual({ version: 1, client_request_id: null, request_hash: null, submitted_at: null })
      expect((await legacy.query("select convalidated from pg_constraint where conname='item_quantity_maximum'")).rows[0]).toEqual({ convalidated: false })
    } finally { await legacy.close() }
  })
  it('réserve une table et refuse deux ouvertures concurrentes', async () => {
    const [table] = await db.insert(schema.restaurantTables).values({ name: randomUUID(), capacity: 2 }).returning()
    const results = await Promise.all([call(`/api/tables/${table!.id}/visits`, 'POST'), call(`/api/tables/${table!.id}/visits`, 'POST')])
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
    expect(await db.select().from(schema.tableVisits).where(eq(schema.tableVisits.tableId, table!.id))).toHaveLength(1)
  })
  it('refuse une table inactive ou inexistante', async () => {
    const f = await fixture()
    await db.update(schema.restaurantTables).set({ active: false }).where(eq(schema.restaurantTables.id, f.table.id))
    expect((await call(`/api/tables/${f.table.id}/visits`, 'POST')).status).toBe(404)
    expect((await call(`/api/tables/${randomUUID()}/visits`, 'POST')).status).toBe(404)
  })
  it('enregistre prix, noms, acteur, historique, audit et total réels du catalogue', async () => {
    const f = await fixture(), result = await place(f)
    expect(result).toMatchObject({ replayed: false, order: { status: 'SUBMITTED', version: 1, createdBy: waiterId, totalCents: 246 } })
    expect(result.order.items[0]).toMatchObject({ productName: f.product.name, variantName: f.variant.name, unitPriceCents: 123, quantity: 2 })
    expect(result.order.history).toHaveLength(1)
    expect(result.order.history[0]).toMatchObject({ status: 'SUBMITTED', changedBy: waiterId })
    expect(result.order.requestHash).toBeUndefined()
    expect(result.order.clientRequestId).toBeUndefined()
    const [audit] = await db.select().from(schema.auditLogs).where(and(eq(schema.auditLogs.entityId, result.order.id), eq(schema.auditLogs.action, 'SUBMIT_ORDER')))
    expect(audit?.actorId).toBe(waiterId)
    expect(await (await call(`/api/visits/${f.visit.id}`)).json()).toMatchObject({ totalCents: 246 })
    const open = await (await call('/api/visits')).json()
    expect(open.find((row: { id: string }) => row.id === f.visit.id)).toMatchObject({ tableId: f.table.id, totalCents: 246 })
  })
  it('enregistre et relit les notes des boissons, et laisse les autres lignes sans note', async () => {
    const f = await fixture(), key = randomUUID(), notes = [{ text: 'Sans glaçons · Sirop menthe', quantity: 1 }]
    const [other] = await db.insert(schema.productVariants).values({ productId: f.product.id, name: 'Autre volume', priceCents: 456 }).returning()
    const body = { items: [{ ...f.body.items[0]!, notes }, { variantId: other!.id, quantity: 1, expectedPriceCents: 456 }] }
    const { order } = await place({ ...f, body }, key)
    const read = async () => Object.fromEntries((await (await call(`/api/orders/${order.id}`, 'GET', adminCookie)).json()).items.map((item: { variantId: string; notes: unknown }) => [item.variantId, item.notes]))
    expect(await read()).toEqual({ [f.variant.id]: notes, [other!.id]: null })
    expect((await place({ ...f, body }, key)).replayed).toBe(true)
  })
  it('rejoue une demande perdue sans dupliquer commande, historique ou audit', async () => {
    const f = await fixture(), key = randomUUID(), first = await place(f, key), second = await place(f, key)
    expect(second.replayed).toBe(true)
    expect(second.order.id).toBe(first.order.id)
    expect(await db.select().from(schema.orders).where(eq(schema.orders.visitId, f.visit.id))).toHaveLength(1)
    expect(await db.select().from(schema.orderStatusHistory).where(eq(schema.orderStatusHistory.orderId, first.order.id))).toHaveLength(1)
    expect(await db.select().from(schema.auditLogs).where(eq(schema.auditLogs.entityId, first.order.id))).toHaveLength(1)
  })
  it('déduplique les envois simultanés et normalise l’ordre des lignes', async () => {
    const f = await fixture(), key = randomUUID()
    const [other] = await db.insert(schema.productVariants).values({ productId: f.product.id, name: 'Autre volume', priceCents: 456 }).returning()
    f.body.items.push({ variantId: other!.id, quantity: 1, expectedPriceCents: 456 })
    const [a, b] = await Promise.all([place(f, key), place({ ...f, body: { items: [...f.body.items].reverse() } }, key)])
    expect(a.order.id).toBe(b.order.id)
    expect([a.replayed, b.replayed].sort()).toEqual([false, true])
    expect(await db.select().from(schema.orders).where(eq(schema.orders.visitId, f.visit.id))).toHaveLength(1)
  })
  it('conserve deux commandes intentionnelles concurrentes et additionne leurs totaux', async () => {
    const f = await fixture()
    const [a, b] = await Promise.all([place(f), place(f)])
    expect(a.order.id).not.toBe(b.order.id)
    expect(await (await call(`/api/visits/${f.visit.id}`)).json()).toMatchObject({ totalCents: 492 })
  })
  it('lie la clé au contenu, à la visite et à l’acteur', async () => {
    const f = await fixture(), other = await fixture(), key = randomUUID()
    const first = await place(f, key)
    expect((await call(`/api/visits/${f.visit.id}/orders`, 'POST', { items: [{ ...f.body.items[0]!, quantity: 3 }] }, waiterCookie, key)).status).toBe(409)
    expect((await call(`/api/visits/${other.visit.id}/orders`, 'POST', other.body, waiterCookie, key)).status).toBe(409)
    const adminOrder = await place(f, key, adminCookie)
    expect(adminOrder.order.id).not.toBe(first.order.id)
    expect(adminOrder.order.createdBy).toBe(adminId)
  })
  it('refuse un ancien prix puis accepte la confirmation du prix actualisé', async () => {
    const f = await fixture(), key = randomUUID()
    await db.update(schema.productVariants).set({ priceCents: 456 }).where(eq(schema.productVariants.id, f.variant.id))
    const rejected = await call(`/api/visits/${f.visit.id}/orders`, 'POST', f.body, waiterCookie, key)
    expect(rejected.status).toBe(409)
    expect(await rejected.json()).toMatchObject({ data: { code: 'PRICE_CHANGED' } })
    expect(await db.select().from(schema.orders).where(eq(schema.orders.visitId, f.visit.id))).toHaveLength(0)
    const menu = await (await call('/api/catalog')).json()
    expect(menu.find((item: { variantId: string }) => item.variantId === f.variant.id).priceCents).toBe(456)
    f.body.items[0]!.expectedPriceCents = 456
    expect((await place(f, key)).order.totalCents).toBe(912)
  })
  it.each(['category', 'product', 'variant'] as const)('refuse un catalogue inactif : %s', async level => {
    const f = await fixture()
    if (level === 'category') await db.update(schema.categories).set({ active: false }).where(eq(schema.categories.id, f.category.id))
    if (level === 'product') await db.update(schema.products).set({ active: false }).where(eq(schema.products.id, f.product.id))
    if (level === 'variant') await db.update(schema.productVariants).set({ active: false }).where(eq(schema.productVariants.id, f.variant.id))
    expect((await call(`/api/visits/${f.visit.id}/orders`, 'POST', f.body, waiterCookie, randomUUID())).status).toBe(409)
    expect((await (await call('/api/catalog')).json()).some((item: { variantId: string }) => item.variantId === f.variant.id)).toBe(false)
  })
  it('refuse variante inconnue et table désactivée avant l’envoi', async () => {
    const f = await fixture()
    expect((await call(`/api/visits/${f.visit.id}/orders`, 'POST', { items: [{ variantId: randomUUID(), quantity: 1, expectedPriceCents: 1 }] }, waiterCookie, randomUUID())).status).toBe(409)
    await db.update(schema.restaurantTables).set({ active: false }).where(eq(schema.restaurantTables.id, f.table.id))
    expect((await call(`/api/visits/${f.visit.id}/orders`, 'POST', f.body, waiterCookie, randomUUID())).status).toBe(409)
  })
  it('conserve les instantanés et refuse INSERT, UPDATE et DELETE après envoi', async () => {
    const f = await fixture(), { order } = await place(f)
    await db.update(schema.productVariants).set({ priceCents: 456, name: 'Nouveau volume' }).where(eq(schema.productVariants.id, f.variant.id))
    await db.update(schema.products).set({ name: 'Nouveau nom' }).where(eq(schema.products.id, f.product.id))
    const stored = await (await call(`/api/orders/${order.id}`)).json()
    expect(stored.items[0]).toMatchObject({ productName: f.product.name, variantName: f.variant.name, unitPriceCents: 123 })
    await expect(db.update(schema.orderItems).set({ unitPriceCents: 999 }).where(eq(schema.orderItems.id, order.items[0].id))).rejects.toThrow()
    await expect(db.delete(schema.orderItems).where(eq(schema.orderItems.id, order.items[0].id))).rejects.toThrow()
    await expect(db.insert(schema.orderItems).values({ orderId: order.id, productId: f.product.id, variantId: f.variant.id, productName: 'Test', variantName: 'Test', unitPriceCents: 1, quantity: 1 })).rejects.toThrow()
    await expect(db.update(schema.orders).set({ status: 'DRAFT' }).where(eq(schema.orders.id, order.id))).rejects.toThrow()
    await expect(db.update(schema.orders).set({ submittedAt: new Date(0) }).where(eq(schema.orders.id, order.id))).rejects.toThrow()
  })
  it('applique les limites de quantité et de lignes directement dans la base', async () => {
    const f = await fixture()
    const [draft] = await db.insert(schema.orders).values({ visitId: f.visit.id, createdBy: waiterId }).returning()
    const item = { orderId: draft!.id, productId: f.product.id, variantId: f.variant.id, productName: 'Test', variantName: 'Test', unitPriceCents: 123, quantity: 1 }
    await expect(db.insert(schema.orderItems).values({ ...item, quantity: 31 })).rejects.toThrow()
    await db.insert(schema.orderItems).values(Array.from({ length: 30 }, () => item))
    await expect(db.insert(schema.orderItems).values(item)).rejects.toThrow()
    expect(await db.select().from(schema.orderItems).where(eq(schema.orderItems.orderId, draft!.id))).toHaveLength(30)
  })
  it.each([2, 99, null])('refuse une version inattendue à l’envoi initial : %s', async version => {
    const f = await fixture()
    const [draft] = await db.insert(schema.orders).values({ visitId: f.visit.id, createdBy: waiterId }).returning()
    await db.insert(schema.orderItems).values({ orderId: draft!.id, productId: f.product.id, variantId: f.variant.id, productName: 'Test', variantName: 'Test', unitPriceCents: 123, quantity: 1 })
    await expect(pg.query("update orders set status='SUBMITTED',submitted_at=now(),version=$1 where id=$2", [version, draft!.id])).rejects.toMatchObject({ code: '23514' })
    const [stored] = await db.select().from(schema.orders).where(eq(schema.orders.id, draft!.id))
    expect(stored).toMatchObject({ status: 'DRAFT', version: 1, submittedAt: null })
    await pg.query("update orders set status='SUBMITTED',submitted_at=now(),version=1 where id=$1", [draft!.id])
    expect((await db.select().from(schema.orders).where(eq(schema.orders.id, draft!.id)))[0]).toMatchObject({ status: 'SUBMITTED', version: 1 })
  })
  it('impose une hausse exacte de version après envoi, y compris face à NULL', async () => {
    const f = await fixture(), { order } = await place(f)
    for (const version of [1, 3, null]) await expect(pg.query("update orders set status='PREPARING',version=$1 where id=$2", [version, order.id])).rejects.toMatchObject({ code: '23514' })
    await pg.query("update orders set status='PREPARING',version=2 where id=$1", [order.id])
    await expect(pg.query("update orders set status='READY',version=4 where id=$1", [order.id])).rejects.toMatchObject({ code: '23514' })
    await pg.query("update orders set status='READY',version=3 where id=$1", [order.id])
    await pg.query("update orders set status='SERVED',version=4 where id=$1", [order.id])
    expect((await db.select().from(schema.orders).where(eq(schema.orders.id, order.id)))[0]).toMatchObject({ status: 'SERVED', version: 4 })
  })
  it('réserve toutes les transitions et fermetures à ADMIN', async () => {
    const f = await fixture(), { order } = await place(f)
    for (const status of ['PREPARING', 'READY', 'SERVED', 'CANCELLED']) expect((await call(`/api/orders/${order.id}/transitions`, 'POST', { status, expectedVersion: 1, reason: 'Test' })).status).toBe(403)
    expect((await call(`/api/visits/${f.visit.id}/close`, 'POST')).status).toBe(403)
    expect((await call(`/api/orders/${order.id}/transitions`, 'POST', { status: 'SERVED', expectedVersion: 1 }, adminCookie)).status).toBe(409)
    expect((await call(`/api/orders/${order.id}/transitions`, 'POST', { status: 'CANCELLED', expectedVersion: 1 }, adminCookie)).status).toBe(400)
  })
  it('annule avec motif, historique et audit ; exclut le montant du total actif', async () => {
    const f = await fixture(), { order } = await place(f)
    const response = await call(`/api/orders/${order.id}/transitions`, 'POST', { status: 'CANCELLED', expectedVersion: 1, reason: 'Erreur de saisie test' }, adminCookie)
    expect(response.status).toBe(200)
    const cancelled = await response.json()
    expect(cancelled).toMatchObject({ status: 'CANCELLED', version: 2, totalCents: 246 })
    expect(cancelled.history[1]).toMatchObject({ changedBy: adminId, reason: 'Erreur de saisie test' })
    expect(await (await call(`/api/visits/${f.visit.id}`)).json()).toMatchObject({ totalCents: 0 })
    expect((await db.select().from(schema.auditLogs).where(eq(schema.auditLogs.entityId, order.id))).map(row => row.action)).toEqual(['SUBMIT_ORDER', 'CHANGE_ORDER_STATUS'])
  })
  it('rejette les motifs invalides via HTTP sans modifier statut, historique ou audit', async () => {
    const f = await fixture(), { order } = await place(f)
    for (const reason of [undefined, null, '', ' \t ', '\u200B\u200D', '\u2060\uFEFF', '\u0301', '\u2800', 'x'.repeat(501), 'Test\u0000']) {
      expect((await call(`/api/orders/${order.id}/transitions`, 'POST', { status: 'CANCELLED', expectedVersion: 1, reason }, adminCookie)).status).toBe(400)
    }
    expect(await (await call(`/api/orders/${order.id}`)).json()).toMatchObject({ status: 'SUBMITTED', version: 1 })
    expect(await db.select().from(schema.orderStatusHistory).where(eq(schema.orderStatusHistory.orderId, order.id))).toHaveLength(1)
    expect(await db.select().from(schema.auditLogs).where(eq(schema.auditLogs.entityId, order.id))).toHaveLength(1)
  })
  it('enregistre le motif normalisé dans historique et audit, ou annule tout si l’historique échoue', async () => {
    const f = await fixture(), { order } = await place(f)
    const reason = 'Erreur de saisie — thé 🍵'
    await db.execute(sql`alter table order_status_history add constraint reject_cancel_reason check (reason is null or reason <> 'Erreur de saisie — thé 🍵') not valid`)
    try {
      expect((await call(`/api/orders/${order.id}/transitions`, 'POST', { status: 'CANCELLED', expectedVersion: 1, reason: '  Erreur\t de saisie — thé 🍵  ' }, adminCookie)).status).toBe(500)
      const stored = await (await call(`/api/orders/${order.id}`)).json()
      expect(stored).toMatchObject({ status: 'SUBMITTED', version: 1 })
      expect(stored.history).toHaveLength(1)
      expect(await db.select().from(schema.auditLogs).where(eq(schema.auditLogs.entityId, order.id))).toHaveLength(1)
    } finally { await db.execute(sql`alter table order_status_history drop constraint reject_cancel_reason`) }
    const response = await call(`/api/orders/${order.id}/transitions`, 'POST', { status: 'CANCELLED', expectedVersion: 1, reason: '  Erreur\t de saisie — thé 🍵  ' }, adminCookie)
    expect(response.status).toBe(200)
    const cancelled = await response.json()
    expect(cancelled.history[1]).toMatchObject({ reason, changedBy: adminId })
    const [audit] = await db.select().from(schema.auditLogs).where(and(eq(schema.auditLogs.entityId, order.id), eq(schema.auditLogs.action, 'CHANGE_ORDER_STATUS')))
    expect(audit).toMatchObject({ actorId: adminId, metadata: { reason, from: 'SUBMITTED', to: 'CANCELLED' } })
  })
  it('gère le cycle complet, les versions et la fermeture sans mélanger les visites', async () => {
    const f = await fixture(), { order } = await place(f)
    expect((await call(`/api/visits/${f.visit.id}/close`, 'POST', {}, adminCookie)).status).toBe(409)
    let version = 1
    for (const status of ['PREPARING', 'READY', 'SERVED']) {
      const response = await call(`/api/orders/${order.id}/transitions`, 'POST', { status, expectedVersion: version }, adminCookie)
      expect(response.status).toBe(200)
      const nextVersion = (await response.json()).version
      expect(nextVersion).toBe(version + 1)
      version = nextVersion
    }
    expect((await call(`/api/orders/${order.id}/transitions`, 'POST', { status: 'CANCELLED', expectedVersion: version, reason: 'Test' }, adminCookie)).status).toBe(409)
    expect((await call(`/api/visits/${f.visit.id}/close`, 'POST', {}, adminCookie)).status).toBe(200)
    expect((await call(`/api/visits/${f.visit.id}/orders`, 'POST', f.body, waiterCookie, randomUUID())).status).toBe(409)
    const next = await (await call(`/api/tables/${f.table.id}/visits`, 'POST')).json()
    expect(next.id).not.toBe(f.visit.id)
    expect(await (await call(`/api/visits/${next.id}`)).json()).toMatchObject({ totalCents: 0 })
  })
  it('rejette une version concurrente obsolète', async () => {
    const f = await fixture(), { order } = await place(f)
    const results = await Promise.all(['PREPARING', 'CANCELLED'].map(status => call(`/api/orders/${order.id}/transitions`, 'POST', { status, expectedVersion: 1, reason: 'Test' }, adminCookie)))
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
  })
  it('sérialise fermeture et envoi concurrents sans fermer une visite avec commande en cours', async () => {
    const f = await fixture()
    const results = await Promise.all([
      call(`/api/visits/${f.visit.id}/close`, 'POST', {}, adminCookie),
      call(`/api/visits/${f.visit.id}/orders`, 'POST', f.body, waiterCookie, randomUUID()),
    ])
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
    const visit = await (await call(`/api/visits/${f.visit.id}`)).json()
    const rows = await db.select().from(schema.orders).where(eq(schema.orders.visitId, f.visit.id))
    expect(!!visit.closedAt && rows.some(row => row.status === 'SUBMITTED')).toBe(false)
  })
  it('annule statut et fermeture si leurs audits échouent', async () => {
    const f = await fixture(), { order } = await place(f)
    await db.execute(sql`alter table audit_logs add constraint reject_order_mutations check (action not in ('CHANGE_ORDER_STATUS','CLOSE_VISIT')) not valid`)
    try {
      expect((await call(`/api/orders/${order.id}/transitions`, 'POST', { status: 'CANCELLED', expectedVersion: 1, reason: 'Test' }, adminCookie)).status).toBe(500)
      const stored = await (await call(`/api/orders/${order.id}`)).json()
      expect(stored).toMatchObject({ status: 'SUBMITTED', version: 1 })
      expect(stored.history).toHaveLength(1)
      const other = await fixture()
      expect((await call(`/api/visits/${other.visit.id}/close`, 'POST', {}, adminCookie)).status).toBe(500)
      expect(await (await call(`/api/visits/${other.visit.id}`)).json()).toMatchObject({ closedAt: null })
    } finally { await db.execute(sql`alter table audit_logs drop constraint reject_order_mutations`) }
  })
  it('rejoue après fermeture et modification du catalogue sans nouvel ordre', async () => {
    const f = await fixture(), key = randomUUID(), first = await place(f, key)
    await call(`/api/orders/${first.order.id}/transitions`, 'POST', { status: 'CANCELLED', expectedVersion: 1, reason: 'Test' }, adminCookie)
    await call(`/api/visits/${f.visit.id}/close`, 'POST', {}, adminCookie)
    await db.update(schema.productVariants).set({ priceCents: 999 }).where(eq(schema.productVariants.id, f.variant.id))
    const replay = await place(f, key)
    expect(replay).toMatchObject({ replayed: true, order: { id: first.order.id, status: 'CANCELLED' } })
  })
  it('annule commande, articles et historique si l’audit échoue ; permet le nouvel essai', async () => {
    const f = await fixture(), key = randomUUID()
    await db.execute(sql`alter table audit_logs add constraint reject_order_audit check (action <> 'SUBMIT_ORDER') not valid`)
    try {
      const response = await call(`/api/visits/${f.visit.id}/orders`, 'POST', f.body, waiterCookie, key)
      expect(response.status).toBe(500)
      expect(await response.text()).not.toContain('insert into')
      expect(await db.select().from(schema.orders).where(eq(schema.orders.visitId, f.visit.id))).toHaveLength(0)
      expect((await pg.query('select count(*)::int as n from order_items i left join orders o on o.id=i.order_id where o.id is null')).rows[0]).toEqual({ n: 0 })
    } finally { await db.execute(sql`alter table audit_logs drop constraint reject_order_audit`) }
    expect((await place(f, key)).replayed).toBe(false)
  })
  it('refuse accès anonyme, clé absente, quantités et champs forgés', async () => {
    const f = await fixture()
    for (const path of ['/api/catalog', '/api/visits', `/api/visits/${f.visit.id}`]) expect((await call(path, 'GET', undefined, '')).status).toBe(401)
    expect((await call(`/api/visits/${f.visit.id}/orders`, 'POST', f.body, '', randomUUID())).status).toBe(401)
    expect((await call(`/api/visits/${f.visit.id}/orders`, 'POST', f.body)).status).toBe(400)
    expect((await call(`/api/visits/${f.visit.id}/orders`, 'POST', f.body, waiterCookie, 'invalid')).status).toBe(400)
    for (const quantity of [0, 31, 1.5]) expect((await call(`/api/visits/${f.visit.id}/orders`, 'POST', { items: [{ ...f.body.items[0]!, quantity }] }, waiterCookie, randomUUID())).status).toBe(400)
    expect((await call(`/api/visits/${f.visit.id}/orders`, 'POST', { ...f.body, priceCents: 1 }, waiterCookie, randomUUID())).status).toBe(400)
    expect((await call('/api/visits/not-a-uuid')).status).toBe(400)
  })
  it('protège origine, limite de corps et pagination avant traitement', async () => {
    const f = await fixture()
    const path = `/api/visits/${f.visit.id}/orders`
    state.access.mockClear()
    expect((await call(path, 'POST', { padding: 'x'.repeat(20000) }, waiterCookie, randomUUID())).status).toBe(413)
    expect(state.access).not.toHaveBeenCalled()
    expect((await fetch(base + path, { method: 'POST', headers: { origin: 'http://invalid.test', 'content-type': 'application/json', cookie: waiterCookie }, body: '{}' })).status).toBe(403)
    expect((await call(`/api/visits/${f.visit.id}/orders?limit=101`)).status).toBe(400)
    await place(f)
    expect(await (await call(`/api/visits/${f.visit.id}/orders?limit=1&offset=0`)).json()).toHaveLength(1)
  })
})
