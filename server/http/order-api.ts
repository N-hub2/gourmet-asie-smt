import { createError, defineEventHandler, getRouterParam, type H3Event } from 'h3'
import type { z } from 'zod'
import { identifierSchema } from '../../shared/validation/orders'

export function validate<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value)
  if (!result.success) throw createError({ statusCode: 400, message: 'Données invalides. Vérifiez les champs et les quantités.' })
  return result.data
}
export const routeId = (event: H3Event) => validate(identifierSchema, getRouterParam(event, 'id'))
export function orderApi<T>(handler: (event: H3Event) => Promise<T>) {
  return defineEventHandler(async event => {
    try { return await handler(event) }
    catch (error) {
      const failure = error as { statusCode?: number; code?: string; cause?: { code?: string } }
      if (failure.statusCode && [400, 401, 403, 404, 409, 413].includes(failure.statusCode)) throw error
      const code = failure.code ?? failure.cause?.code
      if (code === '23505') throw createError({ statusCode: 409, message: 'Cette opération a déjà été effectuée. Actualisez la page.' })
      if (['40P01', '40001', '55P03', '57014'].includes(code ?? '')) throw createError({ statusCode: 503, message: 'Opération temporairement indisponible. Réessayez avec la même clé de demande.' })
      // Never return SQL, bind parameters, hashes or connection details.
      throw createError({ statusCode: 500, message: 'L’opération n’a pas pu être effectuée.' })
    }
  })
}
