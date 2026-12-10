// Explicitly opt-in local integration runner. No migrations, DDL, cleanup or resets.
// Credentials are supplied as JSON on stdin by the Windows DPAPI launcher.
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { hashPassword } from '../../server/auth/password'
import * as schema from '../../server/database/schema'
import { submitOrder, openVisit, changeOrderStatus } from '../../server/services/orders'
import type { StaffSession } from '../../shared/types/auth'

const credentials = JSON.parse(readFileSync(0, 'utf8')) as { migration: string; runtime: string; bootstrap: string }
for (const [name, role] of [['migration', 'gourmet_asie_migrator'], ['runtime', 'gourmet_asie_app']] as const) {
  const u = new URL(credentials[name])
  if (u.hostname !== '127.0.0.1' || u.port !== '5432' || u.pathname !== '/gourmet_asie_dev' || u.username !== role) throw new Error('Target not approved')
}
const options = { max: 1, connect_timeout: 5, onnotice: () => {}, connection: { lock_timeout: 3000, statement_timeout: 10000 } }
const owner = postgres(credentials.migration, options)
const a = postgres(credentials.runtime, options), b = postgres(credentials.runtime, options)
const da = drizzle(a, { schema }), db = drizzle(b, { schema })
const cloneName = 'gourmet_asie_restore_verify_20261031_5d29a98b9b37'
const clone = postgres({ ...options, host: '127.0.0.1', port: 5432, username: 'ga_test_admin', password: credentials.bootstrap, database: cloneName })
const root = join(process.env.LOCALAPPDATA!, 'GourmetAsie', 'backups')
const archive = join(root, 'gourmet_asie_dev-stage1-before-stage2-20261031T145522985Z-2486ba76-7231-4dcd-8780-66d4b3588f3d.dump')
const archiveHash = '4c67b001016ec83fee4d081370e55335f6e6ea67ec17b812212c5a3c09ce97fa'
const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const run = randomBytes(6).toString('hex')
const reportPath = join(root, `stage2-live-${run}.json`)
const results: Array<{ name: string; status: string; detail?: unknown }> = []
const report: Record<string, unknown> = { run, database: 'gourmet_asie_dev', reportPath, results, cleanupPerformed: false }
function check(value: unknown, message: string): asserts value { if (!value) throw new Error(message) }
async function test(name: string, action: () => Promise<unknown>) {
  try { const detail = await action(); results.push({ name, status: 'passed', ...(detail ? { detail } : {}) }); console.log(JSON.stringify({ name, status: 'passed' })) }
  catch (e) { results.push({ name, status: 'failed', detail: { message: e instanceof Error && !('query' in e) ? e.message.replace(/postgres(?:ql)?:\/\/\S+/g, '[REDACTED]') : 'Database operation failed', code: (e as { code?: string }).code } }); throw new Error('Stopped after failed test: ' + name) }
}
type Snapshot = Awaited<ReturnType<typeof snapshot>>
async function snapshot(client: ReturnType<typeof postgres>) {
  return client.begin('isolation level repeatable read read only', async tx => {
    const columns = await tx`select table_name,column_name from information_schema.columns where table_schema='public' order by table_name,ordinal_position`
    const tables = [...new Set(columns.map(c => String(c.table_name)))]
    const rows: Record<string, Record<string, string>> = {}
    for (const table of tables) {
      const key = table === 'sessions' ? 'token_hash' : table === 'staff_profiles' ? 'user_id' : 'id'
      const values = await tx.unsafe(`select ${key}::text as key,row_to_json(t)::text as content from public.${table} t order by ${key}`)
      rows[table] = Object.fromEntries(values.map(r => [String(r.key), sha(String(r.content))]))
    }
    const fk = await tx`select conname,pg_get_constraintdef(oid) as definition from pg_constraint where connamespace='public'::regnamespace and contype='f' order by conname`
    const triggers = await tx`select tgname,tgenabled,pg_get_triggerdef(oid) as definition from pg_trigger where not tgisinternal and tgrelid in ('orders'::regclass,'order_items'::regclass) order by tgname`
    const journal = await tx`select row_to_json(j)::text as content from drizzle.__drizzle_migrations j order by id`
    return { columns, rows, tables: tables.length, columnCount: columns.length, fk, triggers, journalHash: sha(JSON.stringify(journal)), migrations: journal.length }
  })
}
function preserved(before: Snapshot, after: Snapshot) {
  return Object.entries(before.rows).every(([table, rows]) => Object.entries(rows).every(([key, hash]) => after.rows[table]?.[key] === hash))
}
let before: Snapshot | undefined, restoreBefore: Snapshot | undefined
let server: ReturnType<typeof spawn> | undefined
const origin = 'http://127.0.0.1:3201'
let admin: StaffSession, waiter: StaffSession, waiter2: StaffSession
let adminCookie = '', waiterCookie = '', waiter2Cookie = ''
async function call(path: string, method = 'GET', body?: unknown, cookie = waiterCookie, key?: string) {
  const response = await fetch(origin + path, { method, headers: { origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'idempotency-key': key } : {}) }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) })
  const data = await response.json()
  return { status: response.status, data }
}
async function fixture() {
  const [c] = await a`insert into categories(name) values(${`Test Stage2 ${run} ${randomUUID()}`}) returning id`
  const [p] = await a`insert into products(category_id,name) values(${c!.id},'Boisson fictive') returning id`
  const [v] = await a`insert into product_variants(product_id,name,price_cents) values(${p!.id},'Volume fictif',123) returning id`
  const [t] = await a`insert into restaurant_tables(name,capacity) values(${`Test Stage2 ${run} ${randomUUID()}`},2) returning id`
  const opened = await call(`/api/tables/${t!.id}/visits`, 'POST')
  check(opened.status === 200, 'Fixture visit API failed')
  return { visit: opened.data.id as string, table: t!.id as string, product: p!.id as string, variant: v!.id as string, body: { items: [{ variantId: v!.id as string, quantity: 2, expectedPriceCents: 123 }] } }
}
type Fixture = Awaited<ReturnType<typeof fixture>>
const place = (f: Fixture, key = randomUUID(), cookie = waiterCookie) => call(`/api/visits/${f.visit}/orders`, 'POST', f.body, cookie, key)
async function denied(action: () => Promise<unknown>, code: string) {
  let actual: string | undefined
  try { await action() } catch (e) { actual = (e as { code?: string; cause?: { code?: string } }).code ?? (e as { cause?: { code?: string } }).cause?.code }
  check(actual === code, 'Expected rejection code ' + code + ', got ' + actual)
}
try {
  await test('read-only preflight and immutable backup', async () => {
    const [identity] = await a`select current_user,current_database(),host(inet_server_addr()) as host,inet_server_port() as port,current_setting('server_version') as version`
    check(identity?.current_user === 'gourmet_asie_app' && identity.current_database === 'gourmet_asie_dev' && identity.host === '127.0.0.1' && identity.port === 5432 && identity.version === '17.11', 'Unexpected database identity')
    before = await snapshot(owner); restoreBefore = await snapshot(clone)
    check(before.tables === 12 && before.columnCount === 79 && before.fk.length === 15 && before.migrations === 2 && before.triggers.length === 2 && before.triggers.every(t => t.tgenabled === 'O'), 'Unexpected Stage2 structure')
    check(restoreBefore.tables === 12 && restoreBefore.columnCount === 73 && restoreBefore.fk.length === 14 && restoreBefore.migrations === 1, 'Unexpected restore structure')
    const expected: Record<string, number> = { audit_logs: 28, categories: 4, order_items: 4, order_status_history: 0, orders: 4, product_variants: 4, products: 4, restaurant_tables: 4, sessions: 8, staff_profiles: 8, table_visits: 4, users: 8 }
    for (const [table, count] of Object.entries(expected)) check(Object.keys(before.rows[table]!).length === count && Object.keys(restoreBefore.rows[table]!).length === count, 'Unexpected existing row count: ' + table)
    // Compare every original column with the previously verified restored snapshot.
    for (const table of Object.keys(expected)) {
      const cols = restoreBefore.columns.filter(c => c.table_name === table).map(c => `"${c.column_name}"`).join(',')
      const key = table === 'sessions' ? 'token_hash' : table === 'staff_profiles' ? 'user_id' : 'id'
      const rows = await owner.unsafe(`select ${key}::text as key,row_to_json(t)::text as content from (select ${cols} from public.${table}) t`)
      check(rows.every(row => restoreBefore!.rows[table]![String(row.key)] === sha(String(row.content))), 'Original snapshot mismatch: ' + table)
    }
    check(sha(readFileSync(archive)) === archiveHash, 'Backup SHA mismatch')
    const states = await a`select (select count(*)::int from table_visits where closed_at is null) as visits,(select count(*)::int from orders where status='DRAFT') as drafts`
    check(states[0]?.visits === 4 && states[0].drafts === 4, 'Unexpected legacy fixtures')
    report.beforeCounts = expected; report.beforeFingerprints = before.rows
    return { tables: 12, columns: 79, foreignKeys: 15, migrations: 2, triggers: 2, oldRows: 80 }
  })
  // Never attach to another application already occupying the selected test port.
  await new Promise<void>((resolve, reject) => { const probe = createServer(); probe.once('error', reject); probe.listen(3201, '127.0.0.1', () => probe.close(() => resolve())) })
  const env = { ...process.env, PORT: '3201', HOST: '127.0.0.1', APP_ORIGIN: origin, DATABASE_URL: credentials.runtime }
  for (const key of Object.keys(env)) if (/^PG_|PASSWORD|SECRET|TOKEN/.test(key)) delete env[key as keyof typeof env]
  server = spawn(process.execPath, ['.output/server/index.mjs'], { env, stdio: 'ignore', windowsHide: true })
  for (let i = 0; i < 100; i++) { try { if ((await fetch(origin + '/connexion')).ok) break } catch { /* startup */ } await new Promise(r => setTimeout(r, 100)) }
  await test('fresh ADMIN and two WAITER logins via real API', async () => {
    const password = randomBytes(32).toString('hex')
    const email = `stage2-admin-${run}@example.test`
    const hash = await hashPassword(password)
    const [u] = await a`insert into users(email,password_hash,role) values(${email},${hash},'ADMIN') returning id,email,role`
    admin = u as StaffSession
    await a`insert into staff_profiles(user_id,display_name) values(${admin.id},${`Responsable fictif ${run}`})`
    async function login(email: string, password: string) {
      const r = await fetch(origin + '/api/auth/login', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
      check(r.status === 200, 'Login API rejected new fixture'); const cookie = r.headers.get('set-cookie')?.split(';')[0]; check(cookie, 'Session cookie missing'); return cookie
    }
    adminCookie = await login(email, password)
    for (let i = 0; i < 2; i++) {
      const wp = randomBytes(32).toString('hex'), we = `stage2-waiter${i}-${run}@example.test`
      const created = await call('/api/management/staff', 'POST', { email: we, password: wp, displayName: `Serveur fictif ${run} ${i}`, role: 'WAITER' }, adminCookie)
      check(created.status === 200, 'Staff creation API failed')
      const cookie = await login(we, wp)
      if (i === 0) { waiter = created.data; waiterCookie = cookie } else { waiter2 = created.data; waiter2Cookie = cookie }
    }
  })
  await test('two independent sessions enforce one open visit', async () => {
    const [pa] = await a`select pg_backend_pid() as pid`, [pb] = await b`select pg_backend_pid() as pid`
    check(pa!.pid !== pb!.pid, 'Connections are not independent')
    const [t] = await a`insert into restaurant_tables(name,capacity) values(${`Test race ${run}`},2) returning id`
    const rs = await Promise.allSettled([openVisit(da, waiter, t!.id), openVisit(db, waiter2, t!.id)])
    check(rs.filter(r => r.status === 'fulfilled').length === 1, 'Open visit race failed')
    const rejected = rs.find(r => r.status === 'rejected') as PromiseRejectedResult
    check(rejected.reason.statusCode === 409, 'Losing visit request should conflict')
    check((await a`select id from table_visits where table_id=${t!.id} and closed_at is null`).length === 1, 'Visit uniqueness failed')
    return { independentBackendPids: [pa!.pid, pb!.pid] }
  })
  await test('two waiters submit independent orders on two connections', async () => {
    const f = await fixture()
    const rs = await Promise.all([submitOrder(da, waiter, f.visit, randomUUID(), f.body), submitOrder(db, waiter2, f.visit, randomUUID(), f.body)])
    check(rs[0]!.order.id !== rs[1]!.order.id && rs.every(r => r.order.status === 'SUBMITTED' && r.order.version === 1), 'Independent concurrent orders failed')
    check((await call(`/api/visits/${f.visit}`)).data.totalCents === 492, 'Concurrent total incorrect')
    return { orderIds: rs.map(r => r.order.id) }
  })
  await test('concurrent identical keys deduplicate with stable content', async () => {
    const f = await fixture(), key = randomUUID()
    const rs = await Promise.all([submitOrder(da, waiter, f.visit, key, f.body), submitOrder(db, waiter, f.visit, key, f.body)])
    check(rs[0]!.order.id === rs[1]!.order.id && rs.filter(r => r.replayed).length === 1, 'Concurrent deduplication failed')
    check((await a`select id from orders where visit_id=${f.visit}`).length === 1, 'Duplicate persisted order')
    return { orderId: rs[0]!.order.id }
  })
  await test('HTTP lost response replay, changed content 409, actor isolation', async () => {
    const f = await fixture(), key = randomUUID(), first = await place(f, key)
    check(first.status === 200, 'Initial submission failed')
    const replay = await place(f, key)
    check(replay.status === 200 && replay.data.replayed && replay.data.order.id === first.data.order.id, 'Lost response replay failed')
    const changed = await call(`/api/visits/${f.visit}/orders`, 'POST', { items: [{ ...f.body.items[0]!, quantity: 3 }] }, waiterCookie, key)
    check(changed.status === 409, 'Key content conflict not rejected')
    const other = await place(f, key, waiter2Cookie)
    check(other.status === 200 && other.data.order.id !== first.data.order.id, 'Actor-scoped idempotency failed')
    const [counts] = await owner`select (select count(*)::int from order_status_history where order_id=${first.data.order.id}) as history,(select count(*)::int from audit_logs where entity_id=${first.data.order.id}) as audit`
    check(counts!.history === 1 && counts!.audit === 1, 'Replay duplicated history or audit')
  })
  await test('price confirmation and immutable historical price', async () => {
    const f = await fixture(), first = await place(f)
    check(first.status === 200 && first.data.order.items[0].unitPriceCents === 123, 'Initial server price incorrect')
    const edit = await call('/api/management/variants?id=' + f.variant, 'PUT', { name: 'Volume fictif', productId: f.product, priceCents: 456 }, adminCookie)
    check(edit.status === 200, 'New fixture price edit failed')
    check((await place(f)).status === 409, 'Stale price accepted')
    f.body.items[0]!.expectedPriceCents = 456
    const confirmed = await place(f)
    check(confirmed.status === 200 && confirmed.data.order.items[0].unitPriceCents === 456, 'Confirmed server price incorrect')
    check((await call('/api/orders/' + first.data.order.id)).data.items[0].unitPriceCents === 123, 'Historical price changed')
  })
  await test('invalid quantities, forged prices, inactive product and 16 KiB', async () => {
    const f = await fixture()
    for (const quantity of [0, -1, 31, 1.5]) check((await call(`/api/visits/${f.visit}/orders`, 'POST', { items: [{ ...f.body.items[0]!, quantity }] }, waiterCookie, randomUUID())).status === 400, 'Invalid quantity accepted')
    check((await call(`/api/visits/${f.visit}/orders`, 'POST', { items: [{ ...f.body.items[0]!, unitPriceCents: 1 }] }, waiterCookie, randomUUID())).status === 400, 'Forged price field accepted')
    check((await call(`/api/visits/${f.visit}/orders`, 'POST', { padding: 'x'.repeat(17000) }, waiterCookie, randomUUID())).status === 413, 'Oversize body not rejected')
    await a`update products set active=false where id=${f.product}`
    check((await place(f)).status === 409, 'Inactive product accepted')
    check((await a`select id from orders where visit_id=${f.visit}`).length === 0, 'Rejected request persisted order')
  })
  await test('anonymous and WAITER management operations rejected', async () => {
    const f = await fixture(), placed = await place(f); check(placed.status === 200, 'Fixture submission failed')
    check((await call('/api/visits', 'GET', undefined, '')).status === 401, 'Anonymous read allowed')
    check((await call(`/api/visits/${f.visit}/orders`, 'POST', f.body, '', randomUUID())).status === 401, 'Anonymous write allowed')
    check((await call(`/api/orders/${placed.data.order.id}/transitions`, 'POST', { status: 'CANCELLED', expectedVersion: 1, reason: 'Test' })).status === 403, 'WAITER cancellation allowed')
    check((await call(`/api/visits/${f.visit}/close`, 'POST')).status === 403, 'WAITER closure allowed')
    check((await call('/api/management/variants?id=' + f.variant, 'PUT', { name: 'Volume fictif', productId: f.product, priceCents: 1 })).status === 403, 'WAITER price edit allowed')
  })
  await test('ADMIN cancellation validates reason and records history/audit atomically', async () => {
    const f = await fixture(), placed = await place(f); check(placed.status === 200, 'Fixture submission failed')
    const id = placed.data.order.id
    for (const reason of [undefined, '', '   ', '\u200B\u200D', 'x'.repeat(501)]) check((await call(`/api/orders/${id}/transitions`, 'POST', { status: 'CANCELLED', expectedVersion: 1, reason }, adminCookie)).status === 400, 'Invalid reason accepted')
    const cancelled = await call(`/api/orders/${id}/transitions`, 'POST', { status: 'CANCELLED', expectedVersion: 1, reason: '  Erreur\t de saisie — thé 🍵  ' }, adminCookie)
    check(cancelled.status === 200 && cancelled.data.version === 2 && cancelled.data.history.length === 2 && cancelled.data.history[1].reason === 'Erreur de saisie — thé 🍵', 'Cancellation history incorrect')
    const [audit] = await owner`select actor_id,metadata from audit_logs where entity_id=${id} and action='CHANGE_ORDER_STATUS'`
    check(audit?.actor_id === admin.id && audit.metadata.reason === 'Erreur de saisie — thé 🍵', 'Cancellation audit incorrect')
    check((await call(`/api/visits/${f.visit}`)).data.totalCents === 0, 'Cancelled order included in active total')
  })
  await test('allowed status cycle increments exactly once and rejects stale changes', async () => {
    const f = await fixture(), placed = await place(f); check(placed.status === 200, 'Fixture submission failed')
    const id = placed.data.order.id
    check((await call(`/api/orders/${id}/transitions`, 'POST', { status: 'SERVED', expectedVersion: 1 }, adminCookie)).status === 409, 'Invalid transition accepted')
    let version = 1
    for (const status of ['PREPARING', 'READY', 'SERVED']) {
      const r = await call(`/api/orders/${id}/transitions`, 'POST', { status, expectedVersion: version }, adminCookie)
      check(r.status === 200 && r.data.version === ++version, 'Version increment incorrect')
    }
    check((await call(`/api/orders/${id}/transitions`, 'POST', { status: 'CANCELLED', expectedVersion: 1, reason: 'Test' }, adminCookie)).status === 409, 'Stale transition accepted')
  })
  await test('completed request replays after visit closes', async () => {
    const f = await fixture(), key = randomUUID(), placed = await place(f, key); check(placed.status === 200, 'Fixture submission failed')
    check((await call(`/api/orders/${placed.data.order.id}/transitions`, 'POST', { status: 'CANCELLED', expectedVersion: 1, reason: 'Test de rejeu' }, adminCookie)).status === 200, 'Cancellation failed')
    check((await call(`/api/visits/${f.visit}/close`, 'POST', {}, adminCookie)).status === 200, 'Closure failed')
    const replay = await place(f, key)
    check(replay.status === 200 && replay.data.replayed && replay.data.order.id === placed.data.order.id, 'Closed visit replay failed')
    check((await place(f)).status === 409, 'Fresh order on closed visit accepted')
  })
  await test('HTTP simultaneous close and submission serialize consistently', async () => {
    const f = await fixture()
    const rs = await Promise.all([call(`/api/visits/${f.visit}/close`, 'POST', {}, adminCookie), place(f)])
    check(rs.map(r => r.status).sort().join(',') === '200,409', 'Close/submission race outcomes inconsistent')
    const [state] = await a`select closed_at,(select count(*)::int from orders where visit_id=${f.visit}) as orders from table_visits where id=${f.visit}`
    check(state && (state.closed_at ? state.orders === 0 : state.orders === 1), 'Partial or contradictory visit state')
    return { closed: !!state.closed_at, orders: state.orders }
  })
  await test('concurrent status updates use one winning version', async () => {
    const f = await fixture(), placed = await place(f); check(placed.status === 200, 'Fixture submission failed')
    const rs = await Promise.all(['PREPARING', 'CANCELLED'].map(status => call(`/api/orders/${placed.data.order.id}/transitions`, 'POST', { status, expectedVersion: 1, reason: 'Test concurrence' }, adminCookie)))
    check(rs.map(r => r.status).sort().join(',') === '200,409', 'Concurrent status version race failed')
  })
  await test('database rejects unexpected DRAFT version and subsequent version jump', async () => {
    const f = await fixture()
    const [order] = await a`insert into orders(visit_id,created_by) values(${f.visit},${waiter.id}) returning id`
    for (const version of [99, null]) await denied(() => a`update orders set status='SUBMITTED',submitted_at=now(),version=${version} where id=${order!.id}`, '23514')
    const placed = await place(f); check(placed.status === 200, 'Fixture submission failed')
    await denied(() => a`update orders set status='PREPARING',version=99 where id=${placed.data.order.id}`, '23514')
    check((await a`select version,status from orders where id=${order!.id}`)[0]?.version === 1, 'Rejected version changed draft')
  })
  await test('runtime denies historical edits/deletes and has no DDL/admin powers', async () => {
    const f = await fixture(), placed = await place(f); check(placed.status === 200, 'Fixture submission failed')
    const id = placed.data.order.id
    await denied(() => a`update order_items set unit_price_cents=1 where order_id=${id}`, '42501')
    // A false predicate proves permission enforcement without attempting any deletion.
    await denied(() => a`delete from order_items where false`, '42501')
    await denied(() => a`delete from orders where false`, '42501')
    await denied(() => a`update order_status_history set reason='forbidden' where false`, '42501')
    const [p] = await a`select rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls,has_schema_privilege(current_user,'public','CREATE') as ddl,has_database_privilege(current_user,current_database(),'TEMP') as temp,pg_has_role(current_user,'gourmet_asie_migrator','MEMBER') as member from pg_roles where rolname=current_user`
    check(p && Object.values(p).every(v => v === false), 'Runtime privilege escalation found')
  })
  await test('controlled transaction failure rolls back real service order and audit', async () => {
    const f = await fixture(), key = randomUUID()
    const [counts] = await owner`select (select count(*)::int from order_items) as items,(select count(*)::int from order_status_history) as history,(select count(*)::int from audit_logs) as audit`
    let failed = false
    try { await da.transaction(async tx => {
      await submitOrder(tx, waiter, f.visit, key, f.body)
      await tx.execute((await import('drizzle-orm')).sql`select 1/0`)
    }) } catch (e) { failed = ((e as { code?: string }).code ?? (e as { cause?: { code?: string } }).cause?.code) === '22012' }
    check(failed, 'Controlled failure did not occur')
    check((await a`select id from orders where visit_id=${f.visit}`).length === 0, 'Rolled back order persisted')
    const [after] = await owner`select (select count(*)::int from order_items) as items,(select count(*)::int from order_status_history) as history,(select count(*)::int from audit_logs) as audit`
    check(JSON.stringify(after) === JSON.stringify(counts), 'Rollback left items/history/audit')
    const retry = await place(f, key); check(retry.status === 200 && !retry.data.replayed, 'Retry after rollback failed')
  })
  await test('cancellation history and audit roll back with controlled transaction failure', async () => {
    const f = await fixture(), placed = await place(f); check(placed.status === 200, 'Fixture submission failed')
    const id = placed.data.order.id
    await denied(() => da.transaction(async tx => { await changeOrderStatus(tx, admin, id, { status: 'CANCELLED', expectedVersion: 1, reason: 'Test rollback' }); await tx.execute((await import('drizzle-orm')).sql`select 1/0`) }), '22012')
    const current = await call('/api/orders/' + id)
    check(current.data.status === 'SUBMITTED' && current.data.version === 1 && current.data.history.length === 1, 'Cancellation rollback incomplete')
    check((await owner`select id from audit_logs where entity_id=${id}`).length === 1, 'Cancellation audit survived rollback')
  })
  report.outcome = 'passed'
} catch (e) {
  report.outcome = 'stopped'; report.stopReason = e instanceof Error && !('query' in e) ? e.message : 'Preflight/database failure (details suppressed)'
  process.exitCode = 1
} finally {
  if (server && server.exitCode === null) server.kill('SIGTERM')
  try {
    if (before) {
      const after = await snapshot(owner)
      report.existingRowsUnchanged = preserved(before, after)
      report.structureUnchanged = sha(JSON.stringify({ ...before, rows: null })) === sha(JSON.stringify({ ...after, rows: null }))
      report.afterCounts = Object.fromEntries(Object.entries(after.rows).map(([t, rows]) => [t, Object.keys(rows).length]))
      check(report.existingRowsUnchanged && report.structureUnchanged, 'Post-test preservation failed')
    }
    if (restoreBefore) check(sha(JSON.stringify(await snapshot(clone))) === sha(JSON.stringify(restoreBefore)), 'Restore database changed')
    check(sha(readFileSync(archive)) === archiveHash, 'Archive changed')
    report.restoreAndBackupUnchanged = true
  } catch { report.preservationCheckFailed = true; process.exitCode = 1 }
  report.passed = results.filter(r => r.status === 'passed').length; report.failed = results.filter(r => r.status === 'failed').length
  writeFileSync(reportPath, JSON.stringify(report, null, 2), { flag: 'wx' })
  await Promise.all([owner.end(), a.end(), b.end(), clone.end()])
  console.log(JSON.stringify({ outcome: report.outcome, passed: report.passed, failed: report.failed, existingRowsUnchanged: report.existingRowsUnchanged, restoreAndBackupUnchanged: report.restoreAndBackupUnchanged, report: reportPath }))
}
