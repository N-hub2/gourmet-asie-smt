import { eq, sql } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import * as schema from '../../server/database/schema'
import { menuProblems } from './import-menu'
import type { MenuCategory } from './menu-boissons'

// Previous category -> cash-register category. The first one found for a target is renamed
// into it; products of the others move there and the emptied category is deactivated.
const CATEGORY_MOVES: Array<[from: string, to: string]> = [
  ['Eaux et softs', 'Boissons'],
  ['Vins rouges', 'Vins'], ['Vins rosés', 'Vins'], ['Vins blancs', 'Vins'], ['Vins en pichet', 'Vins'], ['Champagne et saké', 'Vins'],
  ['Cocktails avec alcool', 'Apéritifs'], ['Cocktails sans alcool', 'Apéritifs'],
  ['Cafés et thés', 'Boissons chaudes'],
]
// Red and rosé wines share names, and now a category too: the colour joins the name.
const red = ['Côtes-du-Rhône', 'Touraine Gamay', 'Bordeaux', 'Chinon', 'Saint-Émilion']
const rose = ['Côtes-du-Rhône', 'Cabernet d’Anjou', 'Chinon', 'Tavel', 'Sancerre']
const PRODUCT_RENAMES: Record<string, Record<string, string>> = {
  'Vins rouges': Object.fromEntries(red.map(name => [name, `${name} rouge`])),
  'Vins rosés': { ...Object.fromEntries(rose.map(name => [name, `${name} rosé`])), 'Côtes-de-Provence haut de gamme': 'Côtes-de-Provence rosé haut de gamme' },
}

// No longer sold, or replaced: hidden from the staff, kept for past orders.
const RETIRED: Record<string, string[]> = {
  Menu: ['Menu adulte', 'Menu enfant de 1 m 21 à 1 m 40', 'Menu enfant moins de 1 m 20'],
  Vins: ['Mousseux'],
}

export interface ReorganizeReport { changes: string[]; priceDifferences: string[] }
class DryRun extends Error {}

/**
 * Brings an existing catalogue to the register's categories, in one transaction.
 * Never deletes anything and never touches a price: differences are only reported.
 * Running it again changes nothing.
 */
export async function reorganizeMenu<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>, menu: readonly MenuCategory[], options: { expectedDatabase: string; source: string; dryRun?: boolean }): Promise<ReorganizeReport> {
  const problems = menuProblems(menu)
  if (problems.length) throw new Error(`Carte invalide :\n${problems.join('\n')}`)
  const { categories, products, productVariants } = schema
  const report: ReorganizeReport = { changes: [], priceDifferences: [] }
  try {
    await db.transaction(async tx => {
      await tx.execute(sql`set local lock_timeout = '3s'`)
      await tx.execute(sql`set local statement_timeout = '30s'`)
      const [current] = await tx.select({ name: sql<string>`current_database()` }).from(sql`(select 1) as one`)
      if (current?.name !== options.expectedDatabase) throw new Error('Base de données inattendue : opération annulée.')
      await tx.execute(sql`lock table public.categories, public.products, public.product_variants in share row exclusive mode`)
      const category = async (name: string) => (await tx.select().from(categories).where(eq(categories.name, name)))[0]
      const productsOf = (id: string) => tx.select().from(products).where(eq(products.categoryId, id))

      for (const [from, to] of CATEGORY_MOVES) {
        const source = await category(from)
        if (!source) continue
        const rows = await productsOf(source.id)
        for (const row of rows) {
          const name = PRODUCT_RENAMES[from]?.[row.name]
          if (!name) continue
          await tx.update(products).set({ name }).where(eq(products.id, row.id))
          report.changes.push(`Produit renommé : ${from} › ${row.name} → ${name}`)
        }
        const target = await category(to)
        if (!target) {
          await tx.update(categories).set({ name: to }).where(eq(categories.id, source.id))
          report.changes.push(`Catégorie renommée : ${from} → ${to}`)
          continue
        }
        if (rows.length) {
          await tx.update(products).set({ categoryId: target.id }).where(eq(products.categoryId, source.id))
          report.changes.push(`${rows.length} produits déplacés : ${from} → ${to}`)
        }
        if (source.active) {
          await tx.update(categories).set({ active: false }).where(eq(categories.id, source.id))
          report.changes.push(`Catégorie vide désactivée : ${from}`)
        }
      }

      for (const item of menu) {
        let target = await category(item.name)
        if (!target) {
          target = (await tx.insert(categories).values({ name: item.name }).returning())[0]!
          report.changes.push(`Catégorie ajoutée : ${item.name}`)
        }
        const existing = await productsOf(target.id)
        for (const row of existing) if (row.active && RETIRED[item.name]?.includes(row.name)) {
          await tx.update(products).set({ active: false }).where(eq(products.id, row.id))
          report.changes.push(`Produit désactivé : ${item.name} › ${row.name}`)
        }
        for (const drink of item.products) {
          let product = existing.find(row => row.name === drink.name)
          if (!product) {
            product = (await tx.insert(products).values({ name: drink.name, categoryId: target.id }).returning())[0]!
            report.changes.push(`Produit ajouté : ${item.name} › ${drink.name}`)
          }
          const variants = await tx.select().from(productVariants).where(eq(productVariants.productId, product.id))
          for (const variant of drink.variants) {
            const where = `${item.name} › ${drink.name} › ${variant.name}`
            const row = variants.find(value => value.name === variant.name)
            if (!row) {
              await tx.insert(productVariants).values({ productId: product.id, ...variant })
              report.changes.push(`Variante ajoutée : ${where} = ${variant.priceCents} centimes`)
            } else if (row.priceCents !== variant.priceCents) report.priceDifferences.push(`${where} : base ${row.priceCents}, carte ${variant.priceCents} (prix de la base conservé)`)
          }
        }
      }
      if (options.dryRun) throw new DryRun()
      if (report.changes.length) await tx.insert(schema.auditLogs).values({ actorId: null, action: 'REORGANIZE_MENU', entityType: 'catalog', entityId: null, metadata: { source: options.source, changes: report.changes.length } })
    })
  } catch (error) { if (!(error instanceof DryRun)) throw error }
  return report
}
