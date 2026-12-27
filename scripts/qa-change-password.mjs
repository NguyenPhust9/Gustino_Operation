// Local only: isolated LAN data + Vite with a fully stubbed Supabase. Never touches production.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright-core'

const out = await mkdtemp(join(tmpdir(), 'gustino-password-'))
const freePort = () => new Promise((resolve) => { const s = createNetServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
const apiPort = await freePort()
const api = `http://127.0.0.1:${apiPort}`
process.env.VITE_SUPABASE_URL = 'https://qa-fake.supabase.co'
process.env.VITE_SUPABASE_ANON_KEY = 'qa-fake'
const { createServer } = await import('vite')
const lan = spawn(process.execPath, ['scripts/lan-server.mjs'], { env: { ...process.env, GUSTINO_API_PORT: String(apiPort), GUSTINO_DATA_DIR: out }, windowsHide: true, stdio: 'ignore' })
let vite, browser
try {
  for (let i = 0; i < 80 && !await fetch(`${api}/api/health`).then((r) => r.ok).catch(() => false); i++) await new Promise((r) => setTimeout(r, 100))
  const admin = await fetch(`${api}/api/attendance/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: '123456' }) }).then((r) => r.json())
  vite = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: await freePort(), strictPort: true, hmr: false, proxy: { '/api': api } } })
  await vite.listen()
  const base = vite.resolvedUrls.local[0].replace(/\/$/, '')
  browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.addInitScript((user) => localStorage.setItem('gustino_user_v1', JSON.stringify(user)), admin)
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const open = async (hash) => { await page.goto(`${base}/#${hash}`); await page.reload() }
  const login = (username, password) => fetch(`${api}/api/attendance/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) }).then((r) => r.status)
  await context.route('https://qa-fake.supabase.co/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '[]' }))
  const fill = async (current, next, confirm) => {
    await page.getByLabel('Mật khẩu hiện tại').fill(current)
    await page.getByLabel('Mật khẩu mới (ít nhất 6 ký tự)').fill(next)
    await page.getByLabel('Nhập lại mật khẩu mới').fill(confirm)
    await dialog.getByRole('button', { name: 'Đổi mật khẩu' }).click()
  }
  const dialog = page.getByRole('dialog', { name: 'Đổi mật khẩu' })
  await open('/admin/employees')
  await page.locator('.sidebar-password').click()
  await dialog.waitFor()
  await fill('sai-roi', 'Moi123456', 'Moi123456')
  await dialog.getByText('Mật khẩu hiện tại không đúng.').waitFor()
  assert.equal(await login('admin', '123456'), 200)
  await page.screenshot({ path: join(out, '1-admin.png') })
  await fill('123456', 'Moi123456', 'Khac123456')
  await dialog.getByText('chưa giống nhau').waitFor()
  await fill('123456', 'Moi123456', 'Moi123456')
  await dialog.getByText('Đã đổi mật khẩu.').waitFor()
  assert.equal(await login('admin', '123456'), 401)
  assert.equal(await login('admin', 'Moi123456'), 200)

  // Staff on a phone, from the avatar menu.
  const staff = await fetch(`${api}/api/attendance/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'nhanvien', password: '123456' }) }).then((r) => r.json())
  await context.addInitScript((user) => localStorage.setItem('gustino_user_v1', JSON.stringify(user)), staff)
  await page.setViewportSize({ width: 390, height: 844 })
  await open('attendance')
  await page.getByRole('button', { name: 'Tài khoản', exact: true }).click()
  await page.locator('.mh-menu').getByRole('button', { name: 'Đổi mật khẩu' }).click()
  await dialog.waitFor()
  await page.screenshot({ path: join(out, '2-staff-mobile.png') })
  await fill('123456', 'NhanVien99', 'NhanVien99')
  await dialog.getByText('Đã đổi mật khẩu.').waitFor()
  assert.equal(await login('nhanvien', 'NhanVien99'), 200)
  assert.deepEqual(errors, [])
  console.log('CHANGE_PASSWORD_QA_OK', out)
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0]
  if (page) { await page.screenshot({ path: join(out, 'fail.png') }).catch(() => {}); console.error('URL', page.url(), out) }
  throw error
} finally { await browser?.close(); await vite?.close(); lan.kill() }
