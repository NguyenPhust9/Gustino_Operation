// Local only: isolated LAN data + Vite with a fully stubbed Supabase. Never touches production.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright-core'

const out = await mkdtemp(join(tmpdir(), 'gustino-admin-order-'))
const freePort = () => new Promise((resolve) => { const s = createNetServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
const apiPort = await freePort()
const api = `http://127.0.0.1:${apiPort}`
process.env.VITE_SUPABASE_URL = 'https://qa-fake.supabase.co'
process.env.VITE_SUPABASE_ANON_KEY = 'qa-fake'
const { createServer } = await import('vite')
const lan = spawn(process.execPath, ['scripts/lan-server.mjs'], { env: { ...process.env, GUSTINO_API_PORT: String(apiPort), GUSTINO_DATA_DIR: out }, windowsHide: true, stdio: 'ignore' })
let vite, browser
const realFetch = globalThis.fetch
try {
  for (let i = 0; i < 80 && !await fetch(`${api}/api/health`).then((r) => r.ok).catch(() => false); i++) await new Promise((r) => setTimeout(r, 100))
  const admin = await fetch(`${api}/api/attendance/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: '123456' }) }).then((r) => r.json())
  vite = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: await freePort(), strictPort: true, hmr: false, proxy: { '/api': api } } })
  await vite.listen()

  // Cloud path: all orders go out in one insert, so it is never half sent.
  const sent = []
  globalThis.fetch = async (url, init) => { sent.push([String(url), JSON.parse(init.body)]); return new Response(null, { status: 201 }) }
  const { createSupplyRequests, createBranchSupplyOrders } = await vite.ssrLoadModule('/src/lib/supplyRequests.ts')
  const cloudUser = { id: 'u1', name: 'Admin', role: 'admin', branchId: '' }
  const delivery = { requestedDeliveryDate: '2026-12-31', requestedDeliveryPeriod: 'morning' }
  const item = (productName, quantity) => ({ productName, quantity, unit: 'kg', note: '' })
  await createBranchSupplyOrders(cloudUser, [
    { ...delivery, branchId: 'x', lines: [item('A', 2), item('B', 1)] },
    { requestedDeliveryDate: '2027-01-02', requestedDeliveryPeriod: 'noon', branchId: 'y', lines: [item('C', 7)] },
  ])
  await createSupplyRequests({ ...cloudUser, role: 'shift_leader', branchId: 'z' }, [item('A', 2)], delivery)
  assert.equal(sent.length, 2)
  // Cancelling never touches items the kitchen has already sent.
  let cancelUrl = ''
  globalThis.fetch = async (url, init) => { cancelUrl = `${init.method} ${decodeURIComponent(String(url))} ${init.body}`; return new Response('[{"id":"1"}]', { status: 200, headers: { 'Content-Type': 'application/json' } }) }
  const { cancelSupplyRequests } = await vite.ssrLoadModule('/src/lib/supplyRequests.ts')
  assert.equal(await cancelSupplyRequests(cloudUser, ['1', '2']), 1)
  assert.match(cancelUrl, /^PATCH .*id=in\.\(1,2\).*status=in\.\(pending,acknowledged\).*"status":"cancelled"/)
  globalThis.fetch = realFetch
  assert.deepEqual(sent[0][1].map((row) => [row.branch_id, row.product_name, row.quantity, row.requested_delivery_date, row.requested_delivery_period].join()),
    ['x,A,2,2026-12-31,morning', 'x,B,1,2026-12-31,morning', 'y,C,7,2027-01-02,noon'])
  assert.deepEqual(sent[1][1].map((row) => `${row.branch_id}:${row.requested_by}`), ['z:u1'], 'Shift leaders still order for their own branch')

  const base = vite.resolvedUrls.local[0].replace(/\/$/, '')
  browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  await context.addInitScript((user) => localStorage.setItem('gustino_user_v1', JSON.stringify(user)), admin)
  await context.route('https://qa-fake.supabase.co/**', (route) => route.fulfill({
    status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
    body: JSON.stringify(route.request().url().includes('/branches') ? ['gold-coast', 'lotte-2310', 'lotte-vt'].map((id) => ({ id, name: id, active: true })) : []),
  }))
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const errors = [], dialogs = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('dialog', (dialog) => { dialogs.push(dialog.message()); void dialog.accept() })
  const orders = () => fetch(`${api}/api/supply-requests?branchIds=gold-coast,lotte-2310,lotte-vt`, { headers: { Authorization: `Bearer ${admin.authToken}` } }).then((r) => r.json())
  const form = page.getByRole('region', { name: 'Tạo đơn đặt hàng' })
  const leader = await fetch(`${api}/api/attendance/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'catruong', password: '123456' }) }).then((r) => r.json())
  const other = await fetch(`${api}/api/supply-requests`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leader.authToken}` }, body: JSON.stringify({ branchId: leader.branchId, requestedByName: leader.name, items: [{ productName: 'Đơn ca trưởng', quantity: 4, unit: 'kg' }] }) })
  assert.ok(other.ok, await other.text())
  const before = (await orders()).length
  assert.ok(before > 0)
  await page.goto(`${base}/#/admin/purchase-orders`)
  await form.waitFor()
  await page.getByText('Bạn chưa gửi đơn nào.').waitFor()
  const send = form.locator('button[type="submit"]')
  await send.click()
  await form.getByText('Hãy nhập món cho ít nhất một chi nhánh.').waitFor()
  const row = form.locator('.order-entry-row')
  const pick = (name) => form.locator('.admin-order-branches button', { hasText: name }).click()
  const fill = async (index, name, quantity) => {
    await row.nth(index).locator('.order-entry-product input').fill(name)
    await row.nth(index).locator('.order-entry-quantity input').fill(quantity)
  }
  await pick('Gold Coast')
  await fill(0, 'Hạt dẻ QA', '5')
  await form.getByRole('button', { name: '+ Thêm món' }).click()
  await fill(1, 'Túi giấy QA', '2')
  await pick('23/10')
  assert.equal(await row.count(), 1, 'Each branch starts with its own empty order')
  assert.equal(await row.nth(0).locator('.order-entry-product input').inputValue(), '')
  await fill(0, 'Nước QA', '')
  await form.locator('.order-delivery-fields select').selectOption('noon')
  await pick('Gold Coast')
  assert.equal(await row.nth(1).locator('.order-entry-product input').inputValue(), 'Túi giấy QA', 'Switching keeps what was typed')
  await send.click()
  await form.getByText(/23\/10: mỗi món cần có tên/).waitFor()
  assert.equal((await orders()).length, before, 'Nothing sent while one order is incomplete')
  await row.nth(0).locator('.order-entry-quantity input').fill('9')
  assert.equal((await send.innerText()).trim(), 'Gửi 2 đơn')
  await page.screenshot({ path: join(out, '1-desktop.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(800) // the side menu slides away
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll')
  await page.screenshot({ path: join(out, '2-mobile.png'), fullPage: true })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await send.click()
  await page.getByText('Đã gửi 2 đơn cho 2 chi nhánh.').waitFor()
  assert.equal(dialogs.length, 1, 'Asks once before sending several orders')
  const saved = async () => (await orders()).filter((item) => item.productName.endsWith('QA'))
    .map((item) => [item.branchId, item.productName, item.quantity, item.requestedDeliveryPeriod, item.status].join()).sort()
  assert.deepEqual(await saved(), ['gold-coast,Hạt dẻ QA,5,morning,pending', 'gold-coast,Túi giấy QA,2,morning,pending', 'lotte-2310,Nước QA,9,noon,pending'])
  const own = page.locator('.admin-own-orders article')
  await own.filter({ hasText: 'Nước QA' }).waitFor()
  assert.equal(await own.count(), 2, 'One card per branch order')
  assert.equal(await page.getByText('Đơn ca trưởng').count(), 0, 'Orders placed by others are not shown')
  assert.equal(await row.nth(0).locator('.order-entry-product input').inputValue(), '', 'Form is empty again after sending')
  await page.screenshot({ path: join(out, '3-sent.png'), fullPage: true })

  // Cancel one own order; the other order and the shift leader's order stay.
  await own.filter({ hasText: 'Hạt dẻ QA' }).getByRole('button', { name: 'Hủy đơn' }).click()
  await page.getByText('Đã hủy đơn của Gold Coast').waitFor()
  assert.match(dialogs.at(-1), /Hạt dẻ QA: 5 kg[\s\S]*Túi giấy QA: 2 kg/)
  assert.deepEqual((await saved()).map((item) => item.split(',').at(-1)), ['cancelled', 'cancelled', 'pending'])
  assert.equal((await orders()).find((item) => item.productName === 'Đơn ca trưởng').status, 'pending')
  await own.filter({ hasText: 'Hạt dẻ QA' }).getByText('Đã hủy').first().waitFor()
  assert.equal(await page.getByRole('button', { name: 'Hủy đơn' }).count(), 1, 'No cancel button on a cancelled order')
  await page.screenshot({ path: join(out, '4-cancelled.png'), fullPage: true })
  // Once the kitchen has sent the order it can no longer be cancelled.
  const water = (await orders()).find((item) => item.productName === 'Nước QA')
  await fetch(`${api}/api/supply-requests/${water.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.authToken}` }, body: JSON.stringify({ status: 'fulfilled' }) })
  await page.reload()
  await own.filter({ hasText: 'Nước QA' }).getByText('Hoàn thành').waitFor()
  assert.equal(await page.getByRole('button', { name: 'Hủy đơn' }).count(), 0)

  // Same order for everyone: copy, then change one branch only.
  const count = await form.locator('.admin-order-branches button').count()
  await pick('Gold Coast')
  await fill(0, 'Chung QB', '3')
  await form.getByLabel('Chép đơn này sang chi nhánh khác').selectOption('all')
  assert.equal(await form.locator('.admin-order-branches button.filled').count(), count)
  await pick('23/10')
  await row.nth(0).locator('.order-entry-quantity input').fill('8')
  await send.click()
  await page.getByText(`Đã gửi ${count} đơn cho ${count} chi nhánh.`).waitFor()
  const copied = (await orders()).filter((item) => item.productName === 'Chung QB')
  for (const id of ['gold-coast', 'lotte-2310', 'lotte-vt']) assert.deepEqual(copied.filter((item) => item.branchId === id).map((item) => item.quantity), [id === 'lotte-2310' ? 8 : 3], id)
  assert.deepEqual(errors, [])
  console.log('ADMIN_CREATE_ORDER_OK', out)
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0]
  if (page) { await page.screenshot({ path: join(out, 'fail.png') }).catch(() => {}); console.error('URL', page.url(), out) }
  throw error
} finally { globalThis.fetch = realFetch; await browser?.close(); await vite?.close(); lan.kill() }
