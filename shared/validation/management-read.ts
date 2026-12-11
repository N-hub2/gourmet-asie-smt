import { z } from 'zod'

export const managementOrderStatusSchema = z.enum(['DRAFT', 'SUBMITTED', 'PREPARING', 'READY', 'SERVED', 'CANCELLED'])
const cursorValueSchema = z.object({
  // Preserve PostgreSQL microseconds, including when several orders share a millisecond.
  createdAt: z.iso.datetime({ precision: 6 }).refine(value => !value.startsWith('0000-'), 'Date du curseur invalide.'),
  id: z.uuid(),
}).strict()
export type OrderCursor = z.infer<typeof cursorValueSchema>
// Base64url JSON is a position, not a credential or an authorisation mechanism.
const cursorSchema = z.string().max(256).regex(/^[A-Za-z0-9_-]+$/).transform((value, context) => {
  try {
    const bytes = Buffer.from(value, 'base64url')
    if (bytes.toString('base64url') !== value) throw new Error('Non-canonical cursor')
    return JSON.parse(bytes.toString('utf8')) as unknown
  } catch {
    context.addIssue({ code: 'custom', message: 'Curseur invalide.' })
    return z.NEVER
  }
}).pipe(cursorValueSchema)

export const adminOrdersQuerySchema = z.object({
  status: managementOrderStatusSchema.optional(),
  limit: z.string().regex(/^[1-9]\d{0,2}$/).transform(Number).pipe(z.number().int().max(100)).default(50),
  cursor: cursorSchema.optional(),
}).strict()
export type AdminOrdersQuery = z.infer<typeof adminOrdersQuerySchema>
export function encodeOrderCursor(value: OrderCursor): string {
  return Buffer.from(JSON.stringify(cursorValueSchema.parse(value)), 'utf8').toString('base64url')
}
