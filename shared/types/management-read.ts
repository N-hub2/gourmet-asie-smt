export interface TableOverview {
  serverNow: string
  alertAfterSeconds: 120
  tables: Array<{
    tableId: string
    tableName: string
    active: boolean
    visitId: string | null
    openedAt: string | null
    effectiveOrderCount: number
    totalCents: number
    displayStatus: 'Libre' | 'Occupée' | 'À vérifier'
    needsReview: boolean
  }>
}
export interface AdminOrdersPage {
  serverNow: string
  orders: Array<{
    id: string
    tableId: string
    tableName: string
    visitId: string
    status: 'DRAFT' | 'SUBMITTED' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED'
    version: number
    createdAt: string
    submittedAt: string | null
    lineCount: number
    itemCount: number
    totalCents: number
  }>
  page: { limit: number; hasMore: boolean; nextCursor: string | null }
}
