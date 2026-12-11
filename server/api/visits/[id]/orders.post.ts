import { getHeader } from 'h3'
import { identifierSchema, orderSubmissionSchema } from '../../../../shared/validation/orders'
import { requireStaff } from '../../../auth/session'
import { getDb } from '../../../database/client'
import { orderApi, routeId, validate } from '../../../http/order-api'
import { getJsonBody } from '../../../http/request-body'
import { submitOrder } from '../../../services/orders'
export default orderApi(async event => {
  const actor = await requireStaff(event)
  const key = validate(identifierSchema, getHeader(event, 'idempotency-key'))
  const input = validate(orderSubmissionSchema, getJsonBody(event))
  return submitOrder(getDb(), actor, routeId(event), key, input)
})
