import { inArray, sql } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { tableSchema } from '../../shared/validation/management'
import type { FloorTable } from '../../shared/restaurant/floor-plan'
import * as schema from '../../server/database/schema'

/** Inserts every table in one transaction, or nothing. Never changes an existing table. */
export async function importTables<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>, tables: readonly FloorTable[], options: { expectedDatabase: string; source: string }): Promise<number> {
  const rows = tables.map(({ name, capacity }) => tableSchema.parse({ name, capacity }))
  return db.transaction(async tx => {
    await tx.execute(sql`set local lock_timeout = '3s'`)
    await tx.execute(sql`set local statement_timeout = '30s'`)
    const [current] = await tx.select({ name: sql<string>`current_database()` }).from(sql`(select 1) as one`)
    if (current?.name !== options.expectedDatabase) throw new Error('Base de données inattendue : import annulé.')
    await tx.execute(sql`lock table public.restaurant_tables in share row exclusive mode`)
    const existing = await tx.select({ name: schema.restaurantTables.name }).from(schema.restaurantTables).where(inArray(schema.restaurantTables.name, rows.map(row => row.name)))
    if (existing.length) throw new Error(`Tables déjà présentes, import annulé : ${existing.map(row => row.name).sort().join(', ')}`)
    await tx.insert(schema.restaurantTables).values(rows)
    await tx.insert(schema.auditLogs).values({ actorId: null, action: 'IMPORT_TABLES', entityType: 'tables', entityId: null, metadata: { source: options.source, tables: rows.length } })
    return rows.length
  })
}
