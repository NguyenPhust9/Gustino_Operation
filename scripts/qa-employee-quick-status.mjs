// Local only: isolated LAN data + Vite with a fully stubbed Supabase. Never touches production.
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright-core'

const out = await mkdtemp(join(tmpdir(), 'gustino-quick-status-'))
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
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${admin.authToken}` }
  for (const [i, name] of ['Nhân viên An', 'Nhân viên Bình', 'Nhân viên Chi', 'Nhân viên Dung'].entries()) {
    const r = await fetch(`${api}/api/attendance/employees`, { method: 'POST', headers, body: JSON.stringify({ name, username: `qa${i}test`, email: `qa${i}test@gustino.vn`, password: 'Test123456', temporaryPassword: 'Test123456', role: 'staff', branchId: 'gold-coast', employmentType: 'part_time', positionTitle: 'Part-time' }) })
    assert.equal(r.status, 200, await r.text())
  }
  const sup = await fetch(`${api}/api/attendance/employees`, { method: 'POST', headers, body: JSON.stringify({ name: 'Giám sát Em', username: 'qasuptest', email: 'qasuptest@gustino.vn', password: 'Test123456', temporaryPassword: 'Test123456', role: 'staff', branchId: 'gold-coast', positionTitle: 'SUP MT' }) })
  assert.equal(sup.status, 200, await sup.text())
  vite = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: await freePort(), strictPort: true, hmr: false, proxy: { '/api': api } } })
  await vite.listen()
  const base = vite.resolvedUrls.local[0].replace(/\/$/, '')
  browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.addInitScript((user) => localStorage.setItem('gustino_user_v1', JSON.stringify(user)), admin)
  const login = (i) => fetch(`${api}/api/attendance/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: `qa${i}test@gustino.vn`, password: 'Test123456' }) }).then((r) => r.status)
  assert.equal(await login(0), 200)
  // The LAN server cannot create SUP MT accounts, so the role is set on the way to the browser.
  const withSupMt = (rows) => rows.map((p) => p.name === 'Giám sát Em' ? { ...p, role: 'supmt' } : p)
  const people = withSupMt(await fetch(`${api}/api/attendance/employees`, { headers }).then((r) => r.json()))
  await context.route('**/api/attendance/employees', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    return route.fulfill({ response, json: withSupMt(await response.json()) })
  })
  // The old RPC still returns staff who left; the board must hide them by itself.
  await context.route('https://qa-fake.supabase.co/**', (route) => route.fulfill({
    status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' },
    body: JSON.stringify(route.request().url().includes('/rpc/list_schedule_people')
      ? people.map((p, i) => ({ id: p.id, profile_id: p.id, full_name: p.name, branch_id: p.branchId, active: true, sort_order: i }))
      : route.request().url().includes('/branches') ? ['gold-coast', 'lotte-2310', 'lotte-vt'].map((id) => ({ id, name: id, active: true })) : []),
  }))
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const open = async (hash) => { await page.goto(`${base}/#${hash}`); await page.reload() }
  await open('/admin/employees')
  const row = (name) => page.locator('.employee-table tbody tr', { hasText: name })
  await row('Nhân viên An').waitFor()
  await page.screenshot({ path: join(out, '1-list.png') })
  await page.getByRole('checkbox', { name: 'Chọn Nhân viên An' }).check()
  await page.getByRole('checkbox', { name: 'Chọn Nhân viên Bình' }).check()
  await page.screenshot({ path: join(out, '2-selected.png') })
  await page.getByRole('button', { name: 'Đánh dấu nghỉ việc', exact: true }).click()
  await page.getByText('Đã đánh dấu 2 nhân viên nghỉ việc').waitFor()
  await page.getByRole('button', { name: 'Đánh dấu Nhân viên Chi nghỉ việc từ hôm nay' }).click()
  await page.getByText('Đã đánh dấu Nhân viên Chi nghỉ việc').waitFor()
  await page.screenshot({ path: join(out, '3-ended.png') })
  assert.equal(await login(0), 403, 'Ended staff cannot log in')
  assert.equal(await login(2), 403)
  await page.getByRole('button', { name: 'Hoàn tác' }).click()
  await page.getByText('Đã hoàn tác cho Nhân viên Chi').waitFor()
  assert.match(await row('Nhân viên Chi').innerText(), /Đang làm việc/)
  assert.equal(await login(2), 200, 'Undo unlocks login')
  assert.match(await row('Nhân viên An').innerText(), /Nghỉ việc/)
  assert.equal(await page.locator('.admin-crm-page').count(), 0, 'Quick actions never open the profile')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: join(out, '4-mobile.png') })
  await page.setViewportSize({ width: 1440, height: 900 })

  // Branch screens show the same status: An and Bình left, the other three still work there.
  const atBranch = people.filter((p) => p.branchId === 'gold-coast')
  const working = atBranch.length - 2
  await open('/admin/branches')
  await page.locator('.admin-branches-page tbody tr').filter({ hasText: `${working}/${atBranch.length} đang làm việc` }).first().waitFor()
  await open('/admin/branches/gold-coast/employees')
  const person = (name) => page.locator('.admin-crm-people-list button', { hasText: name })
  await person('Nhân viên An').waitFor()
  assert.match(await person('Nhân viên An').innerText(), /Nghỉ việc từ/)
  assert.match(await person('Nhân viên Chi').innerText(), /Đang làm việc/)
  assert.match(await page.locator('.admin-crm-metrics').innerText(), new RegExp(`${working} đang làm việc`))
  assert.match(await page.locator('.admin-crm-people-list button').last().innerText(), /Nghỉ việc/, 'Left staff listed last')
  await page.screenshot({ path: join(out, '6-branch.png'), fullPage: true })

  await open('/admin/attendance')
  const picker = page.locator('.attendance-supplement-form select').first()
  await picker.locator('option', { hasText: 'Nhân viên Dung' }).waitFor({ state: 'attached' })
  const options = await picker.innerText()
  assert.doesNotMatch(options, /Nhân viên (An|Bình)/, 'Ended staff hidden from attendance supplement')
  assert.match(options, /Nhân viên Chi/)

  const scheduleButton = page.getByRole('button', { name: 'Xem và sửa lịch đăng ký ca' })
  await scheduleButton.click()
  await page.getByRole('button', { name: 'Bảng lịch', exact: true }).click()
  const card = (name) => page.locator('.schedule-vcard', { hasText: name })
  const branch = page.locator('.shared-schedule-filters select').first()
  await branch.waitFor()
  await branch.selectOption('gold-coast')
  await card('Nhân viên Dung').first().waitFor()
  await page.screenshot({ path: join(out, '5-board.png') })
  assert.equal(await card('Nhân viên An').count(), 0, 'Ended staff hidden from registration board')
  assert.equal(await card('Nhân viên Chi').count(), 1)
  const management = people.filter((p) => ['admin', 'manager', 'supmt'].includes(p.role)).map((p) => p.name)
  assert.ok(management.includes('Giám sát Em'))
  for (const value of await branch.locator('option').evaluateAll((items) => items.map((item) => item.value))) {
    await branch.selectOption(value)
    await page.waitForTimeout(300)
    const names = await page.locator('.schedule-vcard-head strong').allInnerTexts()
    for (const name of [...management, admin.name]) assert.ok(!names.some((item) => item.replace(' · Tôi', '') === name), `${name} is not on the board`)
  }
  await branch.selectOption('gold-coast')
  await page.getByRole('button', { name: '+ Tăng ca' }).click()
  const overtime = page.locator('.overtime-form select')
  assert.ok(await overtime.inputValue(), 'Overtime starts on a real employee')
  assert.doesNotMatch(await overtime.innerText(), / · Tôi/)
  assert.deepEqual(errors, [])
  console.log('EMPLOYEE_QUICK_STATUS_OK', out)
} catch (error) {
  const page = browser?.contexts()[0]?.pages()[0]
  if (page) { await page.screenshot({ path: join(out, 'fail.png') }).catch(() => {}); console.error('URL', page.url(), out) }
  throw error
} finally { await browser?.close(); await vite?.close(); lan.kill() }
