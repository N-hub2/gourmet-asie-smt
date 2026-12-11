import { test, expect } from '@playwright/test'
import { floorPlan } from '../../shared/restaurant/floor-plan'

// Isolated: every API call is intercepted, nothing reaches PostgreSQL.
for (const role of ['WAITER', 'ADMIN'] as const) for (const width of [320, 1280]) test(`zones de la salle : ${role}, ${width}px`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 })
  const uid = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, '0')}`
  const now = new Date().toISOString()
  const tables = floorPlan.map((row, i) => ({ tableId: uid(i + 100), tableName: row.name, active: true, visitId: row.name === 'D6' ? uid(1) : null, openedAt: row.name === 'D6' ? now : null, effectiveOrderCount: 0, totalCents: 0, displayStatus: row.name === 'D6' ? 'À vérifier' : 'Libre', needsReview: row.name === 'D6' }))
    .sort((a, b) => a.tableName.localeCompare(b.tableName)) // the server sorts by name: A1, A10, A11, …
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname
    const body = path.startsWith('/api/auth/') ? { id: uid(2), email: 'browser-only@example.test', role }
      : path === '/api/table-overview' ? { serverNow: now, alertAfterSeconds: 120, tables }
      : path === '/api/admin/orders' ? { serverNow: now, orders: [], page: { limit: 50, hasMore: false, nextCursor: null } } : []
    return route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) })
  })
  await page.goto('/connexion')
  await page.getByLabel('Adresse e-mail').fill('browser-only@example.test')
  await page.getByLabel('Mot de passe').fill('browser-only-not-a-real-password')
  await page.getByRole('button', { name: 'Se connecter', exact: true }).click()
  if (role === 'ADMIN') {
    await page.getByRole('link', { name: 'Administration' }).click()
    await page.getByRole('link', { name: 'Tableau des commandes' }).click()
  }
  const names = page.locator('.table-card-top strong')
  await expect(names).toHaveText(floorPlan.map(row => row.name))
  await page.screenshot({ path: info.outputPath('toutes.png'), fullPage: true })
  if (role === 'ADMIN') {
    await page.getByRole('button', { name: 'Voir les commandes — A1', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Commandes — A1' })).toBeInViewport()
    await page.getByRole('button', { name: 'Retirer le filtre' }).click()
  }
  await page.getByRole('button', { name: 'Zone B', exact: true }).click()
  await expect(names).toHaveText(['B1', 'B2', 'B3', 'B4', 'B5', 'B6'])
  await expect(page.locator('.table-card').first()).toContainText(role === 'ADMIN' ? '6 places max. · banquette et chaises' : '6 places')
  // An alert in a hidden zone stays visible.
  await expect(page.getByRole('button', { name: /^Zone D ?, 1 table\(s\) à vérifier$/ })).toContainText('⚠ 1')
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  for (const button of await page.locator('.zone-filter button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  await page.screenshot({ path: info.outputPath('zone-b.png'), fullPage: true })
})
