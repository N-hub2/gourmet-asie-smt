import { getQuery } from 'h3'
import { requireStaff } from '../auth/session'
import { getDb } from '../database/client'
import { orderApi, validate } from '../http/order-api'
import { emptyOrderActionSchema } from '../../shared/validation/orders'
import { tableOverview } from '../services/management-read'

export default orderApi(async event => {
  await requireStaff(event)
  validate(emptyOrderActionSchema, getQuery(event))
  return tableOverview(getDb())
})
