import { getQuery } from 'h3'
import { requireStaff } from '../../auth/session'
import { getDb } from '../../database/client'
import { orderApi, validate } from '../../http/order-api'
import { adminOrdersQuerySchema } from '../../../shared/validation/management-read'
import { adminOrders } from '../../services/management-read'

export default orderApi(async event => {
  const actor = await requireStaff(event, true)
  return adminOrders(getDb(), actor, validate(adminOrdersQuerySchema, getQuery(event)))
})
