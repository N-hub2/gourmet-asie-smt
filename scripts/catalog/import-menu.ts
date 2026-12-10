import { inArray, sql } from 'drizzle-orm'
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core'
import { categorySchema, variantSchema } from '../../shared/validation/management'
import * as schema from '../../server/database/schema'
import type { MenuCategory } from './menu-boissons'

const nameRule = categorySchema.shape.name
const priceRule = variantSchema.shape.priceCents

export interface MenuCounts { categories: number; products: number; variants: number }

/** Returns every problem found; an empty list means the menu can be imported as is. */
export function menuProblems(menu: readonly MenuCategory[]): string[] {
  const problems: string[] = []
  const checkName = (value: string, where: string) => {
    if (!nameRule.safeParse(value).success || value !== value.trim()) problems.push(`Nom invalide : ${where}`)
  }
  const categories = new Set<string>()
  for (const category of menu) {
    checkName(category.name, category.name)
    if (categories.has(category.name)) problems.push(`Catégorie en double : ${category.name}`)
    categories.add(category.name)
    if (!category.products.length) problems.push(`Catégorie vide : ${category.name}`)
    const products = new Set<string>()
    for (const product of category.products) {
      const where = `${category.name} › ${product.name}`
      checkName(product.name, where)
      if (products.has(product.name)) problems.push(`Produit en double : ${where}`)
      products.add(product.name)
      if (!product.variants.length) problems.push(`Produit sans variante : ${where}`)
      const variants = new Set<string>()
      for (const variant of product.variants) {
        checkName(variant.name, `${where} › ${variant.name}`)
        if (variants.has(variant.name)) problems.push(`Variante en double : ${where} › ${variant.name}`)
        variants.add(variant.name)
        if (!priceRule.safeParse(variant.priceCents).success) problems.push(`Prix invalide : ${where} › ${variant.name}`)
      }
    }
  }
  return problems
}

export function menuCounts(menu: readonly MenuCategory[]): MenuCounts {
  const products = menu.flatMap(category => category.products)
  return { categories: menu.length, products: products.length, variants: products.flatMap(product => product.variants).length }
}

/**
 * Inserts the whole menu in one transaction, or nothing.
 * Refuses when a category with the same name already exists: nothing is merged,
 * renamed, deactivated, repriced or deleted.
 */
export async function importMenu<T extends PgQueryResultHKT>(db: PgDatabase<T, typeof schema>, menu: readonly MenuCategory[], options: { expectedDatabase: string; source: string }): Promise<MenuCounts> {
  const problems = menuProblems(menu)
  if (problems.length) throw new Error(`Carte invalide :\n${problems.join('\n')}`)
  return db.transaction(async tx => {
    await tx.execute(sql`set local lock_timeout = '3s'`)
    await tx.execute(sql`set local statement_timeout = '30s'`)
    const [current] = await tx.select({ name: sql<string>`current_database()` }).from(sql`(select 1) as one`)
    if (current?.name !== options.expectedDatabase) throw new Error('Base de données inattendue : import annulé.')
    // Blocks concurrent catalogue inserts for the duration of the import.
    await tx.execute(sql`lock table public.categories in share row exclusive mode`)
    const existing = await tx.select({ name: schema.categories.name }).from(schema.categories).where(inArray(schema.categories.name, menu.map(category => category.name)))
    if (existing.length) throw new Error(`Catégories déjà présentes, import annulé : ${existing.map(row => row.name).sort().join(', ')}`)
    for (const category of menu) {
      const [createdCategory] = await tx.insert(schema.categories).values({ name: category.name }).returning({ id: schema.categories.id })
      const createdProducts = await tx.insert(schema.products).values(category.products.map(product => ({ name: product.name, categoryId: createdCategory!.id }))).returning({ id: schema.products.id, name: schema.products.name })
      const ids = new Map(createdProducts.map(row => [row.name, row.id]))
      await tx.insert(schema.productVariants).values(category.products.flatMap(product => product.variants.map(variant => ({ productId: ids.get(product.name)!, name: variant.name, priceCents: variant.priceCents }))))
    }
    const counts = menuCounts(menu)
    await tx.insert(schema.auditLogs).values({ actorId: null, action: 'IMPORT_MENU', entityType: 'catalog', entityId: null, metadata: { source: options.source, ...counts } })
    return counts
  })
}
