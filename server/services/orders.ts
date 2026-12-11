import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { createError } from 'h3'
import type { StaffSession } from '../../shared/types/auth'
import { identifierSchema, orderSubmissionSchema, transitionSchema, type OrderSubmission, type OrderTransition } from '../../shared/validation/orders'
import * as schema from '../database/schema'
import { submissionHash, transitions } from './order-rules'

const { orders, orderItems, orderStatusHistory, auditLogs, tableVisits, restaurantTables, categories, products, productVariants } = schema
const fail = (statusCode: number, message: string) => createError({ statusCode, message })
function admin(actor: StaffSession) { if (actor.role !== 'ADMIN') throw fail(403, 'Accès réservé à l’administration.') }
const orderFields = { id: orders.id, visitId: orders.visitId, createdBy: orders.createdBy, status: orders.status, version: orders.version, submittedAt: orders.submittedAt, createdAt: orders.createdAt }
function money(value: string) {
  const amount = Number(value)
  if (!Number.isSafeInteger(amount) || amount < 0) throw fail(500, 'Le total ne peut pas être calculé.')
  return amount
}
const activeTotal = sql<string>`coalesce(sum(case when ${orders.status} not in ('DRAFT','CANCELLED') then ${orderItems.unitPriceCents}::numeric * ${orderItems.quantity} else 0 end),0)::text`
async function transactionLimits<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>) {
  await db.execute(sql`set local lock_timeout = '3s'`)
  await db.execute(sql`set local statement_timeout = '10s'`)
}

async function readOrder<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>, orderId: string) {
  const [order] = await db.select(orderFields).from(orders).where(eq(orders.id, orderId))
  if (!order) throw fail(404, 'Commande introuvable.')
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.id))
  const history = await db.select().from(orderStatusHistory).where(eq(orderStatusHistory.orderId, orderId)).orderBy(asc(orderStatusHistory.createdAt), asc(orderStatusHistory.id))
  return { ...order, items, history, totalCents: money(items.reduce((total, item) => total + BigInt(item.unitPriceCents) * BigInt(item.quantity), BigInt(0)).toString()) }
}

export async function getOrder<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>, orderId: string) {
  return db.transaction(tx => readOrder(tx, orderId), { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

export async function listOpenVisits<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>) {
  const rows = await db.select({ id: tableVisits.id, tableId: tableVisits.tableId, tableName: restaurantTables.name, openedAt: tableVisits.openedAt, openedBy: tableVisits.openedBy, total: activeTotal })
    .from(tableVisits).innerJoin(restaurantTables, eq(restaurantTables.id, tableVisits.tableId))
    .leftJoin(orders, eq(orders.visitId, tableVisits.id)).leftJoin(orderItems, eq(orderItems.orderId, orders.id))
    .where(isNull(tableVisits.closedAt)).groupBy(tableVisits.id, restaurantTables.id).orderBy(asc(restaurantTables.name))
  return rows.map(({ total, ...visit }) => ({ ...visit, totalCents: money(total) }))
}

export async function visitSummary<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>, visitId: string) {
  const [row] = await db.select({ id: tableVisits.id, tableId: tableVisits.tableId, openedBy: tableVisits.openedBy, openedAt: tableVisits.openedAt, closedAt: tableVisits.closedAt, closedBy: tableVisits.closedBy, total: activeTotal })
    .from(tableVisits).leftJoin(orders, eq(orders.visitId, tableVisits.id)).leftJoin(orderItems, eq(orderItems.orderId, orders.id))
    .where(eq(tableVisits.id, visitId)).groupBy(tableVisits.id)
  if (!row) throw fail(404, 'Visite introuvable.')
  const { total, ...visit } = row
  return { ...visit, totalCents: money(total) }
}

export async function listVisitOrders<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>, visitId: string, limit: number, offset: number) {
  await visitSummary(db, visitId)
  return db.select(orderFields).from(orders).where(and(eq(orders.visitId, visitId), sql`${orders.status} <> 'DRAFT'`)).orderBy(desc(orders.createdAt), desc(orders.id)).limit(limit).offset(offset)
}

export async function openVisit<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>, actor: StaffSession, tableId: string) {
  return db.transaction(async tx => {
    await transactionLimits(tx)
    const [table] = await tx.select().from(restaurantTables).where(eq(restaurantTables.id, tableId)).for('update')
    if (!table?.active) throw fail(404, 'Table indisponible.')
    const [existing] = await tx.select({ id: tableVisits.id }).from(tableVisits).where(and(eq(tableVisits.tableId, tableId), isNull(tableVisits.closedAt)))
    if (existing) throw fail(409, 'Cette table possède déjà une visite ouverte.')
    const [visit] = await tx.insert(tableVisits).values({ tableId, openedBy: actor.id }).returning()
    if (!visit) throw fail(500, 'Ouverture de la visite impossible.')
    await tx.insert(auditLogs).values({ actorId: actor.id, action: 'OPEN_VISIT', entityType: 'table_visits', entityId: visit.id })
    return visit
  })
}

export async function submitOrder<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>, actor: StaffSession, visitId: string, key: string, input: OrderSubmission) {
  // Validate at the service boundary as well as at the transport boundary.
  const parsed = orderSubmissionSchema.safeParse(input)
  if (!parsed.success || !identifierSchema.safeParse(key).success) throw fail(400, 'Commande ou clé d’idempotence invalide.')
  const requestHash = submissionHash(actor.id, visitId, parsed.data)
  return db.transaction(async tx => {
    await transactionLimits(tx)
    // Serialises retries across visits for this actor/key, including lost responses.
    // Hash collisions only cause extra waiting. The UNIQUE constraint is authoritative.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${actor.id + ':' + key.toLowerCase()}, 0))`)
    const [prior] = await tx.select({ id: orders.id, requestHash: orders.requestHash }).from(orders).where(and(eq(orders.createdBy, actor.id), eq(orders.clientRequestId, key)))
    if (prior) {
      if (prior.requestHash !== requestHash) throw fail(409, 'Cette clé d’idempotence correspond à une autre commande.')
      return { order: await readOrder(tx, prior.id), replayed: true }
    }
    const [visit] = await tx.select().from(tableVisits).where(eq(tableVisits.id, visitId)).for('update')
    if (!visit) throw fail(404, 'Visite introuvable.')
    if (visit.closedAt) throw fail(409, 'Cette visite est fermée.')
    const [table] = await tx.select().from(restaurantTables).where(eq(restaurantTables.id, visit.tableId)).for('share')
    if (!table?.active) throw fail(409, 'Cette table est indisponible.')
    const inputItems = [...parsed.data.items].sort((a, b) => a.variantId.localeCompare(b.variantId))
    // Lock catalogue rows in a stable order. FOR SHARE also blocks price/active edits.
    const variants = await tx.select().from(productVariants).where(inArray(productVariants.id, inputItems.map(item => item.variantId))).orderBy(asc(productVariants.id)).for('share')
    const productIds = [...new Set(variants.map(item => item.productId))].sort()
    if (variants.length !== inputItems.length) throw fail(409, 'Une variante est indisponible.')
    const productRows = await tx.select().from(products).where(inArray(products.id, productIds)).orderBy(asc(products.id)).for('share')
    const categoryIds = [...new Set(productRows.map(item => item.categoryId))].sort()
    const categoryRows = await tx.select().from(categories).where(inArray(categories.id, categoryIds)).orderBy(asc(categories.id)).for('share')
    const lines = inputItems.map(item => {
      const variant = variants.find(row => row.id === item.variantId.toLowerCase())!
      const product = productRows.find(row => row.id === variant.productId)!
      const category = categoryRows.find(row => row.id === product.categoryId)!
      if (!variant.active || !product.active || !category.active) throw fail(409, 'Un produit sélectionné est indisponible.')
      if (variant.priceCents !== item.expectedPriceCents) throw createError({ statusCode: 409, message: 'Le prix a changé. Actualisez le menu et confirmez le nouveau prix.', data: { code: 'PRICE_CHANGED' } })
      return { productId: product.id, variantId: variant.id, productName: product.name, variantName: variant.name, unitPriceCents: variant.priceCents, quantity: item.quantity, notes: item.notes ?? null }
    })
    const [order] = await tx.insert(orders).values({ visitId, createdBy: actor.id, clientRequestId: key, requestHash }).returning({ id: orders.id })
    if (!order) throw fail(500, 'Création de la commande impossible.')
    await tx.insert(orderItems).values(lines.map(line => ({ ...line, orderId: order.id })))
    await tx.update(orders).set({ status: 'SUBMITTED', submittedAt: new Date() }).where(eq(orders.id, order.id))
    await tx.insert(orderStatusHistory).values({ orderId: order.id, status: 'SUBMITTED', changedBy: actor.id })
    await tx.insert(auditLogs).values({ actorId: actor.id, action: 'SUBMIT_ORDER', entityType: 'orders', entityId: order.id })
    return { order: await readOrder(tx, order.id), replayed: false }
  })
}

export async function changeOrderStatus<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>, actor: StaffSession, orderId: string, input: OrderTransition) {
  admin(actor)
  const parsed = transitionSchema.safeParse(input)
  if (!parsed.success) throw fail(400, 'Changement de statut invalide. Le motif d’annulation est obligatoire.')
  return db.transaction(async tx => {
    await transactionLimits(tx)
    // Every visit mutation uses visit -> order lock order, including closing.
    const [reference] = await tx.select({ visitId: orders.visitId }).from(orders).where(eq(orders.id, orderId))
    if (!reference) throw fail(404, 'Commande introuvable.')
    const [visit] = await tx.select().from(tableVisits).where(eq(tableVisits.id, reference.visitId)).for('update')
    if (visit?.closedAt) throw fail(409, 'Cette visite est fermée.')
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update')
    if (!order || order.version !== parsed.data.expectedVersion) throw fail(409, 'La commande a été modifiée. Actualisez la page.')
    if (!transitions[order.status].includes(parsed.data.status)) throw fail(409, 'Ce changement de statut est interdit.')
    await tx.update(orders).set({ status: parsed.data.status, version: order.version + 1 }).where(eq(orders.id, orderId))
    await tx.insert(orderStatusHistory).values({ orderId, status: parsed.data.status, changedBy: actor.id, reason: parsed.data.reason })
    await tx.insert(auditLogs).values({ actorId: actor.id, action: 'CHANGE_ORDER_STATUS', entityType: 'orders', entityId: orderId, metadata: { from: order.status, to: parsed.data.status, reason: parsed.data.reason ?? null } })
    return readOrder(tx, orderId)
  })
}

export async function closeVisit<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>, actor: StaffSession, visitId: string) {
  admin(actor)
  return db.transaction(async tx => {
    await transactionLimits(tx)
    const [visit] = await tx.select().from(tableVisits).where(eq(tableVisits.id, visitId)).for('update')
    if (!visit) throw fail(404, 'Visite introuvable.')
    if (visit.closedAt) throw fail(409, 'Cette visite est déjà fermée.')
    const pending = await tx.select({ id: orders.id }).from(orders).where(and(eq(orders.visitId, visitId), sql`${orders.status} not in ('SERVED','CANCELLED')`)).limit(1)
    if (pending.length) throw fail(409, 'Des commandes sont encore en cours.')
    const [closed] = await tx.update(tableVisits).set({ closedAt: new Date(), closedBy: actor.id }).where(eq(tableVisits.id, visitId)).returning()
    await tx.insert(auditLogs).values({ actorId: actor.id, action: 'CLOSE_VISIT', entityType: 'table_visits', entityId: visitId })
    return closed
  })
}

export async function catalog<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>) {
  return db.select({ categoryId: categories.id, categoryName: categories.name, productId: products.id, productName: products.name, variantId: productVariants.id, variantName: productVariants.name, priceCents: productVariants.priceCents })
    .from(productVariants).innerJoin(products, eq(products.id, productVariants.productId)).innerJoin(categories, eq(categories.id, products.categoryId))
    .where(and(eq(categories.active, true), eq(products.active, true), eq(productVariants.active, true))).orderBy(asc(categories.name), asc(products.name), asc(productVariants.name)).limit(1000)
}
