import { test, expect, type Page } from '@playwright/test'
import type { TableOverview } from '../../shared/types/management-read'
import type { Drink } from '../../app/lib/waiter-orders'
const PENDING_KEY = 'gourmet-asie:pending-order:v1'

const uid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`
async function setup(page: Page, options: { race?: boolean; priceChange?: boolean; timeout?: boolean; conflict?: boolean; catalog?: Drink[] } = {}) {
  const state = { actorId: uid(1), meStatus: 200, price: 123, overviewCalls: 0, openCalls: 0, logoutCalls: 0, holdLogout: false, holdOrder: false, postStatus: 0, loggedOut: false, releaseLogout: () => {}, releaseOrder: () => {}, posts: [] as Array<{ key: string; body: { items: Array<{ variantId: string; quantity: number; expectedPriceCents: number; notes?: Array<{ text: string; quantity: number }> }> }; path: string }>, opened: false }
  const rows: TableOverview['tables'] = [
    { tableId: uid(2), tableName: 'Table 1', active: true, visitId: null, openedAt: null, effectiveOrderCount: 0, totalCents: 0, displayStatus: 'Libre', needsReview: false },
    { tableId: uid(3), tableName: 'Table 2', active: true, visitId: uid(30), openedAt: new Date().toISOString(), effectiveOrderCount: 1, totalCents: 123, displayStatus: 'Occupée', needsReview: false },
    { tableId: uid(4), tableName: 'Table 3', active: true, visitId: uid(40), openedAt: new Date(Date.now() - 180000).toISOString(), effectiveOrderCount: 0, totalCents: 0, displayStatus: 'À vérifier', needsReview: true },
    { tableId: uid(5), tableName: 'Table 4', active: false, visitId: null, openedAt: null, effectiveOrderCount: 0, totalCents: 0, displayStatus: 'Libre', needsReview: false },
  ]
  await page.route('**/api/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname
    const json = (body: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body), headers: { 'cache-control': 'no-store' } })
    if (path === '/api/auth/login') { state.loggedOut = false; return json({ id: state.actorId, email: 'browser-only@example.test', role: 'WAITER' }) }
    if (path === '/api/auth/me') return json({ id: state.actorId, email: 'browser-only@example.test', role: 'WAITER' }, state.loggedOut ? 401 : state.meStatus)
    if (path === '/api/auth/logout') {
      state.logoutCalls++
      if (state.holdLogout) await new Promise<void>(resolve => { state.releaseLogout = () => resolve() })
      state.loggedOut = true
      return json({ ok: true })
    }
    if (path === '/api/table-overview') {
      state.overviewCalls++
      return json({ serverNow: new Date().toISOString(), alertAfterSeconds: 120, tables: rows.map(t => t.tableId === uid(2) && state.opened ? { ...t, visitId: uid(20), displayStatus: 'Occupée' } : t) })
    }
    if (path === '/api/catalog') return json(options.catalog ?? [{ categoryId: uid(6), categoryName: 'Catégorie fictive', productId: uid(7), productName: 'Boisson de test', variantId: uid(8), variantName: 'Volume de test', priceCents: state.price }])
    if (path === `/api/tables/${uid(2)}/visits`) {
      state.openCalls++; state.opened = true
      return options.race ? json({ statusCode: 409, message: 'Cette table possède déjà une visite ouverte.' }, 409) : json({ id: uid(20) })
    }
    if (path.match(/\/api\/visits\/[^/]+\/orders$/) && request.method() === 'POST') {
      const body = request.postDataJSON()
      state.posts.push({ key: request.headers()['idempotency-key']!, body, path })
      if (options.timeout && state.posts.length === 1) return route.abort('timedout')
      if (state.postStatus) return json({ statusCode: state.postStatus }, state.postStatus)
      if (options.conflict) return json({ statusCode: 409, message: 'Cette visite est fermée.' }, 409)
      if (options.priceChange && state.posts.length === 1) { state.price = 456; return json({ statusCode: 409, data: { code: 'PRICE_CHANGED' } }, 409) }
      const reply = { replayed: !!options.timeout, order: { id: uid(9), visitId: path.split('/')[3], createdBy: state.actorId, status: 'SUBMITTED', totalCents: body.items.reduce((n: number, line: { quantity: number }) => n + line.quantity * state.price, 0), items: body.items.map((line: { variantId: string; quantity: number }) => ({ id: uid(10), variantId: line.variantId, productName: 'Boisson de test', variantName: 'Volume de test', quantity: line.quantity, unitPriceCents: state.price })) } }
      if (state.holdOrder) await new Promise<void>(resolve => { state.releaseOrder = () => resolve() })
      return json(reply)
    }
    // Every API is intercepted. An unexpected request can never reach PostgreSQL.
    return json({ message: 'Route non prévue dans le test isolé.' }, 404)
  })
  await signIn(page)
  return state
}
async function signIn(page: Page) {
  // Client navigation permits HTTP mocks without impersonating a server-side session.
  await page.goto('/connexion')
  await page.getByLabel('Adresse e-mail').fill('browser-only@example.test')
  await page.getByLabel('Mot de passe').fill('browser-only-not-a-real-password')
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Choisir une table' })).toBeVisible().catch(async () => {
    await expect(page.getByRole('heading', { name: /Envoi à vérifier/ })).toBeVisible()
  })
}
async function chooseAndReview(page: Page, tableName = 'Table 2 — Occupée') {
  await page.getByRole('button', { name: tableName, exact: true }).click()
  await page.getByRole('button', { name: 'Ajouter une unité : Boisson de test, Volume de test', exact: true }).click()
  await page.getByRole('button', { name: 'Vérifier la commande', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Vérifier avant l’envoi' })).toBeVisible()
  await expect(page.locator('.ordering-section .eyebrow').first()).toBeInViewport()
}

test('mobile tables, inactive state, cart, confirmation and server receipt', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 740 })
  const state = await setup(page)
  await expect(page.getByRole('button', { name: 'Table 4 — Indisponible', exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Table 3 — À vérifier', exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Administration', exact: true })).toHaveCount(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('waiter-tables-mobile.png'), fullPage: true })
  await chooseAndReview(page)
  expect(state.posts).toHaveLength(0)
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('waiter-confirm-mobile.png'), fullPage: true })
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Commande enregistrée', exact: true })).toBeVisible()
  await expect(page.getByText(uid(9), { exact: true })).toBeVisible()
  expect(state.posts).toHaveLength(1)
  expect(state.posts[0]!.body.items).toEqual([{ variantId: uid(8), quantity: 1, expectedPriceCents: 123 }])
  await expect.poll(() => page.evaluate(key => sessionStorage.getItem(key), PENDING_KEY)).toBeNull()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('waiter-receipt-mobile.png'), fullPage: true })
})
test('opening race reuses the visit after 409 and does not repeat the POST', async ({ page }) => {
  const state = await setup(page, { race: true })
  await chooseAndReview(page, 'Table 1 — Libre')
  await expect(page.getByText(/La visite a été ouverte par un collègue/)).toBeVisible()
  expect(state.openCalls).toBe(1)
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Commande enregistrée', exact: true })).toBeVisible()
  expect(state.posts[0]!.path).toBe(`/api/visits/${uid(20)}/orders`)
})
test('timeout preserves key and payload across navigation, then replays once', async ({ page }) => {
  const state = await setup(page, { timeout: true })
  await chooseAndReview(page)
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
  await expect(page.getByRole('heading', { name: /Envoi à vérifier/ })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Commande enregistrée', exact: true })).toHaveCount(0)
  const stored = await page.evaluate(key => sessionStorage.getItem(key), PENDING_KEY)
  expect(stored).not.toMatch(/password|token|cookie|email/i)
  await signIn(page)
  await page.getByRole('button', { name: 'Vérifier l’envoi', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Commande enregistrée', exact: true })).toBeVisible()
  expect(state.posts).toHaveLength(2)
  expect(state.posts[0]).toEqual(state.posts[1])
})
test('changed price needs explicit confirmation before a new key is used', async ({ page }) => {
  const state = await setup(page, { priceChange: true })
  await chooseAndReview(page)
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
  const confirm = page.getByRole('button', { name: 'Confirmer les nouveaux prix', exact: true })
  await expect(confirm).toBeVisible()
  await expect(page.getByText(/Ancien prix :/)).toContainText('1,23')
  await expect(page.getByText(/Ancien prix :/)).toContainText('4,56')
  expect(state.posts).toHaveLength(1)
  await expect(confirm).toBeDisabled()
  await page.getByRole('checkbox', { name: 'J’ai vérifié les nouveaux prix.' }).check()
  await confirm.click()
  await expect(page.getByRole('heading', { name: 'Commande enregistrée', exact: true })).toBeVisible()
  expect(state.posts).toHaveLength(2)
  expect(state.posts[1]!.key).not.toBe(state.posts[0]!.key)
  expect(state.posts[1]!.body.items[0]!.expectedPriceCents).toBe(456)
})
test('offline data is marked stale and selection resumes after reconnect', async ({ page, context }) => {
  const state = await setup(page), previous = state.overviewCalls
  await context.setOffline(true)
  await expect(page.getByText('⚠ Connexion interrompue', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Table 2 — Occupée', exact: true })).toBeDisabled()
  await expect(page.getByText(/Dernière mise à jour/)).toBeVisible()
  await context.setOffline(false)
  await expect(page.getByRole('button', { name: 'Table 2 — Occupée', exact: true })).toBeEnabled()
  expect(state.overviewCalls).toBeGreaterThan(previous)
  expect(state.posts).toHaveLength(0)
})
test('touch quantity control stops at 30 units', async ({ page }) => {
  await setup(page)
  await page.getByRole('button', { name: 'Table 2 — Occupée', exact: true }).click()
  const plus = page.getByRole('button', { name: 'Ajouter une unité : Boisson de test, Volume de test', exact: true })
  for (let n = 0; n < 30; n++) await plus.click()
  await expect(plus).toBeDisabled()
  await expect(page.getByLabel('Quantité : Boisson de test, Volume de test', { exact: true })).toHaveText('30')
})
test('a generic order conflict keeps the unresolved request and blocks a replacement', async ({ page }) => {
  const state = await setup(page, { conflict: true })
  await chooseAndReview(page)
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
  await expect(page.getByRole('heading', { name: /Envoi à vérifier/ })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Retour aux tables', exact: true })).toBeDisabled()
  await page.getByRole('button', { name: 'Vérifier l’envoi', exact: true }).click()
  await expect.poll(() => state.posts.length).toBe(2)
  expect(state.posts[0]).toEqual(state.posts[1])
})
test('a changed account cannot replay an unresolved request', async ({ page }) => {
  const state = await setup(page, { timeout: true })
  await chooseAndReview(page)
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
  await expect(page.getByRole('heading', { name: /Envoi à vérifier/ })).toBeVisible()
  state.actorId = uid(99)
  await signIn(page)
  await expect(page.getByText(/Le suivi local ne peut pas être utilisé avec ce compte/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Vérifier l’envoi', exact: true })).toHaveCount(0)
  expect(state.posts).toHaveLength(1)
})
test('expired authentication stops sending before preparing a new order', async ({ page }) => {
  const state = await setup(page)
  await chooseAndReview(page)
  state.meStatus = 401
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Se reconnecter avec le même compte', exact: true })).toBeVisible()
  expect(state.posts).toHaveLength(0)
  expect(await page.evaluate(key => sessionStorage.getItem(key), PENDING_KEY)).toBeNull()
})
test('desktop catalogue stays responsive and a double tap sends once', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 900 })
  const state = await setup(page)
  await page.getByRole('button', { name: 'Table 2 — Occupée', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Choisir les boissons', exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath('waiter-catalog-desktop.png'), fullPage: true })
  await page.getByRole('button', { name: 'Ajouter une unité : Boisson de test, Volume de test', exact: true }).click()
  await page.getByRole('button', { name: 'Vérifier la commande', exact: true }).click()
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).evaluate(element => { (element as HTMLButtonElement).click(); (element as HTMLButtonElement).click() })
  await expect(page.getByRole('heading', { name: 'Commande enregistrée', exact: true })).toBeVisible()
  expect(state.posts).toHaveLength(1)
})
test('regression: logout-first prevents starting an order', async ({ page }) => {
  const state = await setup(page)
  await chooseAndReview(page); state.holdLogout = true
  await page.getByRole('button', { name: 'Se déconnecter', exact: true }).click()
  await expect.poll(() => state.logoutCalls).toBe(1)
  try {
    await expect(page.getByRole('button', { name: 'Envoyer la commande', exact: true })).toBeDisabled()
    expect(state.posts).toHaveLength(0)
  } finally { state.releaseLogout() }
})
test('regression: order-first logout keeps tracking across the late reply and same-user login', async ({ page }) => {
  const state = await setup(page)
  await chooseAndReview(page); state.holdOrder = true
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
  await expect.poll(() => state.posts.length).toBe(1)
  const original = await page.evaluate(key => sessionStorage.getItem(key), PENDING_KEY)
  try {
    await expect(page.getByRole('button', { name: 'Se déconnecter', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: 'Se déconnecter', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Connexion du personnel', exact: true })).toBeVisible()
  } finally { state.releaseOrder() }
  expect(await page.evaluate(key => sessionStorage.getItem(key), PENDING_KEY)).toBe(original)
  state.holdOrder = false
  await signIn(page)
  await page.getByRole('button', { name: 'Vérifier l’envoi', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Commande enregistrée', exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(key => sessionStorage.getItem(key), PENDING_KEY)).toBeNull()
  expect(state.posts).toHaveLength(2); expect(state.posts[0]).toEqual(state.posts[1])
})

for (const status of [401, 403]) {
  test(`POST ${status} preserves intent and requires explicit authorization recovery`, async ({ page }) => {
    const state = await setup(page)
    await chooseAndReview(page); state.postStatus = status
    await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
    const verify = page.getByRole('button', { name: 'Vérifier l’envoi', exact: true })
    await expect(verify).toBeDisabled()
    const original = await page.evaluate(key => sessionStorage.getItem(key), PENDING_KEY)
    expect(original).not.toBeNull(); expect(state.posts).toHaveLength(1)
    if (status === 401) {
      await expect(page.getByRole('link', { name: 'Se reconnecter avec le même compte' })).toBeVisible()
      state.postStatus = 0; await signIn(page)
    } else {
      await expect(page.getByRole('alert')).toContainText('Autorisation refusée')
      state.postStatus = 0
      await page.getByRole('button', { name: 'Vérifier mes droits', exact: true }).click()
      await expect(verify).toBeEnabled()
      expect(state.posts).toHaveLength(1)
    }
    expect(await page.evaluate(key => sessionStorage.getItem(key), PENDING_KEY)).toBe(original)
    await verify.click()
    await expect(page.getByRole('heading', { name: 'Commande enregistrée', exact: true })).toBeVisible()
    expect(state.posts).toHaveLength(2); expect(state.posts[0]).toEqual(state.posts[1])
  })
}

test('logout timeout is bounded and preserves unresolved tracking', async ({ page }) => {
  const state = await setup(page, { timeout: true })
  await chooseAndReview(page)
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
  await expect(page.getByRole('heading', { name: /Envoi à vérifier/ })).toBeVisible()
  const original = await page.evaluate(key => sessionStorage.getItem(key), PENDING_KEY)
  await page.clock.install(); state.holdLogout = true
  await page.getByRole('button', { name: 'Se déconnecter', exact: true }).click()
  await expect.poll(() => state.logoutCalls).toBe(1)
  try {
    await page.clock.fastForward(11000)
    await expect(page.getByRole('alert')).toContainText('Déconnexion non confirmée')
    await expect(page.getByRole('link', { name: 'Se reconnecter avec le même compte' })).toBeVisible()
    expect(await page.evaluate(key => sessionStorage.getItem(key), PENDING_KEY)).toBe(original)
    expect(state.posts).toHaveLength(1)
  } finally { state.releaseLogout() }
})

test('late order response after identity change cannot display or erase another account tracking', async ({ page }) => {
  const state = await setup(page)
  await chooseAndReview(page); state.holdOrder = true
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
  await expect.poll(() => state.posts.length).toBe(1)
  const original = await page.evaluate(key => sessionStorage.getItem(key), PENDING_KEY)
  state.actorId = uid(99); state.releaseOrder()
  await expect(page.getByRole('link', { name: 'Se reconnecter avec le même compte' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Commande enregistrée', exact: true })).toHaveCount(0)
  expect(await page.evaluate(key => sessionStorage.getItem(key), PENDING_KEY)).toBe(original)
  await signIn(page)
  await expect(page.getByText(/Le suivi local ne peut pas être utilisé avec ce compte/)).toBeVisible()
  expect(state.posts).toHaveLength(1)
})

test('polling rejects delayed pre-reconnect response and stops on navigation', async ({ page }) => {
  const state = await setup(page)
  let release!: () => void, held = false, calls = 0
  await page.route('**/api/table-overview', async route => {
    calls++
    const old = calls === 1
    if (old) { held = true; await new Promise<void>(resolve => { release = resolve }) }
    await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ serverNow: old ? '2020-01-01T00:00:00.000Z' : '2026-11-01T12:00:00.000Z', alertAfterSeconds: 120, tables: [{ tableId: uid(2), tableName: old ? 'Ancienne génération' : 'Nouvelle génération', active: true, visitId: null, openedAt: null, effectiveOrderCount: 0, totalCents: 0, displayStatus: 'Libre', needsReview: false }] }) }).catch(() => {})
  })
  await page.getByRole('button', { name: 'Actualiser', exact: true }).click()
  await expect.poll(() => held).toBe(true)
  await page.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')) })
  release()
  await expect(page.getByRole('button', { name: 'Nouvelle génération — Libre', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Ancienne génération — Libre', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: 'Se déconnecter', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Connexion du personnel', exact: true })).toBeVisible()
  const before = calls
  await page.clock.install(); await page.clock.fastForward(30000)
  expect(calls).toBe(before); expect(state.posts).toHaveLength(0)
})

for (const width of [320, 390, 1280]) {
  test(`visual and keyboard review at ${width}px`, async ({ page, context }, testInfo) => {
    await page.setViewportSize({ width, height: width === 1280 ? 900 : 844 })
    const state = await setup(page, { priceChange: true })
    const screenshot = async (name: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
      await page.screenshot({ path: testInfo.outputPath(`${width}-${name}.png`), fullPage: true })
    }
    const inactive = page.getByRole('button', { name: 'Table 4 — Indisponible', exact: true })
    await expect(inactive.locator('.status-label')).toHaveText('Indisponible')
    await expect(inactive).not.toHaveClass(/table-free/)
    expect(await page.locator('.connection-strip time').evaluate(e => !!e.closest('[aria-live], [role="status"]'))).toBe(false)
    await screenshot('tables')
    await context.setOffline(true)
    await expect(page.getByText('⚠ Connexion interrompue', { exact: true })).toBeVisible(); await screenshot('offline')
    await context.setOffline(false)
    await expect(page.getByRole('button', { name: 'Table 2 — Occupée', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: 'Table 2 — Occupée', exact: true }).click(); await screenshot('catalogue')
    await page.getByRole('button', { name: 'Ajouter une unité : Boisson de test, Volume de test', exact: true }).click()
    const remove = page.getByRole('button', { name: 'Retirer Boisson de test', exact: true })
    const box = await remove.boundingBox(); expect(box!.width).toBeGreaterThanOrEqual(44); expect(box!.height).toBeGreaterThanOrEqual(44)
    await screenshot('panier')
    await page.getByRole('button', { name: 'Vérifier la commande', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Vérifier avant l’envoi', exact: true })).toBeFocused()
    await screenshot('confirmation')
    await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
    await expect(page.locator('.price-summary')).toBeFocused()
    const summary = await page.locator('.price-summary').boundingBox()
    expect(summary!.y).toBeGreaterThanOrEqual(0); expect(summary!.y + summary!.height).toBeLessThan(650)
    await expect(page.getByRole('button', { name: 'Confirmer les nouveaux prix', exact: true })).toBeDisabled()
    await screenshot('prix-modifie')
    await page.screenshot({ path: testInfo.outputPath(`${width}-prix-modifie-viewport.png`) })
    await page.keyboard.press('Tab')
    await expect(page.getByRole('checkbox', { name: 'J’ai vérifié les nouveaux prix.' })).toBeFocused()
    await page.keyboard.press('Space')
    await page.getByRole('button', { name: 'Confirmer les nouveaux prix', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Commande enregistrée', exact: true })).toBeVisible()
    await expect.poll(() => page.evaluate(key => sessionStorage.getItem(key), PENDING_KEY)).toBeNull()
    await screenshot('recu'); expect(state.posts).toHaveLength(2)
    await expect(page.getByText('Le prix a changé. Vérifiez les nouveaux prix avant de confirmer à nouveau.', { exact: true })).toHaveCount(0)
  })
}

test('cash-register tabs and keys: order, choices, quantities and search on a narrow phone', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 740 })
  const drink = (n: number, category: number, categoryName: string, productName: string, variantName: string, priceCents: number): Drink => ({ categoryId: uid(category), categoryName, productId: uid(n), productName, variantId: uid(n + 100), variantName, priceCents })
  const state = await setup(page, { catalog: [
    drink(50, 60, 'Bières', 'Leffe', '25 cl', 490),
    drink(51, 61, 'Boissons', 'Coca-Cola', '33 cl', 420), drink(52, 61, 'Boissons', 'Coca-Cola Zero', '33 cl', 420), drink(53, 61, 'Boissons', 'Perrier', '33 cl', 420),
    ...['Vins', 'Apéritifs', 'Digestifs', 'Boissons chaudes', 'Menu enfant (boisson incluse)'].map((name, i) => drink(54 + i, 62 + i, name, `Essai ${i}`, 'x', 0)),
  ] })
  await page.getByRole('button', { name: 'Table 2 — Occupée', exact: true }).click()
  const tabs = page.getByRole('group', { name: 'Catégories' }).getByRole('button')
  await expect(tabs).toHaveText(['Boissons', 'Vins', 'Apéritifs', 'Digestifs', 'Boissons chaudes', 'Bières', 'Boisson enfant', '🔍'])
  await expect(tabs.first()).toHaveAttribute('aria-pressed', 'true')

  const perrier = page.getByRole('button', { name: 'Ajouter une unité : Perrier, 33 cl', exact: true })
  await perrier.click(); await perrier.click()
  await page.getByRole('button', { name: 'Retirer une unité : Perrier, 33 cl', exact: true }).click()
  await expect(page.getByLabel('Quantité : Perrier, 33 cl', { exact: true })).toHaveText('1')

  await page.getByRole('button', { name: /^Coca, Light ou Zero/ }).click()
  const choices = page.getByRole('dialog', { name: 'Coca, Light ou Zero' })
  await page.screenshot({ path: testInfo.outputPath('order-choices.png') })
  await choices.getByRole('button', { name: 'Ajouter une unité : Coca-Cola Zero, 33 cl', exact: true }).click()
  await expect(choices).toBeHidden()
  await page.getByRole('button', { name: 'Augmenter : Coca-Cola Zero, 33 cl', exact: true }).click()
  await expect(page.getByLabel('Quantité : Coca-Cola Zero, 33 cl', { exact: true })).toHaveText('2')
  // Everything fits in one screen, without scrolling the page.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.documentElement.scrollHeight <= innerHeight)).toBe(true)
  await expect(page.getByRole('button', { name: 'Vérifier la commande', exact: true })).toBeInViewport({ ratio: 1 })
  await page.screenshot({ path: testInfo.outputPath('order-screen.png') })

  await tabs.filter({ hasText: 'Bières' }).click()
  await expect(perrier).toHaveCount(0)
  await page.getByRole('button', { name: 'Rechercher', exact: true }).click()
  await page.getByLabel('Rechercher une boisson').fill('cola')
  await expect(page.getByRole('button', { name: /^Ajouter une unité : Coca-Cola/ })).toHaveCount(2)
  await tabs.filter({ hasText: 'Bières' }).click()
  await page.getByRole('button', { name: 'Ajouter une unité : Leffe, 25 cl', exact: true }).click()

  await page.getByRole('button', { name: 'Vérifier la commande', exact: true }).click()
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
  await expect.poll(() => state.posts.length).toBe(1)
  expect(state.posts[0]!.body.items.map(item => [item.variantId, item.quantity]).sort()).toEqual([[uid(150), 1], [uid(152), 2], [uid(153), 1]])
})

test('formulas come first, and a child formula asks for its free drink', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const drink = (n: number, category: number, categoryName: string, productName: string, variantName: string, priceCents: number): Drink => ({ categoryId: uid(category), categoryName, productId: uid(n), productName, variantId: uid(n + 100), variantName, priceCents })
  const state = await setup(page, { catalog: [
    drink(50, 60, 'Boissons', 'Sprite', '25 cl', 420),
    drink(51, 61, 'Menu', 'Adulte M', 'Midi', 1690),
    drink(52, 61, 'Menu', 'E -1,20 M', 'Midi', 590),
    drink(53, 62, 'Menu enfant (boisson incluse)', 'Capri-Sun (menu enfant)', 'Inclus · tous les enfants', 0),
    drink(54, 62, 'Menu enfant (boisson incluse)', 'Fanta (menu enfant)', 'Inclus · enfant de 1 m 21 à 1 m 40', 0),
  ] })
  await page.getByRole('button', { name: 'Table 2 — Occupée', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toHaveAttribute('aria-pressed', 'true')
  const dialog = page.getByRole('dialog', { name: 'Boisson de l’enfant — E -1,20 M' })
  await page.getByRole('button', { name: 'Ajouter une unité : Adulte M, Midi', exact: true }).click()
  await expect(dialog).toBeHidden()
  const child = page.getByRole('button', { name: 'Ajouter une unité : E -1,20 M, Midi', exact: true })
  await child.click()
  await expect(dialog.getByRole('button', { name: /^Ajouter une unité/ })).toHaveCount(1)
  await page.screenshot({ path: testInfo.outputPath('child-drink.png') })
  await dialog.getByRole('button', { name: /Capri-Sun/ }).click()
  await expect(dialog).toBeHidden()
  await expect(page.locator('.line-child')).toHaveText(/Enfant 1 :\s*Capri-Sun\s*Gratuit/)
  await child.click()
  await dialog.getByRole('button', { name: 'Sans boisson', exact: true }).click()
  await expect(dialog).toBeHidden()
  await page.getByRole('button', { name: 'Vérifier la commande', exact: true }).click()
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
  await expect.poll(() => state.posts.length).toBe(1)
  expect(state.posts[0]!.body.items.map(item => [item.variantId, item.quantity]).sort()).toEqual([[uid(151), 1], [uid(152), 2], [uid(153), 1]])
})

test('each child keeps its own drink, duplicates included, up to the customer recap', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const drink = (n: number, category: number, categoryName: string, productName: string, variantName: string, priceCents: number): Drink => ({ categoryId: uid(category), categoryName, productId: uid(n), productName, variantId: uid(n + 100), variantName, priceCents })
  const state = await setup(page, { catalog: [
    drink(51, 61, 'Menu', 'E -1,40 M', 'Midi', 1290), drink(52, 61, 'Menu', 'E -1,40 S', 'Soir et week-end', 1590),
    drink(53, 62, 'Menu enfant (boisson incluse)', 'Ice Tea (menu enfant)', 'Inclus · enfant de 1 m 21 à 1 m 40', 0),
    drink(54, 62, 'Menu enfant (boisson incluse)', 'Fanta (menu enfant)', 'Inclus · enfant de 1 m 21 à 1 m 40', 0),
    drink(55, 63, 'Boissons', 'Sprite', '25 cl', 420),
  ] })
  await page.getByRole('button', { name: 'Table 2 — Occupée', exact: true }).click()
  const dialog = page.getByRole('dialog')
  const child = async (name: string, choice: RegExp) => {
    await page.getByRole('button', { name: `Ajouter une unité : ${name}`, exact: true }).click()
    await dialog.getByRole('button', { name: choice }).click()
    await expect(dialog).toBeHidden()
  }
  const midi = page.getByRole('list', { name: 'Boissons : E -1,40 M' }).getByRole('listitem'), soir = page.getByRole('list', { name: 'Boissons : E -1,40 S' }).getByRole('listitem')
  await child('E -1,40 M, Midi', /Ice Tea/)
  await child('E -1,40 S, Soir et week-end', /Ice Tea/)
  await child('E -1,40 M, Midi', /Ice Tea/) // same drink again, after another menu
  await child('E -1,40 M, Midi', /Fanta/)
  await expect(midi).toHaveText([/Enfant 1 :\s*Ice Tea/, /Enfant 2 :\s*Ice Tea/, /Enfant 3 :\s*Fanta/])
  await expect(soir).toHaveText([/Enfant 1 :\s*Ice Tea/])
  // One child changes their mind; the other children keep their drinks.
  await page.getByRole('button', { name: 'Retirer la boisson : E -1,40 M, enfant 1', exact: true }).click()
  await expect(soir).toHaveText([/Ice Tea/])
  await page.getByRole('button', { name: 'Choisir la boisson : E -1,40 M, enfant 3', exact: true }).click()
  await dialog.getByRole('button', { name: /Fanta/ }).click()
  await expect(midi).toHaveText([/Ice Tea/, /Fanta/, /Fanta/])
  // A child leaves: the menu and its drink go together.
  await page.getByRole('button', { name: 'Retirer une unité : E -1,40 M, Midi', exact: true }).click()
  await expect(midi).toHaveText([/Ice Tea/, /Fanta/])
  await page.getByRole('group', { name: 'Catégories' }).getByRole('button', { name: 'Boissons', exact: true }).click()
  await page.getByRole('button', { name: 'Ajouter une unité : Sprite, 25 cl', exact: true }).click()
  await expect(page.locator('.lines-title')).toHaveText([/Menus\s*3 boissons enfant\s*3/, /Boisson\s*1/])
  await page.screenshot({ path: testInfo.outputPath('children.png') })
  await page.getByRole('button', { name: 'Vérifier la commande', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'À confirmer avec le client' })).toBeVisible()
  await expect(midi).toHaveText([/Ice Tea/, /Fanta/]); await expect(soir).toHaveText([/Ice Tea/])
  await page.screenshot({ path: testInfo.outputPath('children-recap.png'), fullPage: true })
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
  await expect.poll(() => state.posts.length).toBe(1)
  expect(state.posts[0]!.body.items.map(item => [item.variantId, item.quantity]).sort()).toEqual([[uid(151), 2], [uid(152), 1], [uid(153), 2], [uid(154), 1], [uid(155), 1]])
})

test('each drink can carry ready-made and handwritten notes, up to the order sent', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const drink = (n: number, category: number, categoryName: string, productName: string, variantName: string, priceCents: number): Drink => ({ categoryId: uid(category), categoryName, productId: uid(n), productName, variantId: uid(n + 100), variantName, priceCents })
  const state = await setup(page, { catalog: [
    drink(51, 61, 'Menu', 'E -1,40 M', 'Midi', 1290),
    drink(53, 62, 'Menu enfant (boisson incluse)', 'Ice Tea (menu enfant)', 'Inclus · enfant de 1 m 21 à 1 m 40', 0),
    drink(55, 63, 'Boissons', 'Sprite', '25 cl', 420),
  ] })
  await page.getByRole('button', { name: 'Table 2 — Occupée', exact: true }).click()
  await page.getByRole('button', { name: 'Ajouter une unité : E -1,40 M, Midi', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: /Ice Tea/ }).click()
  await page.getByRole('group', { name: 'Catégories' }).getByRole('button', { name: 'Boissons', exact: true }).click()
  const add = page.getByRole('button', { name: 'Ajouter une unité : Sprite, 25 cl', exact: true })
  await add.click(); await add.click(); await add.click()
  // Menus have no note; every drink does.
  await expect(page.getByRole('button', { name: /^Note :/ })).toHaveCount(2)
  await page.getByRole('button', { name: 'Note : Sprite, 25 cl', exact: true }).click()
  await dialog.getByRole('button', { name: 'Une unité de moins' }).click()
  await dialog.getByRole('button', { name: 'Avec glaçons', exact: true }).click()
  await dialog.getByRole('button', { name: 'Sans glaçons', exact: true }).click()
  await expect(dialog.getByRole('button', { name: 'Avec glaçons', exact: true })).toHaveAttribute('aria-pressed', 'false')
  await dialog.getByRole('button', { name: 'Sirop menthe', exact: true }).click()
  await page.screenshot({ path: testInfo.outputPath('note-dialog.png') })
  await dialog.getByRole('button', { name: 'Enregistrer', exact: true }).click()
  await page.getByRole('button', { name: 'Note : Sprite, 25 cl', exact: true }).click()
  await dialog.getByLabel('Autre note').fill('avec une paille')
  await page.keyboard.press('Enter')
  const notes = page.getByRole('list', { name: 'Notes : Sprite, 25 cl' }).getByRole('listitem')
  await expect(notes).toHaveText([/2 × Sans glaçons · Sirop menthe/, /1 × avec une paille/])
  await page.getByRole('button', { name: 'Note : Ice Tea, E -1,40 M, enfant 1', exact: true }).click()
  await dialog.getByRole('button', { name: 'Sans glaçons', exact: true }).click()
  await dialog.getByRole('button', { name: 'Enregistrer', exact: true }).click()
  await expect(page.locator('.line-child')).toHaveText(/Ice Tea\s*Gratuit\s*Sans glaçons/)
  await page.screenshot({ path: testInfo.outputPath('notes.png') })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  // An existing note can be reopened and corrected.
  await notes.nth(0).getByRole('button', { name: /^Modifier la note/ }).click()
  await expect(dialog.getByRole('button', { name: 'Sirop menthe', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await dialog.getByRole('button', { name: 'Sirop menthe', exact: true }).click()
  await dialog.getByRole('button', { name: 'Enregistrer', exact: true }).click()
  await page.getByRole('button', { name: 'Vérifier la commande', exact: true }).click()
  await expect(notes).toHaveText([/2 × Sans glaçons/, /1 × avec une paille/])
  await page.screenshot({ path: testInfo.outputPath('notes-recap.png'), fullPage: true })
  await page.getByRole('button', { name: 'Envoyer la commande', exact: true }).click()
  await expect.poll(() => state.posts.length).toBe(1)
  expect(Object.fromEntries(state.posts[0]!.body.items.map(item => [item.variantId, item.notes]))).toEqual({ [uid(151)]: undefined, [uid(153)]: [{ text: 'Sans glaçons', quantity: 1 }], [uid(155)]: [{ text: 'Sans glaçons', quantity: 2 }, { text: 'avec une paille', quantity: 1 }] })
})
