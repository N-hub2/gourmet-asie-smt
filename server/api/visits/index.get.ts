import { requireStaff } from '../../auth/session'
import { getDb } from '../../database/client'
import { orderApi } from '../../http/order-api'
import { listOpenVisits } from '../../services/orders'
export default orderApi(async event => { await requireStaff(event); return listOpenVisits(getDb()) })
