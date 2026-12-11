import { z } from 'zod'

export const identifierSchema = z.uuid().transform(value => value.toLowerCase())
export const emptyOrderActionSchema = z.object({}).strict()
export const orderSubmissionSchema = z.object({
  items: z.array(z.object({
    variantId: identifierSchema,
    quantity: z.number().int().min(1).max(30),
    // A client assertion only. The stored price always comes from the database.
    expectedPriceCents: z.number().int().min(0).max(10000000),
  }).strict()).min(1).max(30),
}).strict().refine(value => new Set(value.items.map(item => item.variantId)).size === value.items.length, 'Chaque variante doit apparaître une seule fois.')
// Preserve meaningful Unicode (including joiners in real text), but require
// something visible beyond spaces, format controls, marks and blank braille.
export const cancellationReasonSchema = z.string()
  .transform(value => value.replace(/\p{White_Space}+/gu, ' ').trim())
  .refine(value => Array.from(value).length >= 1 && Array.from(value).length <= 500, 'Le motif doit contenir de 1 à 500 caractères.')
  .refine(value => value.replace(/[\p{White_Space}\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{M}\u2800]/gu, '').length > 0, 'Le motif doit contenir du texte visible.')
  .refine(value => !/\p{Cc}/u.test(value), 'Le motif contient un caractère de contrôle interdit.')
export const transitionSchema = z.object({
  status: z.enum(['PREPARING', 'READY', 'SERVED', 'CANCELLED']),
  expectedVersion: z.number().int().positive().max(2147483646),
  reason: cancellationReasonSchema.optional(),
}).strict().refine(value => value.status !== 'CANCELLED' || !!value.reason, 'Le motif d’annulation est obligatoire.')
export const orderPageSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
}).strict()
export type OrderSubmission = z.infer<typeof orderSubmissionSchema>
export type OrderTransition = z.infer<typeof transitionSchema>
