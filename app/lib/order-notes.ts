import type { CartLine } from './waiter-orders'
import type { ChildDrink } from './order-recap'

/** « quantity » units of this article carry this note. A child's drink keeps its note on its link. */
export interface DrinkNote { variantId: string; text: string; quantity: number }

const linked = (links: readonly ChildDrink[], id: string) => links.filter(link => link.drink === id).length

/** Notes never cover more units than the cart holds outside the children's menus. */
export function pruneNotes(notes: readonly DrinkNote[], cart: readonly CartLine[], links: readonly ChildDrink[]): DrinkNote[] {
  const left = new Map(cart.map(line => [line.variantId, line.quantity - linked(links, line.variantId)]))
  return notes.flatMap(note => {
    const quantity = Math.min(note.quantity, left.get(note.variantId) ?? 0)
    if (quantity < 1) return []
    left.set(note.variantId, left.get(note.variantId)! - quantity)
    return [{ ...note, quantity }]
  })
}

/** Replaces « old » (or adds a note); two identical notes become one. Empty text removes it. */
export function changeNote(notes: readonly DrinkNote[], next: DrinkNote, old?: DrinkNote): DrinkNote[] {
  const others = notes.filter(note => note !== old)
  if (!next.text || next.quantity < 1) return others
  const twin = others.find(note => note.variantId === next.variantId && note.text === next.text)
  if (twin) return others.map(note => note === twin ? { ...twin, quantity: twin.quantity + next.quantity } : note)
  if (!old) return [...others, next]
  return notes.map(note => note === old ? next : note)
}

/** The lines sent to the server: one per article, with its notes when there are some. */
export function linesWithNotes(cart: readonly CartLine[], notes: readonly DrinkNote[], links: readonly ChildDrink[]): CartLine[] {
  return cart.map(({ variantId, quantity, expectedPriceCents }) => {
    const merged = new Map<string, number>()
    const add = (text: string, count: number) => merged.set(text, (merged.get(text) ?? 0) + count)
    for (const note of notes) if (note.variantId === variantId) add(note.text, note.quantity)
    for (const link of links) if (link.drink === variantId && link.note) add(link.note, 1)
    const list = [...merged].map(([text, count]) => ({ text, quantity: count }))
    return { variantId, quantity, expectedPriceCents, ...(list.length ? { notes: list } : {}) }
  })
}

export const noteLabel = (note: { text: string; quantity: number }, lineQuantity: number) => lineQuantity > 1 ? `${note.quantity} × ${note.text}` : note.text
