import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { cancellationReasonSchema, orderSubmissionSchema, transitionSchema } from '../shared/validation/orders'
import { submissionHash, transitions } from '../server/services/order-rules'

const line = () => ({ variantId: randomUUID(), quantity: 1, expectedPriceCents: 123 })
describe('Contrats de commande', () => {
  it.each([0, -1, 1.5, 31])('refuse la quantité %s', quantity => {
    expect(orderSubmissionSchema.safeParse({ items: [{ ...line(), quantity }] }).success).toBe(false)
  })
  it('accepte trente lignes de trente unités et refuse trente et une lignes', () => {
    const items = Array.from({ length: 30 }, () => ({ ...line(), quantity: 30 }))
    expect(orderSubmissionSchema.safeParse({ items }).success).toBe(true)
    expect(orderSubmissionSchema.safeParse({ items: [...items, line()] }).success).toBe(false)
    expect(orderSubmissionSchema.safeParse({ items: [] }).success).toBe(false)
  })
  it('refuse variantes dupliquées, champs supplémentaires et prix invalides', () => {
    const item = line()
    expect(orderSubmissionSchema.safeParse({ items: [item, { ...item, variantId: item.variantId.toUpperCase() }] }).success).toBe(false)
    expect(orderSubmissionSchema.safeParse({ items: [item], createdBy: randomUUID() }).success).toBe(false)
    for (const expectedPriceCents of [-1, 1.5, 10000001]) expect(orderSubmissionSchema.safeParse({ items: [{ ...item, expectedPriceCents }] }).success).toBe(false)
  })
  it('normalise les lignes et lie la demande à son acteur et sa visite', () => {
    const actor = randomUUID(), visit = randomUUID(), items = [line(), line()]
    const hash = submissionHash(actor, visit, { items })
    expect(submissionHash(actor.toUpperCase(), visit.toUpperCase(), { items: [...items].reverse() })).toBe(hash)
    expect(submissionHash(randomUUID(), visit, { items })).not.toBe(hash)
    expect(submissionHash(actor, randomUUID(), { items })).not.toBe(hash)
    expect(submissionHash(actor, visit, { items: items.map(item => ({ ...item, quantity: 2 })) })).not.toBe(hash)
    expect(submissionHash(actor, visit, { items: items.map(item => ({ ...item, expectedPriceCents: 456 })) })).not.toBe(hash)
  })
  it('exige motif et version et interdit les retours depuis les états terminaux', () => {
    expect(transitionSchema.safeParse({ status: 'CANCELLED', expectedVersion: 1 }).success).toBe(false)
    expect(transitionSchema.safeParse({ status: 'CANCELLED', expectedVersion: 1, reason: ' ' }).success).toBe(false)
    expect(transitionSchema.safeParse({ status: 'CANCELLED', expectedVersion: 1, reason: 'Erreur de saisie' }).success).toBe(true)
    expect(transitionSchema.safeParse({ status: 'READY', expectedVersion: 0 }).success).toBe(false)
    expect(transitions.SERVED).toEqual([])
    expect(transitions.CANCELLED).toEqual([])
    expect(transitions.SUBMITTED).not.toContain('SERVED')
  })
  it.each(['', ' \t\n ', '\u200B', '\u200C\u200D', '\uFEFF', '\u2060\u200E\u200F', '\u202A\u202C', '\uFE0F', '\u0301', '\u2800', '\u3164', '\u00AD', ' \u200B\u034F '])('refuse un motif vide ou invisible %#', reason => {
    expect(transitionSchema.safeParse({ status: 'CANCELLED', expectedVersion: 1, reason }).success).toBe(false)
  })
  it.each(['Erreur de saisie : quantité corrigée.', 'Boisson déjà servie — annulation refusée ailleurs', 'Étiquette e\u0301crite', 'اشتباه در ثبت سفارش', '飲み物の変更', 'Choix modifié 👩‍🍳'])('préserve le texte Unicode valide %#', reason => {
    expect(cancellationReasonSchema.parse(reason)).toBe(reason)
  })
  it('normalise les espaces et compte les caractères Unicode sans couper les paires UTF-16', () => {
    expect(cancellationReasonSchema.parse(' \tErreur\u00A0  de\n saisie  ')).toBe('Erreur de saisie')
    expect(cancellationReasonSchema.safeParse('é'.repeat(500)).success).toBe(true)
    expect(cancellationReasonSchema.safeParse('é'.repeat(501)).success).toBe(false)
    expect(cancellationReasonSchema.safeParse('🍵'.repeat(500)).success).toBe(true)
    expect(cancellationReasonSchema.safeParse('🍵'.repeat(501)).success).toBe(false)
    expect(cancellationReasonSchema.safeParse('Erreur\u0000test').success).toBe(false)
    expect(cancellationReasonSchema.safeParse(null).success).toBe(false)
  })
})
