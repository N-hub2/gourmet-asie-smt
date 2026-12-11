// Usage (needs DATABASE_URL):
//   tsx scripts/reorganize-menu.ts --database=<db name>            -> dry run, everything is rolled back
//   tsx scripts/reorganize-menu.ts --database=<db name> --apply    -> one transaction
// Run --apply only with the owner's explicit approval for the target database.
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import * as schema from '../server/database/schema'
import { MENU_SOURCE, menuBoissons } from './catalog/menu-boissons'
import { reorganizeMenu } from './catalog/reorganize-menu'

const dryRun = !process.argv.includes('--apply')
const database = process.argv.find(arg => arg.startsWith('--database='))?.slice('--database='.length)
if (!database) throw new Error('--database=<nom> requis')
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL requise')
const client = postgres(process.env.DATABASE_URL, { max: 1 })
try {
  const report = await reorganizeMenu(drizzle(client, { schema }), menuBoissons, { expectedDatabase: database, source: MENU_SOURCE, dryRun })
  console.log([...report.changes, ...report.priceDifferences.map(line => `PRIX DIFFÉRENT : ${line}`)].join('\n'))
  console.log(`\n${report.changes.length} changements${dryRun ? ' prévus : aperçu annulé, rien n’est enregistré.' : ' enregistrés.'}`)
} finally { await client.end() }
