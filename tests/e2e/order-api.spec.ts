import { test, expect } from '@playwright/test'
import { randomUUID } from 'node:crypto'

test('les nouvelles routes compilées exigent une session et conservent la limite du corps', async ({ request }) => {
  const id = randomUUID()
  const headers = { origin: 'http://localhost:3100' }
  for (const path of ['/api/catalog', '/api/visits', `/api/visits/${id}`, `/api/visits/${id}/orders`, `/api/orders/${id}`]) {
    expect((await request.get(path)).status()).toBe(401)
  }
  for (const path of [`/api/tables/${id}/visits`, `/api/visits/${id}/orders`, `/api/orders/${id}/transitions`, `/api/visits/${id}/close`]) {
    expect((await request.post(path, { headers, data: {} })).status()).toBe(401)
  }
  const large = await request.post(`/api/visits/${id}/orders`, { headers, data: { value: 'x'.repeat(20000) } })
  expect(large.status()).toBe(413)
})
