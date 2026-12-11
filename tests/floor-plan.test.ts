import { describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { randomUUID } from 'node:crypto'
import * as schema from '../server/database/schema'
import { catalog, submitOrder, openVisit } from '../server/services/orders'
import { floorPlan, floorTable, groupByZone } from '../shared/restaurant/floor-plan'
import { menuBoissons } from '../scripts/catalog/menu-boissons'
import { importMenu } from '../scripts/catalog/import-menu'
import { importTables } from '../scripts/catalog/import-tables'

const seats = (zone: string) => floorPlan.filter(row => row.zone === zone).map(row => row.capacity)
describe('plan de salle', () => {
  it('reprend exactement le plan annoté', () => {
    expect(floorPlan).toHaveLength(47)
    expect(new Set(floorPlan.map(row => row.name)).size).toBe(47)
    expect(seats('A')).toEqual(Array(16).fill(4))
    expect(seats('B')).toEqual([6, 6, 6, 6, 4, 2])
    expect(seats('C')).toEqual([6, 8, 10, 2, 2, 4, 2, 2, 2, 6, 6, 14, 2, 2])
    expect(seats('D')).toEqual([7, 7, 9, 4, 4, 24, 4, 4, 4, 2, 2])
    expect(['A4', 'A5', 'A16', 'B1'].map(name => floorTable(name)!.sector)).toEqual(['ZA1', 'ZA2', 'ZA4', null])
    expect(['A1', 'B1', 'B5', 'B6', 'C12', 'D1', 'D3'].map(name => floorTable(name)!.seating)).toEqual(['banquette', 'banquette et chaises', 'banquette', 'chaises', 'chaises', 'banquette', 'chaises'])
  })
  it('classe A2 avant A10 et garde les tables inconnues à la fin', () => {
    const groups = groupByZone(['Table 10', 'D1', 'A10', 'Table 2', 'A2'].map(tableName => ({ tableName })))
    expect(groups.map(group => [group.title, group.tables.map(row => row.tableName)])).toEqual([['Zone A', ['A2', 'A10']], ['Zone D', ['D1']], ['Autres tables', ['Table 2', 'Table 10']]])
  })
})
describe('import et commande (PGlite en mémoire)', () => {
  it('importe les tables une seule fois et enregistre la boisson enfant sans l’ajouter au total', async () => {
    const db = drizzle(new PGlite(), { schema })
    await migrate(db, { migrationsFolder: './drizzle' })
    const { name: database } = (await db.execute<{ name: string }>('select current_database() as name')).rows[0]!
    const options = { expectedDatabase: database, source: 'test' }
    await expect(importTables(db, floorPlan, { ...options, expectedDatabase: 'autre_base' })).rejects.toThrow('inattendue')
    expect(await importTables(db, floorPlan, options)).toBe(47)
    await expect(importTables(db, floorPlan, options)).rejects.toThrow('déjà présentes')
    expect(await db.select().from(schema.restaurantTables)).toHaveLength(47)

    await importMenu(db, menuBoissons, options)
    const [user] = await db.insert(schema.users).values({ email: 'waiter@example.test', passwordHash: 'unused', role: 'WAITER' }).returning()
    const actor = { id: user!.id, email: user!.email, role: 'WAITER' as const }
    const table = (await db.select().from(schema.restaurantTables)).find(row => row.name === 'B1')!
    const visit = await openVisit(db, actor, table.id)
    const drinks = await catalog(db)
    const line = (name: string, quantity: number) => { const drink = drinks.find(row => row.productName === name)!; return { variantId: drink.variantId, quantity, expectedPriceCents: drink.priceCents } }
    const { order } = await submitOrder(db, actor, visit.id, randomUUID(), { items: [line('Capri-Sun (menu enfant)', 2), line('Capri-Sun', 1)] })
    expect(order.totalCents).toBe(300)
    expect(order.items.map(item => [item.productName, item.quantity, item.unitPriceCents]).sort()).toEqual([['Capri-Sun (menu enfant)', 2, 0], ['Capri-Sun', 1, 300]])
  })
})
