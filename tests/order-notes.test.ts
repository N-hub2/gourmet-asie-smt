import { describe, expect, it } from 'vitest'
import { changeNote, linesWithNotes, pruneNotes } from '../app/lib/order-notes'
import { OrderAttempt, PENDING_KEY } from '../app/lib/waiter-orders'
import { noteGroups, readNote, toggleNote, writeNote } from '../shared/restaurant/drink-notes'
import { orderSubmissionSchema } from '../shared/validation/orders'
import { submissionHash } from '../server/services/order-rules'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const coke = id(1), tea = id(2), menu = id(3)
const line = (variantId: string, quantity: number) => ({ variantId, quantity, expectedPriceCents: 100 })
const note = (variantId: string, text: string, quantity: number) => ({ variantId, text, quantity })

describe('notes sur les boissons', () => {
  it('remplace un choix exclusif et relit une note enregistrée', () => {
    const groups = noteGroups('Boissons')
    expect(toggleNote(['Avec glaçons', 'Sirop menthe'], 'Sans glaçons', groups)).toEqual(['Sirop menthe', 'Sans glaçons'])
    expect(toggleNote(['Avec glaçons'], 'Avec glaçons', groups)).toEqual([])
    const text = writeNote(['Sirop menthe', 'Sans glaçons'], '  servir   après le plat ', groups)
    expect(text).toBe('Sans glaçons · Sirop menthe · servir après le plat')
    expect(readNote(text, groups)).toEqual({ chosen: ['Sans glaçons', 'Sirop menthe'], free: 'servir après le plat' })
  })
  it('ne garde jamais plus de notes que de boissons hors menus enfant', () => {
    const links = [{ formula: menu, drink: tea }]
    expect(pruneNotes([note(coke, 'A', 2), note(coke, 'B', 2)], [line(coke, 3)], [])).toEqual([note(coke, 'A', 2), note(coke, 'B', 1)])
    expect(pruneNotes([note(tea, 'A', 1)], [line(tea, 1), line(menu, 1)], links)).toEqual([])
    expect(pruneNotes([note(coke, 'A', 1)], [], [])).toEqual([])
  })
  it('modifie, regroupe et supprime une note', () => {
    const a = note(coke, 'A', 1), b = note(coke, 'B', 1)
    expect(changeNote([a, b], note(coke, 'B', 2), a)).toEqual([note(coke, 'B', 3)])
    expect(changeNote([a, b], note(coke, 'C', 1), a)).toEqual([note(coke, 'C', 1), b])
    expect(changeNote([a, b], note(coke, '', 0), a)).toEqual([b])
  })
  it('envoie les notes avec leur ligne, celles des enfants comprises', () => {
    const lines = linesWithNotes([line(coke, 2), line(tea, 2), line(menu, 1)], [note(tea, 'Sans glaçons', 1)], [{ formula: menu, drink: tea, note: 'Sans glaçons' }])
    expect(lines).toEqual([line(coke, 2), { ...line(tea, 2), notes: [{ text: 'Sans glaçons', quantity: 2 }] }, line(menu, 1)])
  })
  it('refuse au serveur les notes vides, trop longues ou plus nombreuses que les boissons', () => {
    const send = (notes: unknown) => orderSubmissionSchema.safeParse({ items: [{ ...line(coke, 2), notes }] }).success
    expect(send([{ text: 'Sans glaçons', quantity: 2 }])).toBe(true)
    for (const bad of [[], [{ text: ' ', quantity: 1 }], [{ text: '\u200b', quantity: 1 }], [{ text: 'a\u0007b', quantity: 1 }], [{ text: 'a'.repeat(121), quantity: 1 }], [{ text: 'a', quantity: 3 }], [{ text: 'a', quantity: 1, prix: 2 }]]) expect(send(bad)).toBe(false)
    const items = Array.from({ length: 4 }, (_, i) => ({ ...line(id(i + 10), 30), notes: Array.from({ length: 10 }, (_, n) => ({ text: `n${n}`, quantity: 1 })) }))
    expect(orderSubmissionSchema.safeParse({ items: items.slice(0, 3) }).success).toBe(true)
    expect(orderSubmissionSchema.safeParse({ items }).success).toBe(false)
  })
  it('lie l’envoi à ses notes sans changer l’empreinte des commandes sans note', () => {
    const plain = { items: [line(coke, 1)] }, noted = { items: [{ ...line(coke, 1), notes: [{ text: 'A', quantity: 1 }] }] }
    expect(submissionHash(id(8), id(9), plain)).toBe('d26ada27db1c42498b8c3a13bf9c067a6eb1a5a140548f68e30b7582f161d431')
    expect(submissionHash(id(8), id(9), noted)).not.toBe(submissionHash(id(8), id(9), plain))
  })
  it('conserve la plus grosse commande annotée et vérifie les notes confirmées par le serveur', async () => {
    const store = new Map<string, string>(), storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
    const attempt = new OrderAttempt(storage, id(8)), lines = Array.from({ length: 30 }, (_, i) => ({ ...line(id(i + 10), 30), notes: [{ text: 'é'.repeat(120), quantity: 30 }] }))
    attempt.prepare(id(5), id(9), lines)
    expect(store.has(PENDING_KEY)).toBe(true)
    const reply = (text: string) => ({ replayed: false, order: { id: id(7), visitId: id(9), createdBy: id(8), status: 'SUBMITTED', totalCents: 90000, items: lines.map(item => ({ id: id(6), variantId: item.variantId, productName: 'x', variantName: 'x', quantity: 30, unitPriceCents: 100, notes: [{ quantity: 30, text }] })) } })
    expect(await attempt.send(async () => reply('autre'))).toBe('unknown')
    expect(await attempt.send(async () => reply('é'.repeat(120)))).toBe('confirmed')
  })
})
