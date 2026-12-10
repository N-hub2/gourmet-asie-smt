import { requireStaff } from '../../../auth/session'
import { getDb } from '../../../database/client'
import { orderApi, routeId } from '../../../http/order-api'
import { visitSummary } from '../../../services/orders'
export default orderApi(async event => { await requireStaff(event); return visitSummary(getDb(), routeId(event)) })
