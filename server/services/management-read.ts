import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { createError } from 'h3'
import type { StaffSession } from '../../shared/types/auth'
import type { AdminOrdersPage, TableOverview } from '../../shared/types/management-read'
import { encodeOrderCursor, type AdminOrdersQuery } from '../../shared/validation/management-read'
import * as schema from '../database/schema'

const { restaurantTables, tableVisits, orders, orderItems } = schema
const effectiveStatuses = ['SUBMITTED', 'PREPARING', 'READY', 'SERVED'] as const
const iso = (value: ReturnType<typeof sql>) => sql<string>`to_char(${value} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`
function integer(value: string): number {
  const result = Number(value)
  if (!Number.isSafeInteger(result) || result < 0) throw createError({ statusCode: 500, message: 'Le résultat ne peut pas être calculé.' })
  return result
}
async function readClock<T extends PgQueryResultHKT>(tx: PgDatabase<T, typeof schema>) {
  await tx.execute(sql`set local lock_timeout = '3s'`)
  await tx.execute(sql`set local statement_timeout = '10s'`)
  const [row] = await tx.select({ now: iso(sql`clock.instant`) }).from(sql`(select transaction_timestamp() as instant) as clock`)
  if (!row) throw createError({ statusCode: 500, message: 'Heure du serveur indisponible.' })
  return row.now
}

export async function tableOverview<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>): Promise<TableOverview> {
  return db.transaction(async tx => {
    const serverNow = await readClock(tx)
    // Aggregate once per visit. Counting DISTINCT orders avoids counting one order per item.
    const totals = tx.$with('effective_totals').as(tx.select({
      visitId: orders.visitId,
      count: sql<string>`count(distinct ${orders.id})::text`.as('order_count'),
      total: sql<string>`coalesce(sum(${orderItems.unitPriceCents}::numeric * ${orderItems.quantity}), 0)::text`.as('total_cents'),
    }).from(orders).leftJoin(orderItems, eq(orderItems.orderId, orders.id))
      .where(inArray(orders.status, [...effectiveStatuses])).groupBy(orders.visitId))
    const rows = await tx.with(totals).select({
      tableId: restaurantTables.id, tableName: restaurantTables.name, active: restaurantTables.active,
      visitId: tableVisits.id, openedAt: iso(sql`${tableVisits.openedAt}`),
      count: sql<string>`coalesce(${totals.count}, '0')`, total: sql<string>`coalesce(${totals.total}, '0')`,
      needsReview: sql<boolean>`${tableVisits.id} is not null and ${tableVisits.openedAt} <= ${serverNow}::timestamptz - interval '120 seconds' and coalesce(${totals.count}, '0')::numeric = 0`,
    }).from(restaurantTables)
      .leftJoin(tableVisits, and(eq(tableVisits.tableId, restaurantTables.id), isNull(tableVisits.closedAt)))
      .leftJoin(totals, eq(totals.visitId, tableVisits.id)).orderBy(asc(restaurantTables.name), asc(restaurantTables.id))
    return { serverNow, alertAfterSeconds: 120, tables: rows.map(row => ({
      tableId: row.tableId, tableName: row.tableName, active: row.active,
      visitId: row.visitId, openedAt: row.openedAt ?? null,
      effectiveOrderCount: integer(row.count), totalCents: integer(row.total),
      displayStatus: !row.visitId ? 'Libre' : row.needsReview ? 'À vérifier' : 'Occupée', needsReview: row.needsReview,
    })) }
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

export async function adminOrders<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>, actor: StaffSession, query: AdminOrdersQuery): Promise<AdminOrdersPage> {
  if (actor.role !== 'ADMIN') throw createError({ statusCode: 403, message: 'Accès réservé à l’administration.' })
  return db.transaction(async tx => {
    const serverNow = await readClock(tx)
    const page = tx.$with('order_page').as(tx.select({
      id: orders.id, visitId: orders.visitId, tableId: tableVisits.tableId, tableName: restaurantTables.name,
      status: orders.status, version: orders.version,
      createdAt: iso(sql`${orders.createdAt}`).as('created_at_iso'),
      submittedAt: iso(sql`${orders.submittedAt}`).as('submitted_at_iso'),
    }).from(orders).innerJoin(tableVisits, eq(tableVisits.id, orders.visitId)).innerJoin(restaurantTables, eq(restaurantTables.id, tableVisits.tableId))
      .where(and(query.status ? eq(orders.status, query.status) : undefined,
        query.cursor ? sql`(${orders.createdAt}, ${orders.id}) < (${query.cursor.createdAt}::timestamptz, ${query.cursor.id}::uuid)` : undefined))
      .orderBy(desc(orders.createdAt), desc(orders.id)).limit(query.limit + 1))
    // Page first, then aggregate only its items. No per-order queries or unbounded application reads.
    const rows = await tx.with(page).select({
      id: page.id, visitId: page.visitId, tableId: page.tableId, tableName: page.tableName,
      status: page.status, version: page.version, createdAt: page.createdAt, submittedAt: page.submittedAt,
      lines: sql<string>`count(${orderItems.id})::text`,
      items: sql<string>`coalesce(sum(${orderItems.quantity}::numeric), 0)::text`,
      total: sql<string>`coalesce(sum(${orderItems.unitPriceCents}::numeric * ${orderItems.quantity}), 0)::text`,
    }).from(page).leftJoin(orderItems, eq(orderItems.orderId, page.id))
      .groupBy(page.id, page.visitId, page.tableId, page.tableName, page.status, page.version, page.createdAt, page.submittedAt)
      .orderBy(desc(page.createdAt), desc(page.id))
    const hasMore = rows.length > query.limit
    const selected = rows.slice(0, query.limit)
    const last = selected.at(-1)
    return { serverNow, orders: selected.map(row => ({
      id: row.id, tableId: row.tableId, tableName: row.tableName, visitId: row.visitId,
      status: row.status, version: row.version, createdAt: row.createdAt, submittedAt: row.submittedAt ?? null,
      lineCount: integer(row.lines), itemCount: integer(row.items), totalCents: integer(row.total),
    })), page: { limit: query.limit, hasMore, nextCursor: hasMore && last ? encodeOrderCursor({ createdAt: last.createdAt, id: last.id }) : null } }
  }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}
