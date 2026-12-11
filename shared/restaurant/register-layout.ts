// Drink keys of the restaurant's cash register (screens photographed on 2026-08-23):
// same categories, order, labels and short codes, so the staff find their habits back.
// Prices never come from here. Drinks are matched by catalogue names; anything that is
// not listed still gets its own tile, after the listed ones.

export interface RegisterKey { label: string; code: string; drinks: string[]; variants?: string[] }
interface RegisterCategory { name: string; label: string; keys: RegisterKey[] }
export interface RegisterDrink { categoryId: string; categoryName: string; productId: string; productName: string; variantId: string; variantName: string; priceCents: number }
export interface RegisterTile<T extends RegisterDrink> { id: string; label: string; code: string; drinks: T[] }
export interface RegisterTab<T extends RegisterDrink> { id: string; label: string; tiles: RegisterTile<T>[] }

// `drinks` and `variants` are exact names, or prefixes when they end with « * ».
// Every variant belongs to the key when `variants` is omitted.
const key = (code: string, label: string, drinks: string | string[] = label, variants?: string | string[]): RegisterKey => ({
  code, label, drinks: [drinks].flat(), variants: variants === undefined ? undefined : [variants].flat(),
})

const CHILD_DRINKS = 'Menu enfant (boisson incluse)'

export const registerLayout: RegisterCategory[] = [
  // Three keys per row: weekday lunch first, then evenings, week-ends and public holidays.
  { name: 'Menu', label: 'Menu', keys: [
    key('', 'Adulte M'), key('', 'E -1,40 M'), key('', 'E -1,20 M'),
    key('', 'Adulte S'), key('', 'E -1,40 S'), key('', 'E -1,20 S'),
  ] },
  { name: 'Boissons', label: 'Boissons', keys: [
    key('C', 'Coca, Light ou Zero', ['Coca-Cola', 'Coca-Cola Light', 'Coca-Cola Zero', 'Coca-Cola Cherry']),
    key('EV', 'Saint-Amand plate 1 L', 'Eau plate Saint-Amand', '1 L'),
    key('IT', 'Ice Tea', 'Ice Tea*'),
    key('JF', 'Jus de fruit', 'Jus d*'),
    key('LI', 'Limonade'),
    key('OR', 'Orangina ou Oasis', ['Orangina', 'Oasis*']),
    key('PE', 'Perrier'),
    key('SP', 'Saint-Amand gazeuse 1 L', 'Eau gazeuse Saint-Amand', '1 L'),
    key('DIA', 'Diabolo', 'Diabolo*'),
    key('EVV', 'Evian ou Saint-Amand 50 cl', ['Evian', 'Eau plate Saint-Amand'], '50 cl'),
    key('FAN', 'Fanta', 'Fanta*'),
    key('SCH', 'Schweppes Agrum'),
    key('SPP', 'Saint-Amand gazeuse 50 cl', 'Eau gazeuse Saint-Amand', '50 cl'),
    key('SPRIT', 'Sprite'),
    key('CAPRI', 'Capri-Sun'),
    key('SIROP', 'Sirop à l’eau', 'Sirop à l’eau*'),
  ] },
  { name: 'Vins', label: 'Vins', keys: [
    key('BA', 'Bourgogne aligoté 75 cl', 'Bourgogne aligoté', '75 cl'),
    key('BX', 'Bordeaux 75 cl', 'Bordeaux*', '75 cl'),
    key('CP', 'Côtes-de-Provence 75 cl', 'Côtes-de-Provence*', '75 cl'),
    key('CR', 'Côtes-du-Rhône 75 cl', 'Côtes-du-Rhône*', '75 cl'),
    key('GM', 'Touraine Gamay 75 cl', 'Touraine Gamay*', '75 cl'),
    key('RI', 'Riesling 75 cl', 'Riesling', '75 cl'),
    key('SE', 'Saint-Émilion 75 cl', 'Saint-Émilion*', '75 cl'),
    key('TV', 'Tavel 75 cl', 'Tavel*', '75 cl'),
    key('VE', 'Vin au verre', 'Vin *', 'Verre'),
    key('VP', 'Vin en pichet 50 cl', 'Vin *', '50 cl'),
    key('BXX', 'Bordeaux 37,5 cl', 'Bordeaux*', '37,5 cl'),
    key('CAD', 'Cabernet d’Anjou 75 cl', 'Cabernet d’Anjou*', '75 cl'),
    key('CHA', 'Champagne brut'),
    key('CHI', 'Chinon 75 cl', 'Chinon*', '75 cl'),
    key('CPP', 'Côtes-de-Provence 37,5 cl', 'Côtes-de-Provence*', '37,5 cl'),
    key('CRR', 'Côtes-du-Rhône 37,5 cl', 'Côtes-du-Rhône*', '37,5 cl'),
    key('CVV', 'Coteaux du Ventoux 37,5 cl', 'Coteaux du Ventoux', '37,5 cl'),
    key('GMM', 'Touraine Gamay 37,5 cl', 'Touraine Gamay*', '37,5 cl'),
    key('MUS', 'Muscadet 75 cl', 'Muscadet', '75 cl'),
    key('RII', 'Riesling 37,5 cl', 'Riesling', '37,5 cl'),
    key('SAN', 'Sancerre rosé 75 cl', 'Sancerre rosé', '75 cl'),
    key('SEE', 'Saint-Émilion 37,5 cl', 'Saint-Émilion*', '37,5 cl'),
    key('SKK', 'Saké'),
    key('TVV', 'Tavel 37,5 cl', 'Tavel*', '37,5 cl'),
    key('VPP', 'Vin en pichet 25 cl', 'Vin *', '25 cl'),
    key('CHII', 'Chinon 37,5 cl', 'Chinon*', '37,5 cl'),
    key('MUSS', 'Muscadet 37,5 cl', 'Muscadet', '37,5 cl'),
    key('SANN', 'Sancerre rosé 37,5 cl', 'Sancerre rosé', '37,5 cl'),
  ] },
  { name: 'Apéritifs', label: 'Apéritifs', keys: [
    key('AM', 'Américano'),
    key('CM', 'Cocktail maison avec alcool'),
    key('JB', 'Whisky J&B'),
    key('KR', 'Kir royal'),
    key('MA', 'Malibu', 'Malibu', '4 cl'),
    key('MG', 'Martini Gin'),
    key('MT', 'Martini blanc ou rouge', ['Martini blanc', 'Martini rouge']),
    key('MU', 'Muscat'),
    key('PI', 'Pisang Ambon', 'Pisang Ambon', '4 cl'),
    key('PO', 'Porto blanc ou rouge', 'Porto *'),
    key('RH', 'Rhum ou Gin', ['Rhum', 'Gin'], '4 cl'),
    key('SU', 'Suze'),
    key('VK', 'Vodka', 'Vodka', '4 cl'),
    key('APA', 'Cocktails avec alcool', ['Piña colada', 'Tequila sunrise', 'Alligator', 'Shark Attack', 'Sex on the Beach', 'Mojito']),
    key('ASS', 'Cocktails sans alcool', ['Cocolada', 'Cendrillon', 'Princesse royale', 'Punch aux fruits', 'Pékin Express', 'Mojito virgin']),
    key('CCH', 'Coupe de champagne'),
    key('KIR', 'Kir cassis, mûre ou pêche', ['Kir vin blanc*', 'Kir pétillant*']),
    key('MOU', 'Mousseux'),
    key('PIV', 'Picon vin blanc'),
    key('RIC', 'Ricard'),
    key('CMSS', 'Cocktail maison sans alcool'),
    key('VJ', 'Alcool avec jus de fruit', ['Vodka', 'Pisang Ambon', 'Rhum', 'Gin', 'Malibu'], '18 cl avec jus*'),
    key('JACK', 'Jack Daniel’s', 'Whisky Jack Daniel’s'),
  ] },
  // The register's « Digestifs » screen was not photographed: one tile per drink, no codes.
  { name: 'Digestifs', label: 'Digestifs', keys: [] },
  { name: 'Boissons chaudes', label: 'Boissons chaudes', keys: [
    key('CA', 'Café ou décaféiné', ['Café', 'Décaféiné']),
    key('CAN', 'Café noisette'),
    key('CAP', 'Cappuccino'),
    key('CREME', 'Café crème ou chocolat chaud', ['Café crème', 'Chocolat chaud']),
    key('T FEUILLE', 'Thé jasmin, vert ou menthe', ['Thé jasmin en feuilles', 'Thé vert en feuilles', 'Thé menthe en feuilles']),
    key('T SACHET', 'Thé en sachet', ['Thé jasmin en sachet', 'Thé vert en sachet', 'Thé menthe en sachet', 'Thé citron en sachet', 'Thé fruits rouges en sachet', 'Infusion en sachet']),
  ] },
  { name: 'Bières', label: 'Bières', keys: [
    key('BC', 'Bière chinoise', 'Bière chinoise*'),
    key('BS', 'Bière sans alcool'),
    key('DP', 'Desperados'),
    key('LE', 'Leffe'),
    key('PB', 'Picon bière', 'Picon bière', '25 cl'),
    key('P25', 'Pression 25 cl', 'Bière pression*', '25 cl'),
    key('P50', 'Pression 50 cl', 'Bière pression*', '50 cl'),
    key('1664', '1664'),
    key('MO25', 'Monaco ou panaché 25 cl', ['Monaco', 'Panaché'], '25 cl'),
    key('BJ', 'Bière japonaise', 'Bière japonaise*'),
    key('DU', 'Duvel 33 cl', 'Duvel'),
    key('MO50', 'Monaco, panaché ou Picon 50 cl', ['Monaco', 'Panaché', 'Picon bière'], '50 cl'),
  ] },
  { name: CHILD_DRINKS, label: 'Boisson enfant', keys: [
    key('', 'Capri-Sun', 'Capri-Sun*'),
    key('', 'Sirop à l’eau', 'Sirop à l’eau*'),
    key('', 'Ice Tea', 'Ice Tea*'),
    key('', 'Oasis', 'Oasis*'),
    key('', 'Pepsi', 'Pepsi*'),
    key('', 'Fanta', 'Fanta*'),
    key('', 'Limonade', 'Limonade*'),
    key('', 'Jus de fruit', 'Jus d*'),
  ] },
]

const matches = (pattern: string, value: string) => pattern.endsWith('*') ? value.startsWith(pattern.slice(0, -1)) : value === pattern

/** Groups the live catalogue like the register. Every drink appears exactly once. */
export function registerTabs<T extends RegisterDrink>(catalog: readonly T[]): RegisterTab<T>[] {
  const byCategory = new Map<string, T[]>()
  for (const drink of catalog) {
    const drinks = byCategory.get(drink.categoryId)
    if (drinks) drinks.push(drink)
    else byCategory.set(drink.categoryId, [drink])
  }
  const rank = (drinks: T[]) => { const index = registerLayout.findIndex(item => item.name === drinks[0]!.categoryName); return index < 0 ? registerLayout.length : index }
  return [...byCategory].sort(([, a], [, b]) => rank(a) - rank(b)).map(([id, drinks]) => {
    const name = drinks[0]!.categoryName
    const layout = registerLayout.find(item => item.name === name)
    const left = new Set(drinks)
    const tiles: RegisterTile<T>[] = []
    for (const [index, item] of (layout?.keys ?? []).entries()) {
      const found: T[] = []
      for (const pattern of item.drinks) for (const drink of drinks) {
        if (!left.has(drink) || !matches(pattern, drink.productName)) continue
        if (item.variants && !item.variants.some(variant => matches(variant, drink.variantName))) continue
        left.delete(drink); found.push(drink)
      }
      if (found.length) tiles.push({ id: `${id}:${index}`, label: item.label, code: item.code, drinks: found })
    }
    for (const drink of left) {
      const own = tiles.find(tile => tile.id === drink.productId)
      if (own) own.drinks.push(drink)
      else tiles.push({ id: drink.productId, label: drink.productName, code: '', drinks: [drink] })
    }
    return { id, label: layout?.label ?? name, tiles }
  })
}

/** Free drinks a child's formula gives a choice of; empty for anything else. */
export function includedDrinks<T extends RegisterDrink>(catalog: readonly T[], formula: RegisterDrink): T[] {
  if (formula.categoryName !== 'Menu' || !formula.productName.startsWith('E -')) return []
  const everyChild = formula.productName.startsWith('E -1,20')
  return catalog.filter(drink => drink.categoryName === CHILD_DRINKS && (!everyChild || drink.variantName === 'Inclus · tous les enfants'))
}
