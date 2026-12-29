// Local only: kitchen page against a fully stubbed Supabase. Never touches production.
// Orders from branches added later (not in the built-in list) must show, even if the branch list is slow or fails.
import assert from 'node:assert/strict'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

process.env.VITE_SUPABASE_URL = 'https://qa-fake.supabase.co'
process.env.VITE_SUPABASE_ANON_KEY = 'qa-fake'
const { createServer } = await import('vite')
const port = await new Promise((resolve) => { const s = createNetServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
let vite, browser
try {
  vite = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port, strictPort: true, hmr: false } })
  await vite.listen()
  const realFetch = globalThis.fetch
  const urls = []
  globalThis.fetch = async (url) => { urls.push(decodeURIComponent(String(url))); return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }) }
  const { fetchSupplyRequests } = await vite.ssrLoadModule('/src/lib/supplyRequests.ts')
  const { fetchConfiguredBranchRows } = await vite.ssrLoadModule('/src/lib/branches.ts')
  const kitchen = { id: 'k1', name: 'Bếp QA', role: 'kitchen', branchId: 'central-kitchen', branchIds: ['central-kitchen'] }
  await fetchSupplyRequests(kitchen, 'all', { activeOnly: true })
  assert.ok(!urls.at(-1).includes('branch_id=') && urls.at(-1).includes('status=in.(pending,acknowledged)'), urls.at(-1))
  await fetchSupplyRequests({ ...kitchen, role: 'shift_leader' }, ['x'])
  assert.ok(urls.at(-1).includes('branch_id=in.(x)'), 'Other pages stay limited to their branches')
  const count = urls.length
  assert.deepEqual(await fetchSupplyRequests(kitchen, []), [])
  assert.equal(urls.length, count, 'An empty branch list still loads nothing')
  globalThis.window ??= Object.assign(new EventTarget(), { location: { hostname: '127.0.0.1' } })
  await fetchConfiguredBranchRows(kitchen)
  assert.ok(!urls.at(-1).includes('id=in.'), 'Kitchen loads every branch name')
  globalThis.fetch = realFetch

  const order = (id, branch_id) => ({ id, order_code: `29122026-00${'ABC'.indexOf(id) + 1}`, branch_id, product_name: `Món ${id}`, quantity: 3, unit: 'kg', note: '', requested_by: 'a1', requested_by_name: 'Admin', status: 'pending', created_at: `2026-12-29T0${4 + 'ABC'.indexOf(id)}:41:57Z`, updated_at: '2026-12-29T04:41:57Z', requested_delivery_date: `2026-12-3${'ABC'.indexOf(id) % 2}`, requested_delivery_period: 'morning' })
  // C is one order with two items.
  const orders = [order('A', '157'), order('B', '333'), order('C', 'gold-coast'), { ...order('C', 'gold-coast'), id: 'D', product_name: 'Món D', note: 'Gói riêng' }]
  browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' })
  for (const branchesFail of [false, true]) {
    const context = await browser.newContext({ viewport: { width: 1300, height: 900 } })
    const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
    const exp = Math.floor(Date.now() / 1000) + 3600
    const session = { access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: 'k1', exp, role: 'authenticated' })}.x`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user: { id: 'k1', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' } }
    await context.addInitScript(([user, session]) => {
      localStorage.setItem('gustino_user_v1', JSON.stringify(user))
      localStorage.setItem('gustino_supabase_auth_v1:qa-fake.supabase.co', JSON.stringify(session))
    }, [kitchen, session])
    await context.route('https://qa-fake.supabase.co/**', async (route) => {
      const url = decodeURIComponent(route.request().url())
      const reply = (status, data) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: JSON.stringify(data) })
      if (url.includes('/rest/v1/supply_requests')) {
        const only = url.match(/branch_id=in\.\(([^)]*)\)/)?.[1].split(',')
        return reply(200, orders.filter((row) => !only || only.includes(row.branch_id)))
      }
      if (url.includes('/rest/v1/branches')) {
        if (branchesFail) return reply(500, { message: 'down' })
        await new Promise((r) => setTimeout(r, 1200))
        return reply(200, [['157', '157 đường số 1'], ['333', '333 QA'], ['gold-coast', 'Gold Coast']].map(([id, name]) => ({ id, name, active: true })))
      }
      if (url.includes('/rest/v1/profiles')) return reply(200, [{ id: 'k1', role: 'kitchen', branch_id: null, active: true, can_roam_branches: false, employment_status: 'active', employment_end_date: null }])
      return reply(200, [])
    })
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    const patches = [], popups = []
    page.on('request', (request) => { if (request.method() === 'PATCH') patches.push(decodeURIComponent(request.url()) + request.postData()) })
    page.on('dialog', (popup) => { popups.push(popup.message()); void popup.dismiss() })
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(`${vite.resolvedUrls.local[0]}#/kitchen`)
    try { await page.locator('.kt-order').nth(2).waitFor({ timeout: 12000 }) }
    catch (error) { console.log(page.url(), (await page.locator('body').innerText()).slice(0, 800), errors); throw error }
    assert.equal(await page.locator('.kt-order').count(), 3)
    if (!branchesFail) await page.locator('.kt-order header strong', { hasText: '157 đường số 1' }).waitFor()
    if (!branchesFail) await page.screenshot({ path: join(tmpdir(), 'gustino-kitchen-all.png'), fullPage: true })
    assert.deepEqual(await page.locator('.kt-code').allInnerTexts(), ['Mã đơn 29122026-003', 'Mã đơn 29122026-002', 'Mã đơn 29122026-001'], 'Newest order first')
    if (!branchesFail) {
      const ask = page.getByRole('dialog'), first = page.locator('.kt-order').first()
      await first.locator('.kt-cancel').click()
      await ask.getByText('Hủy đơn này?').waitFor()
      const text = await ask.innerText()
      for (const part of ['Gold Coast', '29122026-003', 'Món C', 'Món D', '3 kg']) assert.ok(text.includes(part), part)
      await page.screenshot({ path: join(tmpdir(), 'gustino-kitchen-cancel.png') })
      await page.keyboard.press('Enter') // the safe button has focus
      await ask.waitFor({ state: 'detached' })
      await first.locator('.kt-cancel').click()
      await page.keyboard.press('Escape')
      await ask.waitFor({ state: 'detached' })
      assert.deepEqual(patches, [], 'Nothing is cancelled without the red button')
      await page.setViewportSize({ width: 360, height: 640 })
      assert.equal(await first.getByRole('button').count(), 2, 'Whole order only: confirm or cancel')
      await page.screenshot({ path: join(tmpdir(), 'gustino-kitchen-mobile.png') })
      await first.locator('.kt-cancel').click()
      await page.screenshot({ path: join(tmpdir(), 'gustino-kitchen-cancel-mobile.png') })
      const sent = page.waitForRequest((request) => request.method() === 'PATCH')
      await ask.getByRole('button', { name: 'Hủy đơn' }).click()
      await sent
      assert.equal(patches.length, 1)
      assert.match(patches[0], /id=in\.\(C,D\).*"status":"cancelled"/)
      assert.deepEqual(popups, [], 'No browser popups')
    }
    assert.deepEqual(errors, [])
    await context.close()
  }
  console.log('KITCHEN_ALL_BRANCHES_OK')
} finally {
  await browser?.close()
  await vite?.close()
}
process.exit(0)
