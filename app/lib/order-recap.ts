import { includedDrinks } from '#shared/restaurant/register-layout'
import type { CartLine, Drink } from './waiter-orders'

// The cart holds one line per article. These links remember which child got which free
// drink, only to show the order clearly: the server still receives plain quantities.
export interface ChildDrink { formula: string; drink: string; note?: string }

const quantityOf = (cart: readonly CartLine[], id: string) => cart.find(line => line.variantId === id)?.quantity ?? 0

/** Drops the links that no longer have a child, or a drink, in the cart. */
export function pruneChildDrinks(links: readonly ChildDrink[], cart: readonly CartLine[]): ChildDrink[] {
  const used = new Map<string, number>()
  return links.filter(({ formula, drink }) => {
    const children = used.get(formula) ?? 0, drinks = used.get(drink) ?? 0
    if (children >= quantityOf(cart, formula) || drinks >= quantityOf(cart, drink)) return false
    used.set(formula, children + 1); used.set(drink, drinks + 1)
    return true
  })
}

/** First child's formula still waiting for a drink that this one can be. */
export function waitingFormula(cart: readonly CartLine[], catalog: readonly Drink[], links: readonly ChildDrink[], drink: Drink): string | undefined {
  return cart.find(line => {
    const formula = catalog.find(item => item.variantId === line.variantId)
    return formula && links.filter(link => link.formula === line.variantId).length < line.quantity
      && includedDrinks(catalog, formula).some(item => item.variantId === drink.variantId)
  })?.variantId
}

export interface RecapRow { line: CartLine; drink: Drink | undefined; quantity: number; children: Array<{ link: ChildDrink; name: string } | null> }
export function orderRecap(cart: readonly CartLine[], catalog: readonly Drink[], links: readonly ChildDrink[]) {
  const find = (id: string) => catalog.find(item => item.variantId === id)
  const rows: RecapRow[] = cart.map(line => {
    const drink = find(line.variantId)
    const isChild = !!drink && includedDrinks(catalog, drink).length > 0
    const given = links.filter(link => link.formula === line.variantId)
    return {
      line, drink,
      quantity: line.quantity - links.filter(link => link.drink === line.variantId).length,
      children: isChild ? Array.from({ length: line.quantity }, (_, i) => given[i] ? { link: given[i], name: (find(given[i].drink)?.productName ?? 'Boisson à vérifier').replace(' (menu enfant)', '') } : null) : [],
    }
  })
  const count = (list: RecapRow[]) => list.reduce((n, row) => n + row.line.quantity, 0)
  const menus = rows.filter(row => row.drink?.categoryName === 'Menu'), others = rows.filter(row => !menus.includes(row))
  return { menus, menuCount: count(menus), drinks: others.filter(row => row.quantity > 0), drinkCount: count(others) }
}
