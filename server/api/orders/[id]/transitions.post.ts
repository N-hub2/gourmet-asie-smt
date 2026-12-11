import { transitionSchema } from '../../../../shared/validation/orders'
import { requireStaff } from '../../../auth/session'
import { getDb } from '../../../database/client'
import { orderApi, routeId, validate } from '../../../http/order-api'
import { getJsonBody } from '../../../http/request-body'
import { changeOrderStatus } from '../../../services/orders'
export default orderApi(async event => {
  const actor = await requireStaff(event, true)
  return changeOrderStatus(getDb(), actor, routeId(event), validate(transitionSchema, getJsonBody(event)))
})
