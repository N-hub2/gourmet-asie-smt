import { test, expect, type Page } from '@playwright/test'

// Isolated browser tests: every API call is intercepted, nothing reaches PostgreSQL.
const uid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`
type Status = 'DRAFT' | 'SUBMITTED' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED'
interface Order { id: string; tableId: string; tableName: string; visitId: string; status: Status; version: number; createdAt: string; history: Array<{ status: Status; reason?: string }> }
async function setup(page: Page) {
  const stamp = (second: number) => new Date(Date.UTC(2026, 10, 1, 10, 0, second)).toISOString().replace('Z', '000Z')
  const order = (n: number, table: number, status: Status, second: number): Order => ({ id: uid(n), tableId: uid(table), tableName: `Table ${table - 1}`, visitId: uid(table * 10), status, version: status === 'SUBMITTED' ? 1 : 2, createdAt: stamp(second), history: [{ status: 'SUBMITTED' }] })
  const state = {
    orders: [order(101, 2, 'SUBMITTED', 30), order(102, 2, 'READY', 20), order(103, 3, 'SERVED', 10)],
    transitions: [] as Array<{ id: string; body: { status: Status; expectedVersion: number; reason?: string } }>,
    closes: [] as string[], listQueries: [] as string[], detailCalls: 0,
    transitionStatus: 0, closeStatus: 0, overviewStatus: 200, concurrentChange: false, visitTwoOpen: true,
  }
  const detail = (o: Order) => ({ id: o.id, visitId: o.visitId, createdBy: uid(1), status: o.status, version: o.version, submittedAt: o.createdAt, createdAt: o.createdAt, totalCents: 246,
    items: [{ id: uid(Number(o.id.slice(-3)) + 500), orderId: o.id, productName: 'Boisson de test', variantName: 'Volume de test', unitPriceCents: 123, quantity: 2 }],
    history: o.history.map((h, i) => ({ id: uid(Number(o.id.slice(-3)) * 10 + i), orderId: o.id, status: h.status, changedBy: uid(1), reason: h.reason ?? null, createdAt: o.createdAt })) })
  await page.route('**/api/**', async route => {
    const request = route.request(), url = new URL(request.url()), path = url.pathname
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body), headers: { 'cache-control': 'no-store' } })
    const me = { id: uid(1), email: 'browser-only@example.test', role: 'ADMIN' }
    if (path === '/api/auth/login' || path === '/api/auth/me') return json(me)
    if (path.startsWith('/api/management/')) return json([])
    if (path === '/api/table-overview') {
      if (state.overviewStatus !== 200) return json({ statusCode: state.overviewStatus }, state.overviewStatus)
      const now = new Date().toISOString()
      return json({ serverNow: now, alertAfterSeconds: 120, tables: [
        { tableId: uid(2), tableName: 'Table 1', active: true, visitId: state.visitTwoOpen ? uid(20) : null, openedAt: state.visitTwoOpen ? now : null, effectiveOrderCount: state.visitTwoOpen ? 2 : 0, totalCents: state.visitTwoOpen ? 492 : 0, displayStatus: state.visitTwoOpen ? 'Occupée' : 'Libre', needsReview: false },
        { tableId: uid(3), tableName: 'Table 2', active: true, visitId: uid(30), openedAt: new Date(Date.now() - 180000).toISOString(), effectiveOrderCount: 0, totalCents: 0, displayStatus: 'À vérifier', needsReview: true },
        { tableId: uid(4), tableName: 'Table 3', active: false, visitId: null, openedAt: null, effectiveOrderCount: 0, totalCents: 0, displayStatus: 'Libre', needsReview: false },
      ] })
    }
    if (path === '/api/admin/orders') {
      state.listQueries.push(url.search)
      const status = url.searchParams.get('status')
      const rows = state.orders.filter(o => !status || o.status === status)
      return json({ serverNow: new Date().toISOString(), orders: rows.map(o => ({ id: o.id, tableId: o.tableId, tableName: o.tableName, visitId: o.visitId, status: o.status, version: o.version, createdAt: o.createdAt, submittedAt: o.createdAt, lineCount: 1, itemCount: 2, totalCents: 246 })), page: { limit: 50, hasMore: false, nextCursor: null } })
    }
    const transition = path.match(/^\/api\/orders\/([^/]+)\/transitions$/)
    if (transition && request.method() === 'POST') {
      const body = request.postDataJSON(), target = state.orders.find(o => o.id === transition[1])!
      state.transitions.push({ id: target.id, body })
      if (state.transitionStatus) return json({ statusCode: state.transitionStatus }, state.transitionStatus)
      if (state.concurrentChange) { target.status = 'CANCELLED'; target.version++; target.history.push({ status: 'CANCELLED', reason: 'Annulée sur un autre poste' }); return json({ statusCode: 409 }, 409) }
      target.status = body.status; target.version++; target.history.push({ status: body.status, reason: body.reason })
      return json(detail(target))
    }
    const single = path.match(/^\/api\/orders\/([^/]+)$/)
    if (single && request.method() === 'GET') { state.detailCalls++; return json(detail(state.orders.find(o => o.id === single[1])!)) }
    const close = path.match(/^\/api\/visits\/([^/]+)\/close$/)
    if (close && request.method() === 'POST') {
      state.closes.push(close[1]!)
      if (state.closeStatus) return json({ statusCode: state.closeStatus }, state.closeStatus)
      state.visitTwoOpen = false
      return json({ id: close[1], tableId: uid(2), closedAt: new Date().toISOString() })
    }
    return json({ message: 'Route non prévue dans le test isolé.' }, 404)
  })
  // Client-side navigation keeps the mocks in charge; no server-side session is impersonated.
  await page.goto('/connexion')
  await page.getByLabel('Adresse e-mail').fill('browser-only@example.test')
  await page.getByLabel('Mot de passe').fill('browser-only-not-a-real-password')
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click()
  await page.getByRole('link', { name: 'Administration' }).click()
  await page.getByRole('link', { name: 'Tableau des commandes' }).click()
  await expect(page).toHaveURL(/\/admin\/commandes$/)
  await expect(page.locator('.order-row')).toHaveCount(3)
  return state
}
const row = (page: Page, text: string) => page.locator('.order-row').filter({ hasText: text })

test('admin dashboard lists tables and orders and advances a status once', async ({ page }) => {
  const state = await setup(page)
  await expect(page.getByText('1 table(s) à vérifier')).toBeVisible()
  await expect(page.locator('.admin-table').filter({ hasText: 'Table 3' })).toContainText('Indisponible')
  await row(page, 'Envoyée').click()
  await expect(page.getByRole('heading', { name: 'Détail de la commande' })).toBeFocused()
  await expect(page.locator('.order-detail')).toContainText('2 × Boisson de test · Volume de test')
  await page.getByRole('button', { name: 'Commencer la préparation' }).dblclick()
  await expect(page.locator('.order-detail .order-status')).toContainText('En préparation')
  await expect(page.getByRole('button', { name: 'Marquer comme prête' })).toBeVisible()
  expect(state.transitions).toEqual([{ id: uid(101), body: { status: 'PREPARING', expectedVersion: 1 } }])
  await expect(row(page, 'En préparation')).toHaveCount(1)
})

test('cancellation needs a readable reason before anything is sent', async ({ page }) => {
  const state = await setup(page)
  await row(page, 'Prête').click()
  await page.getByRole('button', { name: 'Annuler la commande' }).click()
  const reason = page.getByLabel('Motif d’annulation')
  await expect(reason).toBeFocused()
  await reason.fill('​ ‍')
  await page.getByRole('button', { name: 'Confirmer l’annulation' }).click()
  await expect(page.getByText('Saisissez un motif lisible de 1 à 500 caractères.')).toBeVisible()
  expect(state.transitions).toHaveLength(0)
  await reason.fill('Client parti avant le service')
  await page.getByRole('button', { name: 'Confirmer l’annulation' }).click()
  await expect(page.locator('.order-detail .order-status')).toContainText('Annulée')
  await expect(page.locator('.order-detail')).toContainText('Motif : Client parti avant le service')
  await expect(page.getByText('Statut final : aucune action possible.')).toBeVisible()
  expect(state.transitions).toEqual([{ id: uid(102), body: { status: 'CANCELLED', expectedVersion: 2, reason: 'Client parti avant le service' } }])
})

test('a version conflict reloads the order and never repeats the change', async ({ page }) => {
  const state = await setup(page)
  await row(page, 'Envoyée').click()
  state.concurrentChange = true
  await page.getByRole('button', { name: 'Commencer la préparation' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'La commande a été modifiée. Vérifiez son état.' })).toBeVisible()
  await expect(page.locator('.order-detail .order-status')).toContainText('Annulée')
  await expect(page.locator('.order-detail')).toContainText('Motif : Annulée sur un autre poste')
  await page.waitForTimeout(3500)
  expect(state.transitions).toHaveLength(1)
})

test('an unknown transition outcome is re-read, not retried', async ({ page }) => {
  const state = await setup(page)
  await row(page, 'Envoyée').click()
  state.transitionStatus = 503
  await page.getByRole('button', { name: 'Commencer la préparation' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Résultat inconnu.' })).toBeVisible()
  await expect(page.locator('.order-detail .order-status')).toContainText('Envoyée')
  await page.waitForTimeout(3500)
  expect(state.transitions).toHaveLength(1)
  expect(state.detailCalls).toBeGreaterThanOrEqual(2)
})

test('closing a visit asks for confirmation and reports a server refusal', async ({ page }) => {
  const state = await setup(page)
  state.closeStatus = 409
  await page.getByRole('button', { name: 'Fermer la visite — Table 1' }).click()
  await expect(page.getByRole('heading', { name: 'Fermer la visite de Table 1 ?' })).toBeVisible()
  expect(state.closes).toHaveLength(0)
  await page.getByRole('button', { name: 'Confirmer la fermeture' }).click()
  await expect(page.getByRole('alert').filter({ hasText: 'Fermeture impossible pour Table 1' })).toBeVisible()
  state.closeStatus = 0
  await page.getByRole('button', { name: 'Fermer la visite — Table 1' }).click()
  await page.getByRole('button', { name: 'Confirmer la fermeture' }).click()
  await expect(page.getByText('Visite fermée : Table 1.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Fermer la visite — Table 1' })).toHaveCount(0)
  expect(state.closes).toEqual([uid(20), uid(20)])
})

test('status and table filters narrow the list', async ({ page }) => {
  const state = await setup(page)
  await page.getByLabel('Statut').selectOption('READY')
  await expect(page.locator('.order-row')).toHaveCount(1)
  expect(state.listQueries.at(-1)).toContain('status=READY')
  await page.getByLabel('Statut').selectOption('')
  await expect(page.locator('.order-row')).toHaveCount(3)
  await page.getByRole('button', { name: 'Voir les commandes — Table 2' }).click()
  await expect(page.locator('.order-row')).toHaveCount(1)
  await expect(page.getByRole('heading', { name: 'Commandes — Table 2' })).toBeVisible()
})

test('an expired session stops actions and offers to sign in again', async ({ page }) => {
  const state = await setup(page)
  await row(page, 'Envoyée').click()
  state.overviewStatus = 401
  await expect(page.getByRole('link', { name: 'Se reconnecter' })).toBeVisible({ timeout: 10000 })
  await expect(page.getByRole('button', { name: 'Commencer la préparation' })).toBeDisabled()
  expect(state.transitions).toHaveLength(0)
})

for (const width of [320, 390, 1280]) test(`admin dashboard fits a ${width}px screen`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 })
  await setup(page)
  await row(page, 'Prête').click()
  await page.getByRole('button', { name: 'Annuler la commande' }).click()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  for (const button of await page.locator('.admin-orders button:visible').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await page.screenshot({ path: info.outputPath(`admin-dashboard-${width}.png`), fullPage: true })
})
