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
  const context = await browser.newContext({ viewport: { width: 1720, height: 1000 } })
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
  const form = page.getByRole('form', { name: 'Tạo đơn đặt hàng' })
  const leader = await fetch(`${api}/api/attendance/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'catruong', password: '123456' }) }).then((r) => r.json())
  const other = await fetch(`${api}/api/supply-requests`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${leader.authToken}` }, body: JSON.stringify({ branchId: leader.branchId, requestedByName: leader.name, items: [{ productName: 'Đơn ca trưởng', quantity: 4, unit: 'kg' }] }) })
  assert.ok(other.ok, await other.text())
  const before = (await orders()).length
  assert.ok(before > 0)
  await page.goto(`${base}/#/admin/purchase-orders`)
  await form.waitFor()
  const history = page.getByRole('region', { name: 'Lịch sử đơn hàng' })
  const preview = page.getByRole('region', { name: 'Xem trước đơn hàng' })
  await history.getByText('Bạn chưa gửi đơn nào').waitFor()
  assert.equal(await page.locator('.admin-filter-bar').count(), 0, 'Only one filter bar')
  const send = form.locator('button[type="submit"]')
  const branch = page.locator('.ao-filter select')
  await branch.selectOption('')
  await send.click()
  await form.getByText('Hãy chọn chi nhánh').waitFor()
  await branch.selectOption({ label: 'Gold Coast Nha Trang' })
  await send.click()
  await form.getByText('Hãy chọn ít nhất một món.').waitFor()
  const product = (n) => form.getByLabel(`Hàng cần đặt ${n}`, { exact: true })
  const quantity = (n) => form.getByLabel(`Số lượng ${n}`, { exact: true })
  const names = await product(1).locator('option').evaluateAll((items) => items.map((item) => item.value).filter((value) => value && !value.startsWith('__')))
  assert.equal(new Set(names).size, names.length, 'No duplicate product names')
  await product(1).selectOption(names[0])
  await send.click()
  await form.getByText('Mỗi món cần có tên và số lượng lớn hơn 0.').waitFor()
  assert.equal((await orders()).length, before, 'Nothing sent while the form is incomplete')
  await quantity(1).fill('10')
  await form.getByRole('button', { name: 'Thêm món' }).click()
  await product(2).selectOption({ label: 'Món khác (tự nhập)' })
  await form.getByLabel('Tên món khác 2').fill('Túi giấy QA')
  await quantity(2).fill('20.5')
  await form.getByLabel('Đơn vị 2').selectOption('cái')
  await form.getByLabel('Ghi chú 2').fill('loại nhỏ')
  await form.getByLabel(/Buổi nhận/).selectOption('noon')
  const shown = await preview.innerText()
  for (const text of ['Gold Coast Nha Trang', names[0], 'Túi giấy QA', 'loại nhỏ', 'Trưa', 'Tổng số món: 2', '30,5']) assert.ok(shown.includes(text), `Preview shows ${text}`)
  await page.screenshot({ path: join(out, '1-desktop.png') })
  await send.click()
  await page.getByText('Đã gửi đơn của Gold Coast Nha Trang cho bếp.').waitFor()
  const mine = async () => (await orders()).filter((item) => item.requestedByName === admin.name)
  const first = await mine()
  assert.equal(first.length, 2)
  assert.ok(first.some((item) => item.productName === names[0] && item.quantity === 10 && item.branchId === 'gold-coast'))
  assert.ok(first.some((item) => [item.productName, item.quantity, item.unit, item.note, item.requestedDeliveryPeriod, item.status].join() === 'Túi giấy QA,20.5,cái,loại nhỏ,noon,pending'))
  const rows = history.locator('tbody tr')
  await rows.filter({ hasText: 'Đã gửi bếp' }).waitFor()
  assert.equal(await rows.count(), 1, 'One row per order')
  const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10).split('-').reverse().join('')
  assert.ok((await rows.innerText()).includes(`${today}-002`), 'Second order of the day (the shift leader placed the first)')
  assert.equal(await page.getByText('Đơn ca trưởng').count(), 0, 'Orders placed by others are not shown')
  assert.equal(await quantity(1).inputValue(), '', 'Form is empty again after sending')

  // Copy it into a new, different order for another branch.
  await history.getByRole('button', { name: /^Chép đơn/ }).click()
  assert.equal(await form.getByLabel('Tên món khác 2').inputValue(), 'Túi giấy QA')
  await branch.selectOption({ label: 'Lotte Mart 23/10' })
  await quantity(1).fill('7')
  await form.getByRole('button', { name: 'Xóa món 2' }).click()
  await send.click()
  await page.getByText('Đã gửi đơn của Lotte Mart 23/10 cho bếp.').waitFor()
  await rows.nth(1).waitFor()
  await rows.filter({ hasText: `${today}-003` }).waitFor()
  assert.deepEqual((await mine()).filter((item) => item.branchId === 'lotte-2310').map((item) => [item.productName, item.quantity].join()), [`${names[0]},7`])
  await page.screenshot({ path: join(out, '2-history.png') })

  // Details, then cancel only that order.
  await rows.filter({ hasText: 'Gold Coast' }).getByRole('button', { name: /^Xem đơn/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Túi giấy QA').waitFor()
  await page.screenshot({ path: join(out, '3-detail.png') })
  await dialog.getByRole('button', { name: 'Hủy đơn' }).click()
  await dialog.getByText('Hủy đơn này?').waitFor()
  await dialog.getByRole('button', { name: 'Hủy đơn' }).click()
  await page.getByText(`Đã hủy đơn ${today}-002`).waitFor()
  await rows.filter({ hasText: 'Gold Coast' }).getByText('Đã hủy').waitFor()
  assert.deepEqual((await mine()).map((item) => `${item.branchId}:${item.status}`).sort(), ['gold-coast:cancelled', 'gold-coast:cancelled', 'lotte-2310:pending'])
  assert.equal((await orders()).find((item) => item.productName === 'Đơn ca trưởng').status, 'pending')
  const lotte = (await mine()).find((item) => item.branchId === 'lotte-2310')
  await fetch(`${api}/api/supply-requests/${lotte.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.authToken}` }, body: JSON.stringify({ status: 'acknowledged' }) })
  await page.reload()
  await rows.filter({ hasText: 'Bếp đã xác nhận' }).waitFor()
  await page.screenshot({ path: join(out, '5-status.png') })
  await fetch(`${api}/api/supply-requests/${lotte.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.authToken}` }, body: JSON.stringify({ status: 'fulfilled' }) })
  await page.reload()
  assert.equal(await page.getByText(/duyệt/i).count(), 0, 'No approval wording')
  await rows.filter({ hasText: 'Bếp đã làm xong' }).getByRole('button', { name: /^Xem đơn/ }).click()
  assert.equal(await dialog.getByRole('button', { name: 'Hủy đơn' }).count(), 0, 'Delivered orders cannot be cancelled')
  await dialog.getByRole('button', { name: 'Đóng' }).click()

  // Dates filter the history.
  await page.getByRole('button', { name: 'Tháng trước' }).click()
  await history.getByText('Bạn chưa gửi đơn nào').waitFor()
  await page.getByRole('button', { name: 'Tháng này' }).click()
  await rows.nth(1).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Tháng này' }).getAttribute('aria-pressed'), 'true')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(800) // the side menu slides away
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll')
  await page.screenshot({ path: join(out, '4-mobile.png'), fullPage: true })
  assert.deepEqual(errors, [])
  console.log('ADMIN_CREATE_ORDER_OK', out)
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0]
  if (page) { await page.screenshot({ path: join(out, 'fail.png') }).catch(() => {}); console.error('URL', page.url(), out) }
  throw error
} finally { globalThis.fetch = realFetch; await browser?.close(); await vite?.close(); lan.kill() }
