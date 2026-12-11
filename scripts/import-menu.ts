// Usage:
//   tsx scripts/import-menu.ts                                  -> preview only, no database access
//   tsx scripts/import-menu.ts --apply --database=<db name>     -> one transaction, needs DATABASE_URL
// Run --apply only with the owner's explicit approval for the target database.
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../server/database/schema'
import { MENU_SOURCE, menuBoissons } from './catalog/menu-boissons'
import { importMenu, menuCounts, menuProblems } from './catalog/import-menu'

const apply = process.argv.includes('--apply')
const database = process.argv.find(arg => arg.startsWith('--database='))?.slice('--database='.length)
const problems = menuProblems(menuBoissons)
if (problems.length) { console.error(problems.join('\n')); process.exit(1) }

const euro = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' })
for (const category of menuBoissons) {
  console.log(`\n${category.name}`)
  for (const product of category.products) console.log(`  ${product.name} — ${product.variants.map(v => `${v.name} : ${euro.format(v.priceCents / 100)}`).join(' · ')}`)
}
const counts = menuCounts(menuBoissons)
console.log(`\nTotal : ${counts.categories} catégories, ${counts.products} produits, ${counts.variants} variantes.`)

if (!apply) {
  console.log('Aperçu uniquement : aucune connexion à la base de données.')
} else {
  if (!database) throw new Error('--database=<nom> requis avec --apply')
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL requise')
  const client = postgres(process.env.DATABASE_URL, { max: 1 })
  try {
    const result = await importMenu(drizzle(client, { schema }), menuBoissons, { expectedDatabase: database, source: MENU_SOURCE })
    console.log(`Import terminé : ${result.categories} catégories, ${result.products} produits, ${result.variants} variantes.`)
  } finally { await client.end() }
}
