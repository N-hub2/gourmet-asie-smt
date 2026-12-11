import { describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { eq } from 'drizzle-orm'
import * as schema from '../server/database/schema'
import { catalog } from '../server/services/orders'
import { MENU_SOURCE, menuBoissons, type MenuCategory } from '../scripts/catalog/menu-boissons'
import { importMenu, menuCounts, menuProblems } from '../scripts/catalog/import-menu'

function price(category: string, product: string, variant: string) {
  const found = menuBoissons.find(c => c.name === category)?.products.find(p => p.name === product)?.variants.find(v => v.name === variant)
  if (!found) throw new Error(`Introuvable : ${category} › ${product} › ${variant}`)
  return found.priceCents
}

describe('carte des boissons transcrite', () => {
  it('respecte les règles du catalogue', () => {
    expect(menuProblems(menuBoissons)).toEqual([])
    expect(menuCounts(menuBoissons)).toEqual({ categories: 8, products: 154, variants: 192 })
  })

  // Rows whose printed price column is offset from the names on the photo:
  // matched strictly by order, then locked here.
  it.each([
    ['Menu', 'Adulte M', 'Midi', 1690],
    ['Menu', 'Adulte S', 'Soir et week-end', 2290],
    ['Menu', 'E -1,40 M', 'Midi', 1290],
    ['Menu', 'E -1,40 S', 'Soir et week-end', 1590],
    ['Menu', 'E -1,20 M', 'Midi', 590],
    ['Menu', 'E -1,20 S', 'Soir et week-end', 690],
    ['Apéritifs', 'Cocktail maison sans alcool', '14 cl', 400],
    ['Apéritifs', 'Cocktail maison avec alcool', '14 cl', 450],
    ['Apéritifs', 'Kir pétillant mûre', '14 cl', 450],
    ['Apéritifs', 'Ricard', '2 cl', 450],
    ['Apéritifs', 'Porto rouge', '6 cl', 450],
    ['Apéritifs', 'Martini blanc', '6 cl', 490],
    ['Apéritifs', 'Suze', '6 cl', 450],
    ['Apéritifs', 'Américano', '6 cl', 450],
    ['Apéritifs', 'Martini Gin', '8 cl', 650],
    ['Apéritifs', 'Whisky J&B', '4 cl', 550],
    ['Apéritifs', 'Whisky Jack Daniel’s', '4 cl', 700],
    ['Apéritifs', 'Rhum', '4 cl', 500],
    ['Apéritifs', 'Vodka', '18 cl avec jus d’ananas', 720],
    ['Apéritifs', 'Coupe de champagne', '10 cl', 800],
    ['Apéritifs', 'Kir royal', '10 cl', 890],
    ['Bières', 'Bière pression Pelforth', '25 cl', 490],
    ['Bières', 'Bière pression Pelforth', '50 cl', 890],
    ['Bières', 'Picon bière', '25 cl', 520],
    ['Bières', 'Bière japonaise Asahi', '33 cl', 550],
    ['Bières', 'Bière sans alcool', '33 cl', 490],
    ['Digestifs', 'Saké Mei Kwei Lu', '2 cl', 400],
    ['Digestifs', 'Cognac', '3 cl', 650],
    ['Digestifs', 'Irish coffee', '14 cl', 900],
    ['Boissons chaudes', 'Décaféiné', 'Format unique', 220],
    ['Boissons chaudes', 'Cappuccino', 'Format unique', 480],
    ['Boissons chaudes', 'Thé vert en feuilles', 'Format unique', 390],
    ['Boissons', 'Eau plate Saint-Amand', '1 L', 590],
    ['Boissons', 'Eau gazeuse Saint-Amand', '50 cl', 390],
    ['Boissons', 'Limonade', '25 cl', 350],
    ['Boissons', 'Perrier', '33 cl', 420],
    ['Boissons', 'Orangina', '25 cl', 420],
    ['Boissons', 'Capri-Sun', '25 cl', 300],
    ['Boissons', 'Diabolo menthe', '33 cl', 400],
    ['Boissons', 'Pepsi', 'Canette 33 cl', 420],
    ['Boissons', 'Sirop à l’eau violette', '33 cl', 320],
    ['Apéritifs', 'Mojito', 'Format unique', 790],
    ['Apéritifs', 'Mojito virgin', 'Format unique', 690],
    ['Vins', 'Saint-Émilion rouge', '37,5 cl', 1990],
    ['Vins', 'Côtes-du-Rhône rosé', '75 cl', 1690],
    ['Vins', 'Sancerre rosé', '75 cl', 3090],
    ['Vins', 'Bourgogne aligoté', '75 cl', 2690],
    ['Vins', 'Vin rosé en pichet', 'Verre', 390],
    ['Vins', 'Champagne brut', 'Bouteille', 5200],
    ['Vins', 'Saké', 'Bouteille 1 L', 4800],
  ])('%s › %s › %s = %i centimes', (category, product, variant, cents) => {
    expect(price(category, product, variant)).toBe(cents)
  })

  it('n’invente pas de demi-bouteille absente de la carte', () => {
    for (const [category, product] of [['Vins', 'Côtes-du-Rhône rosé'], ['Vins', 'Cabernet d’Anjou rosé'], ['Vins', 'Bourgogne aligoté']] as const)
      expect(() => price(category, product, '37,5 cl')).toThrow()
  })

  it('signale les doublons et les prix invalides', () => {
    const broken: MenuCategory[] = [{ name: 'Test', products: [
      { name: 'A', variants: [{ name: '25 cl', priceCents: 100 }, { name: '25 cl', priceCents: 1.5 }] },
      { name: 'A', variants: [] },
    ] }]
    expect(menuProblems(broken)).toEqual(expect.arrayContaining([
      'Variante en double : Test › A › 25 cl', 'Prix invalide : Test › A › 25 cl', 'Produit en double : Test › A', 'Produit sans variante : Test › A',
    ]))
  })
})

describe('import de la carte (PGlite en mémoire)', () => {
  it('importe tout en une transaction, puis refuse un second import sans rien modifier', async () => {
    const db = drizzle(new PGlite(), { schema })
    await migrate(db, { migrationsFolder: './drizzle' })
    const [{ name: database }] = (await db.execute<{ name: string }>('select current_database() as name')).rows as Array<{ name: string }>
    await expect(importMenu(db, menuBoissons, { expectedDatabase: 'autre_base', source: MENU_SOURCE })).rejects.toThrow('Base de données inattendue')
    expect(await db.select().from(schema.categories)).toHaveLength(0)

    expect(await importMenu(db, menuBoissons, { expectedDatabase: database!, source: MENU_SOURCE })).toEqual({ categories: 8, products: 154, variants: 192 })
    const rows = await catalog(db)
    expect(rows).toHaveLength(192)
    expect(rows.find(row => row.productName === 'Kir royal')).toMatchObject({ categoryName: 'Apéritifs', variantName: '10 cl', priceCents: 890 })
    expect(await db.select().from(schema.auditLogs).where(eq(schema.auditLogs.action, 'IMPORT_MENU'))).toHaveLength(1)

    await expect(importMenu(db, menuBoissons, { expectedDatabase: database!, source: MENU_SOURCE })).rejects.toThrow('Catégories déjà présentes')
    expect(await catalog(db)).toHaveLength(192)
    expect(await db.select().from(schema.auditLogs)).toHaveLength(1)
  })
})
