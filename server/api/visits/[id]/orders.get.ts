import { getQuery } from 'h3'
import { orderPageSchema } from '../../../../shared/validation/orders'
import { requireStaff } from '../../../auth/session'
import { getDb } from '../../../database/client'
import { orderApi, routeId, validate } from '../../../http/order-api'
import { listVisitOrders } from '../../../services/orders'
export default orderApi(async event => {
  await requireStaff(event)
  const { limit, offset } = validate(orderPageSchema, getQuery(event))
  return listVisitOrders(getDb(), routeId(event), limit, offset)
})
