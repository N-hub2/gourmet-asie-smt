import { requireStaff } from '../../../auth/session'
import { getDb } from '../../../database/client'
import { orderApi, routeId, validate } from '../../../http/order-api'
import { getJsonBody } from '../../../http/request-body'
import { emptyOrderActionSchema } from '../../../../shared/validation/orders'
import { openVisit } from '../../../services/orders'
export default orderApi(async event => {
  const actor = await requireStaff(event)
  validate(emptyOrderActionSchema, getJsonBody(event) ?? {})
  return openVisit(getDb(), actor, routeId(event))
})
