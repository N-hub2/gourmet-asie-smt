import { requireStaff } from '../../../auth/session'
import { getDb } from '../../../database/client'
import { orderApi, routeId, validate } from '../../../http/order-api'
import { getJsonBody } from '../../../http/request-body'
import { emptyOrderActionSchema } from '../../../../shared/validation/orders'
import { closeVisit } from '../../../services/orders'
export default orderApi(async event => {
  const actor = await requireStaff(event, true)
  validate(emptyOrderActionSchema, getJsonBody(event) ?? {})
  return closeVisit(getDb(), actor, routeId(event))
})
