// Local only: isolated LAN data + Vite with a fully stubbed Supabase. Never touches production.
// Shift leaders get the same ordering page as admin, locked to their own branch.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright-core'

const out = await mkdtemp(join(tmpdir(), 'gustino-leader-order-'))
const freePort = () => new Promise((resolve) => { const s = createNetServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
const apiPort = await freePort(), api = `http://127.0.0.1:${apiPort}`
process.env.VITE_SUPABASE_URL = 'https://qa-fake.supabase.co'
process.env.VITE_SUPABASE_ANON_KEY = 'qa-fake'
const { createServer } = await import('vite')
const lan = spawn(process.execPath, ['scripts/lan-server.mjs'], { env: { ...process.env, GUSTINO_API_PORT: String(apiPort), GUSTINO_DATA_DIR: out }, windowsHide: true, stdio: 'ignore' })
let vite, browser, page
try {
  for (let i = 0; i < 80 && !await fetch(`${api}/api/health`).then((r) => r.ok).catch(() => false); i++) await new Promise((r) => setTimeout(r, 100))
  const call = (user, path, init = {}) => fetch(`${api}/api${path}`, { ...init, headers: { 'Content-Type': 'application/json', ...(user ? { Authorization: `Bearer ${user.authToken}` } : {}) } })
  const login = (username) => call(null, '/attendance/login', { method: 'POST', body: JSON.stringify({ username, password: '123456' }) }).then((r) => r.json())
  const [admin, leader] = [await login('admin'), await login('catruong')]
  assert.equal(leader.branchId, 'gold-coast')
  const send = (user, branchId, productName) => call(user, '/supply-requests', { method: 'POST', body: JSON.stringify({ branchId, requestedByName: user.name, items: [{ productName, quantity: 2, unit: 'kg' }] }) })
  assert.equal((await send(leader, 'lotte-vt', 'Lén đặt')).status, 403, 'The server refuses orders for another branch')
  assert.ok((await send(admin, 'gold-coast', 'Admin đặt giúp')).ok)
  assert.ok((await send(admin, 'lotte-vt', 'Của Vũng Tàu')).ok)

  vite = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: await freePort(), strictPort: true, hmr: false, proxy: { '/api': api } } })
  await vite.listen()
  browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' })
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true })
  await context.addInitScript((user) => {
    localStorage.setItem('gustino_user_v1', JSON.stringify(user))
    Object.defineProperty(navigator, 'share', { value: undefined }) // the Windows share sheet cannot be driven here
  }, leader)
  await context.route('https://qa-fake.supabase.co/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '[]' }))
  page = await context.newPage()
  page.setDefaultTimeout(15000)
  const errors = [], popups = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('dialog', (popup) => { popups.push(popup.message()); void popup.accept() })
  await page.goto(`${vite.resolvedUrls.local[0]}#/orders`)
  await page.getByRole('button', { name: 'Đặt hàng', exact: true }).first().click()
  const form = page.getByRole('form', { name: 'Tạo đơn đặt hàng' })
  await form.waitFor({ timeout: 25000 })
  const history = page.getByRole('region', { name: 'Lịch sử đơn hàng' }), rows = history.locator('tbody tr')
  await rows.filter({ hasText: admin.name }).waitFor()
  assert.equal(await rows.count(), 1, 'Only orders of the own branch')
  assert.equal(await page.locator('.ao-filter select').count(), 0, 'No branch picker')
  assert.match(await page.locator('.ao-locked').innerText(), /Gold Coast/)

  const today = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10).split('-').reverse().join('')
  const product = form.getByLabel('Hàng cần đặt 1', { exact: true })
  const name = await product.locator('option').evaluateAll((items) => items.map((item) => item.value).find((value) => value && !value.startsWith('__')))
  await product.selectOption(name)
  await form.getByLabel('Số lượng 1', { exact: true }).fill('5')
  await form.locator('button[type="submit"]').click()
  await rows.filter({ hasText: `${today}-003` }).waitFor()
  await page.waitForTimeout(300)
  assert.ok((await rows.first().innerText()).includes(`${today}-003`), 'Newest first')
  const list = () => call(admin, '/supply-requests?branchIds=all').then((r) => r.json())
  assert.deepEqual((await list()).filter((item) => item.requestedByName === leader.name).map((item) => `${item.branchId}:${item.productName}:${item.quantity}`), [`gold-coast:${name}:5`])
  await page.screenshot({ path: join(out, '1-desktop.png'), fullPage: true })

  for (const width of [1440, 1280, 1000]) {
    await page.setViewportSize({ width, height: 1000 })
    assert.ok(await page.evaluate(() => document.querySelector('.ao-remove').getBoundingClientRect().right <= document.querySelector('.ao-form').getBoundingClientRect().right - 8), `remove button stays inside at ${width}px`)
  }

  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Xuất báo cáo' }).click()
  await (await download).saveAs(join(out, 'phieu.png'))

  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(500)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll')
  await page.screenshot({ path: join(out, '2-mobile.png'), fullPage: true })
  await rows.first().getByRole('button', { name: /^Xem đơn/ }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Hủy đơn' }).click()
  await dialog.getByText('Hủy đơn này?').waitFor()
  await page.screenshot({ path: join(out, '3-cancel.png') })
  await dialog.getByRole('button', { name: 'Hủy đơn' }).click()
  await rows.filter({ hasText: `${today}-003` }).getByText('Đã hủy').waitFor()
  assert.deepEqual((await list()).map((item) => item.status).sort(), ['cancelled', 'pending', 'pending'])
  assert.deepEqual(errors, [])
  assert.deepEqual(popups, [])
  console.log('LEADER_ORDERS_OK', out)
} catch (error) {
  if (page) { await page.screenshot({ path: join(out, 'fail.png') }).catch(() => {}); console.error('URL', page.url(), out) }
  throw error
} finally { await browser?.close(); await vite?.close(); lan.kill() }
