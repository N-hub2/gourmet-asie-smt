import { describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { migrate } from 'drizzle-orm/pglite/migrator'
import { eq } from 'drizzle-orm'
import * as schema from '../server/database/schema'
import { catalog } from '../server/services/orders'
import { menuBoissons, type MenuCategory } from '../scripts/catalog/menu-boissons'
import { importMenu } from '../scripts/catalog/import-menu'
import { reorganizeMenu } from '../scripts/catalog/reorganize-menu'
import { includedDrinks, registerLayout, registerTabs } from '../shared/restaurant/register-layout'

const drink = (categoryName: string, productName: string, variantName = 'x', priceCents = 1) => ({ categoryId: categoryName, categoryName, productId: productName, productName, variantId: `${categoryName}/${productName}/${variantName}`, variantName, priceCents })

describe('touches de la caisse', () => {
  const rows = menuBoissons.flatMap(c => c.products.flatMap(p => p.variants.map(v => drink(c.name, p.name, v.name, v.priceCents))))
  const tabs = registerTabs(rows)

  it('suit l’ordre des catégories de la caisse', () => {
    expect(registerTabs([...rows].reverse()).map(tab => tab.label)).toEqual(['Menu', 'Boissons', 'Vins', 'Apéritifs', 'Digestifs', 'Boissons chaudes', 'Bières', 'Boisson enfant'])
  })
  it('montre chaque boisson exactement une fois', () => {
    const shown = tabs.flatMap(tab => tab.tiles.flatMap(tile => tile.drinks.map(d => d.variantId)))
    expect(shown).toHaveLength(rows.length)
    expect(new Set(shown).size).toBe(rows.length)
  })
  it('a une boisson sous chaque touche, dans l’ordre de la caisse', () => {
    for (const category of registerLayout) expect(tabs.find(tab => tab.label === category.label)!.tiles.slice(0, category.keys.length).map(tile => tile.label)).toEqual(category.keys.map(key => key.label))
  })
  it('ne laisse hors des touches que Pepsi et les digestifs', () => {
    const known = new Set(registerLayout.flatMap(c => c.keys.map(k => `${c.label}/${k.label}`)))
    expect(tabs.flatMap(tab => tab.tiles.map(tile => `${tab.label}/${tile.label}`)).filter(id => !known.has(id))).toEqual(['Boissons/Pepsi', 'Digestifs/Saké Mei Kwei Lu', 'Digestifs/Baileys', 'Digestifs/Get 27', 'Digestifs/Get 31', 'Digestifs/Cognac', 'Digestifs/Irish coffee'])
  })
  it.each([
    ['C', ['Coca-Cola', 'Coca-Cola Light', 'Coca-Cola Zero', 'Coca-Cola Cherry']],
    ['EVV', ['Evian', 'Eau plate Saint-Amand']],
    ['CR', ['Côtes-du-Rhône rouge', 'Côtes-du-Rhône rosé']],
    ['VP', ['Vin rouge en pichet', 'Vin rosé en pichet', 'Vin blanc en pichet']],
    ['MO50', ['Monaco', 'Panaché', 'Picon bière']],
    ['CREME', ['Café crème', 'Chocolat chaud']],
  ])('touche %s', (code, names) => {
    expect(tabs.flatMap(tab => tab.tiles).find(tile => tile.code === code)!.drinks.map(d => d.productName)).toEqual(names)
  })
  it('propose à chaque enfant ses boissons incluses, et rien à un adulte', () => {
    const formula = (name: string) => rows.find(row => row.productName === name)!
    expect(includedDrinks(rows, formula('Adulte S'))).toEqual([])
    expect(includedDrinks(rows, formula('E -1,20 M')).map(d => d.productName.split(' ')[0])).toEqual(['Capri-Sun', ...Array(8).fill('Sirop')])
    expect(includedDrinks(rows, formula('E -1,40 S'))).toHaveLength(19)
    expect(includedDrinks(rows, rows.find(row => row.categoryName.startsWith('Menu enfant'))!)).toEqual([])
  })
  it('garde un seul prix par touche', () => {
    for (const tile of tabs.flatMap(tab => tab.tiles)) expect(new Set(tile.drinks.map(d => d.priceCents)).size, tile.label).toBe(1)
  })
  it('affiche aussi les catégories et boissons inconnues', () => {
    expect(registerTabs([drink('Nouveautés', 'Kombucha', '25 cl'), drink('Nouveautés', 'Kombucha', '50 cl'), drink('Bières', 'Chouffe')]).map(tab => [tab.label, tab.tiles.map(tile => [tile.label, tile.drinks.length])])).toEqual([['Bières', [['Chouffe', 1]]], ['Nouveautés', [['Kombucha', 2]]]])
  })
})

describe('réorganisation du catalogue existant (PGlite en mémoire)', () => {
  const one = (name: string, variant = '75 cl', priceCents = 1000) => ({ name, variants: [{ name: variant, priceCents }] })
  const old: MenuCategory[] = [
    { name: 'Eaux et softs', products: [one('Perrier', '33 cl', 999)] },
    { name: 'Vins rouges', products: [one('Chinon')] },
    { name: 'Vins rosés', products: [one('Chinon')] },
    { name: 'Apéritifs', products: [one('Ricard', '2 cl', 450)] },
    { name: 'Menu', products: [one('Menu adulte', 'Midi', 1690)] },
    { name: 'Cocktails avec alcool', products: [one('Mojito', 'Format unique', 790)] },
  ]
  it('déplace sans supprimer ni changer de prix, et peut être relancée', async () => {
    const db = drizzle(new PGlite(), { schema })
    await migrate(db, { migrationsFolder: './drizzle' })
    const { name } = (await db.execute<{ name: string }>('select current_database() as name')).rows[0]!
    const options = { expectedDatabase: name, source: 'test' }
    await importMenu(db, old, options)
    const before = await db.select().from(schema.productVariants)
    await expect(reorganizeMenu(db, menuBoissons, { ...options, expectedDatabase: 'autre_base' })).rejects.toThrow('inattendue')

    const preview = await reorganizeMenu(db, menuBoissons, { ...options, dryRun: true })
    expect((await catalog(db)).map(row => row.categoryName).sort()).toEqual(old.map(c => c.name).sort())
    expect(await reorganizeMenu(db, menuBoissons, options)).toEqual(preview)
    expect(preview.priceDifferences).toEqual(expect.arrayContaining([expect.stringContaining('Perrier')]))

    const rows = await catalog(db)
    expect([...new Set(rows.map(row => row.categoryName))].sort()).toEqual(menuBoissons.map(c => c.name).sort())
    const prices = await db.select().from(schema.productVariants)
    for (const variant of before) expect(prices.find(row => row.id === variant.id)).toMatchObject({ priceCents: variant.priceCents })
    expect(rows.filter(row => row.categoryName === 'Menu').map(row => row.productName).sort()).toEqual(['Adulte M', 'Adulte S', 'E -1,20 M', 'E -1,20 S', 'E -1,40 M', 'E -1,40 S'])
    expect(rows.filter(row => row.productName.startsWith('Chinon') && row.variantName === '75 cl').map(row => row.productName).sort()).toEqual(['Chinon rosé', 'Chinon rouge'])
    expect((await db.select().from(schema.categories).where(eq(schema.categories.active, false))).map(row => row.name).sort()).toEqual(['Cocktails avec alcool', 'Vins rosés'])

    expect((await reorganizeMenu(db, menuBoissons, options)).changes).toEqual([])
    expect(await db.select().from(schema.auditLogs).where(eq(schema.auditLogs.action, 'REORGANIZE_MENU'))).toHaveLength(1)
  })
})
