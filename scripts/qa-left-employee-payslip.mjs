// Local only: Vite with a fully stubbed Supabase that answers like the request guard. Never touches production.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const out = await mkdtemp(join(tmpdir(), 'gustino-left-'))
const freePort = () => new Promise((resolve) => { const s = createNetServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
process.env.VITE_SUPABASE_URL = 'https://qa-fake.supabase.co'
process.env.VITE_SUPABASE_ANON_KEY = 'qa-fake'
const { createServer } = await import('vite')
const id = '00000000-0000-0000-0000-000000000003'
const day = (offset) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10)
let until = day(40)
const calls = []
const slip = { id: 'e1', employee_id: id, period: day(0).slice(0, 7), branch_id: 'a', branch_name: 'QA', employee_name: 'Nhân viên QA', role: 'staff', published_at: '2026-12-05T03:00:00Z', net_salary: 1234000, employee_viewed_at: null, employee_confirmed_at: null }
let vite, browser
try {
  vite = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: await freePort(), strictPort: true, hmr: false } })
  await vite.listen()
  const base = vite.resolvedUrls.local[0].replace(/\/$/, '')
  browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' })
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const user = { id, aud: 'authenticated', role: 'authenticated', email: 'qa@example.test', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' }
  await context.route('https://qa-fake.supabase.co/**', (route) => {
    const path = new URL(route.request().url()).pathname
    const send = (status, body) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' }, body: JSON.stringify(body) })
    if (route.request().method() === 'OPTIONS') return send(200, {})
    calls.push(path)
    if (path === '/auth/v1/token') {
      const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url')
      const exp = Math.floor(Date.now() / 1000) + 3600
      return send(200, { access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: id, exp, role: 'authenticated' })}.x`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user })
    }
    if (path === '/auth/v1/user') return send(200, user)
    if (path.startsWith('/auth/')) return send(200, {})
    if (path.endsWith('/rpc/my_left_employee_access')) return send(200, { id, name: 'Nhân viên QA', role: 'staff', branch_id: 'a', end_date: day(-5), payslip_until: until })
    if (path.endsWith('/rpc/my_left_employee_payslips')) return send(200, [slip])
    if (path.endsWith('/rpc/mark_own_payslip_viewed')) return send(200, null)
    if (path.endsWith('/rpc/confirm_own_payslip')) return send(200, new Date().toISOString())
    return send(403, { code: 'PT403', message: 'blocked', details: null, hint: null })
  })
  const login = async () => {
    await page.locator('input').first().fill('qa')
    await page.locator('input[type="password"]').fill('123456')
    await page.locator('input[type="password"]').press('Enter')
  }
  await page.goto(base)
  await login()
  await page.locator('.left-employee-page').waitFor()
  await page.getByText('Bạn đã nghỉ việc').waitFor()
  const confirm = page.getByRole('button', { name: /xác nhận/i }).first()
  await confirm.waitFor()
  await page.screenshot({ path: join(out, '1-mobile.png'), fullPage: true })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scroll')
  await confirm.click()
  for (let i = 0; i < 50 && !calls.some((path) => path.endsWith('/rpc/confirm_own_payslip')); i++) await page.waitForTimeout(100)
  assert.ok(calls.some((path) => path.endsWith('/rpc/confirm_own_payslip')))
  await page.setViewportSize({ width: 1280, height: 850 })
  await page.screenshot({ path: join(out, '2-desktop.png') })
  await page.goto(`${base}/#/admin/employees`)
  assert.equal(await page.locator('.left-employee-page').count(), 1, 'changing the address opens nothing else')
  await page.getByRole('button', { name: 'Đăng xuất' }).click()
  await page.locator('input[type="password"]').waitFor()
  const allowed = /\/rpc\/(my_left_employee_access|my_left_employee_payslips|mark_own_payslip_viewed|confirm_own_payslip)$/
  const blocked = [...new Set(calls.filter((path) => path.startsWith('/rest/') && !allowed.test(path)))]
  console.log('blocked requests made by the app:', blocked)

  // Hết hạn.
  until = day(-2)
  await login()
  await page.getByText('Tài khoản đã khóa vì nhân viên đã nghỉ việc').waitFor()
  assert.equal(await page.locator('.left-employee-page').count(), 0)
  assert.deepEqual(errors, [])
  console.log('LEFT_EMPLOYEE_PAYSLIP_QA_OK', out)
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0]
  if (page) { await page.screenshot({ path: join(out, 'fail.png') }).catch(() => {}); console.error('URL', page.url(), out, calls) }
  throw error
} finally { await browser?.close(); await vite?.close() }
