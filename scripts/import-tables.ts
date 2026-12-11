// Usage:
//   tsx scripts/import-tables.ts                                -> preview only, no database access
//   tsx scripts/import-tables.ts --apply --database=<db name>   -> one transaction, needs DATABASE_URL
// Run --apply only with the owner's explicit approval for the target database.
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../server/database/schema'
import { floorPlan } from '../shared/restaurant/floor-plan'
import { importTables } from './catalog/import-tables'

const database = process.argv.find(arg => arg.startsWith('--database='))?.slice('--database='.length)
for (const row of floorPlan) console.log(`${row.name.padEnd(4)} zone ${row.zone}${row.sector ? ` (${row.sector})` : ''} — ${row.capacity} places — ${row.seating}`)
console.log(`Total : ${floorPlan.length} tables, ${floorPlan.reduce((sum, row) => sum + row.capacity, 0)} places.`)

if (!process.argv.includes('--apply')) {
  console.log('Aperçu uniquement : aucune connexion à la base de données.')
} else {
  if (!database) throw new Error('--database=<nom> requis avec --apply')
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL requise')
  const client = postgres(process.env.DATABASE_URL, { max: 1 })
  try {
    console.log(`Import terminé : ${await importTables(drizzle(client, { schema }), floorPlan, { expectedDatabase: database, source: 'Plan annoté du 2026-12-11' })} tables.`)
  } finally { await client.end() }
}
