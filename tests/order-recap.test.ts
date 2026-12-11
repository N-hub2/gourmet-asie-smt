import { describe, expect, it } from 'vitest'
import { orderRecap, pruneChildDrinks, waitingFormula } from '../app/lib/order-recap'
import type { CartLine, Drink } from '../app/lib/waiter-orders'

const drink = (categoryName: string, productName: string, variantName: string, priceCents: number): Drink => ({ categoryId: categoryName, categoryName, productId: productName, productName, variantId: productName, variantName, priceCents })
const free = 'Menu enfant (boisson incluse)', tall = 'Inclus · enfant de 1 m 21 à 1 m 40', all = 'Inclus · tous les enfants'
const catalog = [drink('Menu', 'E -1,40 M', 'Midi', 1290), drink('Menu', 'E -1,20 M', 'Midi', 590), drink('Menu', 'Adulte M', 'Midi', 1690), drink(free, 'Ice Tea (menu enfant)', tall, 0), drink(free, 'Capri-Sun (menu enfant)', all, 0), drink('Boissons', 'Sprite', '25 cl', 420)]
const line = (variantId: string, quantity: number): CartLine => ({ variantId, quantity, expectedPriceCents: catalog.find(item => item.variantId === variantId)?.priceCents ?? 0 })
const ice = { formula: 'E -1,40 M', drink: 'Ice Tea (menu enfant)' }

describe('récapitulatif de la commande', () => {
  it('compte les menus et les boissons, et montre les boissons sous leur enfant', () => {
    const recap = orderRecap([line('Adulte M', 2), line('E -1,40 M', 3), line('Ice Tea (menu enfant)', 3), line('Sprite', 1)], catalog, [ice, ice])
    expect([recap.menuCount, recap.drinkCount]).toEqual([5, 4])
    expect(recap.menus.map(row => row.children.map(child => child?.name ?? null))).toEqual([[], ['Ice Tea', 'Ice Tea', null]])
    expect(recap.drinks.map(row => [row.line.variantId, row.quantity])).toEqual([['Ice Tea (menu enfant)', 1], ['Sprite', 1]])
  })
  it('oublie les liens sans enfant ou sans boisson', () => {
    expect(pruneChildDrinks([ice, ice], [line('E -1,40 M', 1), line('Ice Tea (menu enfant)', 2)])).toEqual([ice])
    expect(pruneChildDrinks([ice, ice], [line('E -1,40 M', 2), line('Ice Tea (menu enfant)', 1)])).toEqual([ice])
    expect(pruneChildDrinks([ice], [])).toEqual([])
  })
  it('n’attribue une boisson qu’à un enfant qui l’attend et y a droit', () => {
    const cart = [line('E -1,20 M', 1), line('E -1,40 M', 1)], tea = catalog[3]!, capri = catalog[4]!
    expect(waitingFormula(cart, catalog, [], tea)).toBe('E -1,40 M')
    expect(waitingFormula(cart, catalog, [], capri)).toBe('E -1,20 M')
    expect(waitingFormula([...cart, line('Ice Tea (menu enfant)', 1)], catalog, [ice], tea)).toBeUndefined()
    expect(waitingFormula(cart, catalog, [], catalog[5]!)).toBeUndefined()
  })
})
