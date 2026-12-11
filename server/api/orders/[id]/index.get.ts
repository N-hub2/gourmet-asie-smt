import { requireStaff } from '../../../auth/session'
import { getDb } from '../../../database/client'
import { orderApi, routeId } from '../../../http/order-api'
import { getOrder } from '../../../services/orders'
export default orderApi(async event => { await requireStaff(event); return getOrder(getDb(), routeId(event)) })
