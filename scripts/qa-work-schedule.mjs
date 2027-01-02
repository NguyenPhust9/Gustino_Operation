// Local only: isolated LAN data + Vite with a fully stubbed Supabase. Never touches production.
// `--demo` seeds sample people and keeps running so the page can be tried by hand.
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { chromium } from 'playwright-core'

const demo = process.argv.includes('--demo')
const out = await mkdtemp(join(tmpdir(), 'gustino-roster-'))
const freePort = () => new Promise((resolve) => { const s = createNetServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)) }) })
const apiPort = await freePort()
const api = `http://127.0.0.1:${apiPort}`
// The demo has no Supabase at all (empty values override .env.local), so logging in stays on this computer.
process.env.VITE_SUPABASE_URL = demo ? '' : 'https://qa-fake.supabase.co'
process.env.VITE_SUPABASE_ANON_KEY = demo ? '' : 'qa-fake'
const { createServer } = await import('vite')
const lan = spawn(process.execPath, ['scripts/lan-server.mjs'], { env: { ...process.env, GUSTINO_API_PORT: String(apiPort), GUSTINO_DATA_DIR: out }, windowsHide: true, stdio: 'ignore' })
let vite, browser
try {
  for (let i = 0; i < 80 && !await fetch(`${api}/api/health`).then((r) => r.ok).catch(() => false); i++) await new Promise((r) => setTimeout(r, 100))
  const login = (username) => fetch(`${api}/api/attendance/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: '123456' }) }).then((r) => r.json())
  const admin = await login('admin')
  const call = async (path, method = 'GET', body, user = admin) => { const r = await fetch(`${api}/api${path}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.authToken}` }, body: body && JSON.stringify(body) }); return { status: r.status, data: await r.json().catch(() => null) } }
  const hire = async (username, name, role, employmentType, positionTitle, branchId) => { const r = await call('/attendance/employees', 'POST', { username, name, role, employmentType, positionTitle, branchId, temporaryPassword: '123456' }); assert.equal(r.status, 200, JSON.stringify(r.data)); return r.data }
  const lead = await hire('qa.lead', 'Trần Minh Lead', 'shift_leader', 'leader', 'Ca trưởng', 'gold-coast')
  const full = await hire('qa.full', 'Lê Thu Full', 'staff', 'full_time', 'Full-time', 'gold-coast')
  const part = await hire('qa.part', 'Phạm An Part', 'staff', 'part_time', 'Part-time', 'gold-coast')
  const away = await hire('qa.away', 'Võ Hà Xa', 'staff', 'part_time', 'Part-time', 'lotte-vt')
  vite = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: demo ? 5199 : await freePort(), strictPort: true, hmr: false, proxy: { '/api': api } } })
  await vite.listen()
  const base = vite.resolvedUrls.local[0].replace(/\/$/, '')

  const lib = await vite.ssrLoadModule('/src/lib/workSchedule.ts')
  const seg = (start, end, branchId = 'gold-coast') => ({ start, end, branchId })
  const plan = (segments, extraHours = 0) => ({ status: 'work', segments, extraHours, note: '' })
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 0.51, `${actual} ~ ${expected}`)
  const ftWage = { scope: 'full_time', period: '2026-01', monthlySalary: 5000000, standardDays: 28, hoursPerDay: 10, hourlyRate: null, overtimeMultiplier: 1 }
  const day = lib.calculateDay(plan([seg('06:30', '14:30'), seg('18:00', '22:00')], 1), 'full_time', ftWage)
  assert.deepEqual([day.days, day.hours, day.overtime], [1, 13, 3]); near(day.pay, 178571.43 + 3 * 17857.14)
  near(lib.calculateDay(plan([seg('06:30', '14:30')]), 'full_time', { ...ftWage, overtimeMultiplier: 1.5 }).pay, 142857.14)
  near(Array(28).fill(lib.calculateDay(plan([seg('09:00', '19:00')]), 'full_time', ftWage).pay).reduce((a, b) => a + b), 5000000)
  assert.equal(lib.calculateDay(plan([seg('16:00', '22:00')]), 'part_time', { ...ftWage, hourlyRate: 30000 }).pay, 180000)
  assert.equal(lib.calculateDay(plan([seg('21:00', '06:00')]), 'part_time', { ...ftWage, hourlyRate: 20000 }).pay, 180000, 'Overnight shift')
  const hourlyFull = { ...ftWage, scope: 'h', monthlySalary: null, standardDays: null, hourlyRate: 28000 }
  assert.deepEqual(lib.calculateDay(plan([seg('09:00', '21:00')], 1), 'full_time', hourlyFull), { days: 1, hours: 13, overtime: 0, pay: 364000 }, 'Full-time paid by the hour')
  assert.equal(lib.resolveWage([ftWage, hourlyFull], 'h', 'full_time', '2026-02').wage.hourlyRate, 28000)
  assert.equal(lib.calculateDay({ status: 'OFF', segments: [], extraHours: 0, note: '' }, 'full_time', ftWage).pay, 0)
  assert.equal(lib.calculateDay(plan([seg('06:30', '14:30')]), 'full_time', null).pay, null, 'Never guesses a missing wage')
  // Flat trial rate: every hour x 28.000 for everyone, even without a wage or group; days and overtime stay as they are.
  assert.deepEqual(lib.dayCost(plan([seg('09:00', '21:00')], 1), 'full_time', ftWage, 28000), { days: 1, hours: 13, overtime: 3, pay: 364000 })
  assert.equal(lib.dayCost(plan([seg('13:00', '21:00')]), null, null, 28000).pay, 224000)
  assert.equal(lib.dayCost({ status: 'OFF', segments: [], extraHours: 0, note: '' }, 'part_time', null, 28000).pay, 0)
  assert.deepEqual(lib.dayCost(plan([seg('09:00', '21:00')]), 'full_time', ftWage, null), lib.calculateDay(plan([seg('09:00', '21:00')]), 'full_time', ftWage))
  assert.match(lib.validatePlan(plan([seg('06:30', '14:30'), seg('14:00', '22:00')])), /trùng giờ/)
  assert.equal(lib.validatePlan(plan([seg('06:30', '14:30'), seg('14:30', '22:00')])), '')
  assert.match(lib.validatePlan(plan([seg('18:00', '06:00'), seg('05:00', '08:00')])), /^$|trùng/)
  assert.equal(lib.branchShare(plan([seg('08:00', '14:00'), seg('16:00', '18:00', 'x')]), 'x'), 0.25)
  const wages = [ftWage, { ...ftWage, period: '2026-06', monthlySalary: 6000000 }, { ...ftWage, scope: 'e', monthlySalary: 9000000 }, { ...ftWage, scope: 'e', period: '2026-08', monthlySalary: null, standardDays: null }]
  const salary = (id, period) => lib.resolveWage(wages, id, 'full_time', period)?.wage.monthlySalary
  assert.deepEqual([salary('z', '2025-12'), salary('z', '2026-05'), salary('z', '2026-06'), salary('e', '2026-07'), salary('e', '2026-08')], [undefined, 5000000, 6000000, 9000000, 6000000])

  const reg = (startTime, endTime, extra = {}) => ({ userId: 'u', workDate: '2027-01-02', branchId: 'x', status: 'approved', startTime, endTime, ...extra })
  const imported = lib.planFromRegistrations([reg('18:00:00', '21:00:00'), reg('10:00:00', '14:00:00', { branchId: 'y' }), reg('18:00:00', '21:00:00'), reg('07:00', '15:00', { workDate: '2027-01-03', status: 'rejected' }), reg('07:00', '15:00', { userId: 'v' }), reg('14:00', '22:00', { userId: 'v' })])
  assert.deepEqual(imported.entries.map((item) => item.segments), [[seg('10:00', '14:00', 'y'), seg('18:00', '21:00', 'x')]])
  assert.deepEqual(imported.conflicts.map((item) => item.employeeId), ['v'])

  if (demo) {
    const month = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 7)
    const entry = (person, d, segments) => ({ employeeId: person.id, workDate: `${month}-${String(d).padStart(2, '0')}`, status: segments ? 'work' : 'OFF', segments: segments || [], extraHours: 0, note: '' })
    const m = [seg('06:30', '14:30')], a = [seg('14:00', '22:00')], s = [seg('06:30', '14:30'), seg('18:00', '22:00')]
    const entries = []
    for (let d = 1; d <= 21; d++) entries.push(entry(lead, d, d % 7 === 3 ? null : d % 2 ? m : a), entry(full, d, d % 7 === 5 ? null : d % 6 === 0 ? s : d % 2 ? a : m), entry(part, d, d % 7 === 1 ? null : [seg('16:00', '22:00')]))
    // Next month too, with one day the full-timer registered differently, so sending can be tried.
    const [y, mo] = month.split('-').map(Number), next = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`
    entries.push(...entries.map((item) => ({ ...item, workDate: `${next}-${item.workDate.slice(8)}` })))
    await call('/attendance/registrations', 'POST', { id: 'demo-reg', userId: full.id, userName: full.name, branchId: 'gold-coast', workDate: `${next}-04`, startTime: '09:00', endTime: '17:00', note: '', createdAt: new Date().toISOString() }, await login('qa.full'))
    await call('/work-schedule', 'PUT', { entries })
    console.log(`DEMO ${base}/#work-schedule`)
    process.on('SIGINT', () => { lan.kill(); process.exit(0) })
    await new Promise(() => {})
  }

  // Two registered days of the full-timer; on one of them the admin will already have planned a shift.
  for (const [workDate, startTime, endTime] of [['2027-01-04', '09:00', '17:00'], ['2027-01-20', '09:00', '21:00']]) {
    const user = await login('qa.full')
    const r = await call('/attendance/registrations', 'POST', { id: `r-${workDate}`, userId: full.id, userName: full.name, branchId: 'gold-coast', workDate, startTime, endTime, note: '', createdAt: new Date().toISOString() }, user)
    assert.equal(r.status, 200, JSON.stringify(r.data))
  }
  // Server refuses everyone but the admin.
  const leader = await login('catruong')
  for (const path of ['/work-schedule', '/work-schedule/wages']) assert.equal((await call(path, 'GET', undefined, leader)).status, 403)
  const untouched = async () => JSON.stringify(await Promise.all(['/attendance/registrations', '/attendance/records'].map((path) => call(path))))
  const before = await untouched()

  browser = await chromium.launch({ headless: true, executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' })
  const open = async (user, viewport) => {
    const context = await browser.newContext({ viewport, acceptDownloads: true })
    await context.addInitScript((value) => localStorage.setItem('gustino_user_v1', JSON.stringify(value)), user)
    await context.route('https://qa-fake.supabase.co/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '[]' }))
    const page = await context.newPage(); page.setDefaultTimeout(12000); return page
  }
  const page = await open(admin, { width: 1600, height: 950 })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`${base}/#work-schedule`)
  await page.locator('nav, aside').getByText('Xếp lịch làm', { exact: true }).first().waitFor()
  await page.locator('.ws-month input').fill('2027-01')
  await page.locator('.ws-bar select').first().selectOption('gold-coast')
  const cell = (person, date) => page.getByRole('button', { name: `${person.name} ngày ${date}`, exact: true })
  await cell(full, '04/01').waitFor()
  const saved = async () => { await page.locator('.ws-status').getByText('Đã lưu').waitFor(); return (await call('/work-schedule?from=2026-12-01&to=2027-02-28')).data }
  assert.equal(await page.locator('.ws-scroll tbody').getByText(away.name).count(), 0)
  // Brush
  const brushes = page.getByRole('group', { name: 'Chọn ca để xếp' })
  await brushes.getByRole('button', { name: '06:30 - 14:30' }).click()
  for (const date of ['04/01', '05/01', '06/01']) await cell(full, date).click()
  await brushes.getByRole('button', { name: 'OFF', exact: true }).click(); await cell(full, '07/01').click()
  await brushes.getByRole('button', { name: '14:00 - 22:00' }).click(); await cell(part, '04/01').click(); await cell(lead, '11/01').click(); await cell(part, '05/01').click()
  await brushes.getByRole('button', { name: 'Xóa ô' }).click(); await cell(part, '05/01').click()
  assert.equal((await saved()).length, 6)
  // Editor: two shifts, one at another branch, overlap refused.
  await brushes.getByRole('button', { name: 'Bấm ô để sửa' }).click()
  await cell(full, '08/01').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Chọn ca có sẵn 1').selectOption('06:30-14:30')
  await dialog.getByRole('button', { name: '+ Thêm ca trong ngày' }).click()
  await dialog.getByLabel('Giờ vào ca 2').fill('630'); await dialog.getByLabel('Giờ ra ca 2').focus(); assert.equal(await dialog.getByLabel('Giờ vào ca 2').inputValue(), '06:30')
  await dialog.getByLabel('Giờ vào ca 2').fill('1400'); await dialog.getByLabel('Giờ ra ca 2').fill('22:00')
  await dialog.getByRole('button', { name: 'Lưu', exact: true }).click()
  await dialog.getByText('Các ca trong ngày đang bị trùng giờ.').waitFor()
  await dialog.getByLabel('Giờ vào ca 2').fill('18:00'); await dialog.getByLabel('Chi nhánh ca 2').selectOption('lotte-vt')
  await dialog.getByText('12 giờ = 1 công + 2 giờ tăng ca').waitFor()
  await dialog.getByLabel(/Tăng ca phát sinh/).fill('1'); await dialog.getByLabel('Ghi chú').fill('đông khách')
  await page.screenshot({ path: join(out, '1-editor.png') })
  await dialog.getByRole('button', { name: 'Lưu', exact: true }).click()
  // Copy the week 04-10 into 11-17: fills blanks only, without the one-off overtime.
  await page.getByLabel('Chép từ tuần trước sang').selectOption('2027-01-11')
  await page.getByRole('button', { name: 'Chép vào ô trống' }).click()
  await page.getByText('Đã chép 6 ô từ tuần trước').waitFor()
  let entries = await saved()
  assert.equal(entries.length, 13)
  const find = (person, date) => entries.find((item) => item.employeeId === person.id && item.workDate === date)
  assert.deepEqual([find(full, '2027-01-08').extraHours, find(full, '2027-01-15').extraHours, find(full, '2027-01-15').note, find(full, '2027-01-15').segments.length], [1, 0, '', 2])
  assert.equal(find(lead, '2027-01-11').segments[0].start, '14:00')
  // Registered shifts appear by themselves, are never copied into the plan, and a planned cell wins over them.
  await cell(full, '20/01').getByText('09:00-21:00').waitFor()
  assert.match(await cell(full, '04/01').innerText(), /06:30-14:30/)
  assert.equal(await page.getByRole('button', { name: 'Lấy từ lịch đăng ký ca' }).count(), 0)
  assert.equal((await saved()).length, 13)
  // Planning over a registered day, then erasing it, brings the registered shift back.
  await brushes.getByRole('button', { name: 'OFF', exact: true }).click(); await cell(full, '20/01').click(); await cell(full, '20/01').getByText('OFF').waitFor()
  assert.equal((await saved()).length, 14)
  await brushes.getByRole('button', { name: 'Xóa ô' }).click(); await cell(full, '20/01').click()
  await cell(full, '20/01').getByText('09:00-21:00').waitFor(); await page.getByText(/nhân viên đã đăng ký ca nên ô hiện/).waitFor()
  assert.equal((await saved()).length, 13)
  await brushes.getByRole('button', { name: 'Bấm ô để sửa' }).click()
  await page.screenshot({ path: join(out, '2-registered.png') })
  // Someone added from another branch shows what is already planned for them there.
  await call('/work-schedule', 'PUT', { entries: [{ employeeId: away.id, workDate: '2027-01-21', ...plan([seg('08:00', '16:00', 'lotte-vt')]) }] })
  await page.getByLabel('Thêm người chi nhánh khác').selectOption(away.id)
  await cell(away, '21/01').getByText('08:00-16:00').waitFor()
  await call('/work-schedule', 'DELETE', { employeeId: away.id, workDate: '2027-01-21' })
  // Wages
  await page.getByRole('button', { name: 'Công & lương' }).click()
  await page.getByText(/Chưa có lương của/).waitFor()
  await page.getByRole('button', { name: 'Nhập mức lương' }).first().click()
  await dialog.getByLabel('Lương tháng Full-time').fill('5000000')
  assert.deepEqual([await dialog.getByLabel('Ngày công chuẩn Full-time').inputValue(), await dialog.getByLabel('Số giờ 1 công Full-time').inputValue()], ['28', '10'])
  await dialog.getByLabel('Ngày công chuẩn Full-time').fill('')
  await dialog.getByRole('button', { name: 'Lưu mức lương' }).click()
  await dialog.getByText('Full-time: hãy nhập đủ lương tháng').waitFor()
  await dialog.getByLabel('Ngày công chuẩn Full-time').fill('28')
  await dialog.getByText('280 giờ/tháng. 1 công = 178.571đ, 1 giờ = 17.857đ, 1 giờ tăng ca = 17.857đ').waitFor()
  await dialog.getByLabel('Lương tháng Ca trưởng / Ca phó').fill('5500000'); await dialog.getByLabel('Ngày công chuẩn Ca trưởng / Ca phó').fill('27')
  await dialog.getByLabel('Lương 1 giờ Part-time').fill('22000')
  await dialog.getByLabel('Thêm mức riêng cho').selectOption(part.id)
  await dialog.getByLabel(`Lương 1 giờ ${part.name}`).fill('25000')
  await page.screenshot({ path: join(out, '2-wages.png') })
  await dialog.getByRole('button', { name: 'Lưu mức lương' }).click()
  await page.getByText('Đã lưu mức lương.').waitFor()
  const line = (person) => page.locator('.ws-scroll tbody tr').filter({ hasText: person.name })
  // Full-time: six 8-hour days, 13 and 12 hours on two others, 12 registered = 85 hours of 280. Part-time: 2 x 8h x 25.000 (personal rate).
  assert.ok((await line(full).innerText()).includes(Math.round(85 * 5000000 / 280).toLocaleString('vi-VN')), await line(full).innerText())
  assert.ok((await line(part).innerText()).includes('400.000đ'))
  assert.ok((await line(lead).innerText()).includes('162.963đ'))
  assert.deepEqual((await call('/work-schedule/wages')).data.map((wage) => wage.period), ['2027-01', '2027-01', '2027-01', '2027-01'])
  await page.screenshot({ path: join(out, '3-pay.png') })
  // One full-time employee paid by the hour: 85 hours x 28.000; removing it restores the group's monthly wage.
  await page.getByRole('button', { name: 'Nhập mức lương' }).first().click()
  await dialog.getByLabel('Thêm mức riêng cho').selectOption(full.id)
  await dialog.getByLabel(`Cách trả lương ${full.name}`).selectOption('hour')
  await dialog.getByRole('button', { name: 'Lưu mức lương' }).click()
  await dialog.getByText(`${full.name}: hãy nhập lương 1 giờ.`).waitFor()
  await dialog.getByLabel(`Lương 1 giờ ${full.name}`).fill('28000')
  await page.screenshot({ path: join(out, '4-hourly.png') })
  await dialog.getByRole('button', { name: 'Lưu mức lương' }).click(); await dialog.waitFor({ state: 'hidden' })
  assert.ok((await line(full).innerText()).includes('2.380.000đ'), await line(full).innerText())
  await page.getByRole('button', { name: 'Nhập mức lương' }).first().click()
  assert.equal(await dialog.getByLabel(`Cách trả lương ${full.name}`).inputValue(), 'hour')
  await dialog.locator('fieldset').filter({ hasText: full.name }).getByRole('button', { name: /Bỏ mức riêng/ }).click()
  await dialog.getByRole('button', { name: 'Lưu mức lương' }).click(); await dialog.waitFor({ state: 'hidden' })
  assert.ok((await line(full).innerText()).includes(Math.round(85 * 5000000 / 280).toLocaleString('vi-VN')))
  // Flat 28k button: 85 hours for everyone at one rate, then back to the saved wages.
  const wagesBefore = JSON.stringify((await call('/work-schedule/wages')).data), fullPay = Math.round(85 * 5000000 / 280).toLocaleString('vi-VN')
  const flatButton = page.locator('.ws-flat')
  await flatButton.click()
  assert.ok((await line(full).innerText()).includes('2.380.000đ')); assert.ok((await line(part).innerText()).includes('448.000đ'))
  // All branches: each branch gets only its share, and the total row is the sum of the branches.
  await page.getByRole('button', { name: 'Tất cả điểm bán' }).click()
  const allRow = (name) => page.locator('.ws-all tr').filter({ has: page.locator('.ws-name', { hasText: name }) })
  const dayOf = async (name, date) => (await allRow(name).locator('td').nth(date - 1).innerText()).replace(/\s+/g, ' ').trim()
  await allRow('Tổng các điểm bán').waitFor()
  assert.equal(await dayOf('Gold Coast', 4), '448.000 16h')
  // 08/01: 8h here + 4h at Vũng Tàu + 1h extra = 13h, split 8:4.
  const near1 = (text, value) => assert.equal(text.split(' ')[0], Math.round(value).toLocaleString('vi-VN'))
  near1(await dayOf('Gold Coast', 8), 13 * 28000 * 2 / 3); near1(await dayOf('Lotte Mart Vung Tau', 8), 13 * 28000 / 3)
  assert.equal(await dayOf('Tổng các điểm bán', 8), '364.000 13h')
  assert.equal(await dayOf('Gold Coast', 20), '336.000 12h', 'Registered shifts count too')
  await page.screenshot({ path: join(out, '3-all-flat.png') })
  await flatButton.click()
  near1(await dayOf('Tổng các điểm bán', 20), 1.2 * 5000000 / 28)
  await page.screenshot({ path: join(out, '3-all.png') })
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'All-branch view fits on a phone')
  await page.screenshot({ path: join(out, '3-all-phone.png') }); await page.setViewportSize({ width: 1600, height: 950 })
  await allRow('Gold Coast').getByRole('button').click(); await cell(full, '05/01').waitFor()
  await page.getByRole('button', { name: 'Công & lương' }).click()
  assert.ok((await line(full).innerText()).includes(fullPay)); assert.equal(JSON.stringify((await call('/work-schedule/wages')).data), wagesBefore)
  // Excel: same layout as the template, no pay in it.
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Xuất Excel' }).click()])
  const file = join(out, 'lich.xlsx'); await download.saveAs(file)
  const ExcelJS = (await import('exceljs')).default, book = new ExcelJS.Workbook()
  await book.xlsx.load(await readFile(file))
  const cells = []; book.worksheets[0].eachRow((row) => row.eachCell((c) => cells.push(String(c.value))))
  for (const text of ['STT', full.name, '06:30 - 14:30', 'OFF', 'X', 'Giờ tăng ca', 'TOTAL GIỜ CÔNG']) assert.ok(cells.includes(text), `Excel has ${text}`)
  assert.ok(!cells.some((text) => /lương|178571|5000000|25000/i.test(text)), 'No pay in the exported file')
  // The other branch shows its visitor and only its share; February reads nothing.
  await page.locator('.ws-bar select').first().selectOption('lotte-vt')
  await line(full).waitFor(); await line(away).waitFor()
  await page.getByText(/Các dòng tổng bên dưới chỉ tính/).waitFor()
  await page.getByRole('button', { name: 'Tháng trước' }).click()
  await line(away).waitFor(); assert.equal(await line(full).count(), 0)
  // The shift view shows the expected pay too.
  await page.getByRole('button', { name: 'Tháng sau' }).click(); await line(full).waitFor()
  await page.locator('.ws-bar select').first().selectOption('gold-coast'); await line(part).waitFor()
  await page.getByRole('button', { name: 'Lịch ca' }).click()
  assert.ok((await line(part).innerText()).includes('400.000đ'))
  assert.equal(await page.locator('.ws-scroll thead th').last().innerText(), 'Lương dự kiến')
  await page.locator('.ws-scroll').evaluate((node) => { node.scrollLeft = node.scrollWidth })
  await page.screenshot({ path: join(out, '5-shifts-pay.png') })
  // Clicking a visitor's name offers removal, which deletes only this branch's shifts. Home staff cannot be removed.
  const remove = line(away).locator('.ws-person')
  const awayDays = async () => Object.fromEntries((await call('/work-schedule?from=2027-01-01&to=2027-01-31')).data.filter((item) => item.employeeId === away.id).map((item) => [item.workDate, item.segments]))
  const awayBefore = await awayDays()
  await line(full).locator('.ws-person').click(); await dialog.getByText(/luôn có tên trong bảng/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: /Xóa/ }).count(), 0)
  await dialog.getByRole('button', { name: 'Đóng' }).click()
  if (await line(away).count() === 0) await page.getByLabel('Thêm người chi nhánh khác').selectOption(away.id)
  await remove.click(); await dialog.getByRole('button', { name: 'Xóa khỏi bảng' }).click(); await line(away).waitFor({ state: 'detached' })
  assert.deepEqual(await awayDays(), awayBefore)
  const elsewhere = seg('08:00', '12:00', 'lotte-vt')
  await call('/work-schedule', 'PUT', { entries: [['25', [elsewhere]], ['26', [seg('14:00', '22:00')]], ['27', [elsewhere, seg('14:00', '18:00')]]].map(([date, segments]) => ({ employeeId: away.id, workDate: `2027-01-${date}`, ...plan(segments) })) })
  await page.getByLabel('Thêm người chi nhánh khác').selectOption(away.id)
  await cell(away, '26/01').getByText('14:00-22:00').waitFor()
  await remove.click(); await dialog.getByText('2 ngày: 26/01, 27/01').waitFor()
  await page.screenshot({ path: join(out, '6-remove.png') })
  await dialog.getByRole('button', { name: 'Đóng' }).click(); await line(away).waitFor()
  await remove.click(); await dialog.getByRole('button', { name: 'Xóa 2 ngày và bỏ khỏi bảng' }).click()
  await line(away).waitFor({ state: 'detached' }); await line(full).waitFor()
  assert.deepEqual(await awayDays(), { ...awayBefore, '2027-01-25': [elsewhere], '2027-01-27': [elsewhere] })
  for (const date of ['25', '27']) await call('/work-schedule', 'DELETE', { employeeId: away.id, workDate: `2027-01-${date}` })
  await page.locator('.ws-bar select').first().selectOption('lotte-vt'); await line(away).waitFor()
  await page.getByRole('button', { name: 'Tháng trước' }).click(); await line(away).waitFor()
  // Failed save: tells the admin and restores the real schedule.
  await page.route('**/api/work-schedule', (route) => route.request().method() === 'PUT' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Mất kết nối."}' }) : route.continue())
  await brushes.getByRole('button', { name: 'OFF', exact: true }).click(); await cell(away, '01/12').click()
  await page.getByText(/Mất kết nối\. Lịch đã được tải lại/).waitFor()
  await cell(away, '01/12').waitFor(); assert.equal((await cell(away, '01/12').innerText()).trim(), '')
  await page.unroute('**/api/work-schedule')
  assert.equal(await untouched(), before, 'Registrations and attendance are untouched')
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'No sideways page scroll on a phone')
  await page.waitForTimeout(600); await page.screenshot({ path: join(out, '4-phone.png') })
  assert.ok(await page.locator('.ws-month button').last().evaluate((node) => node.getBoundingClientRect().right <= innerWidth), 'Controls fit on a phone')
  // Sending: a preview first, differences replaced unless unticked, then staff see it in their own schedule.
  await page.setViewportSize({ width: 1600, height: 950 })
  await page.locator('.ws-bar select').first().selectOption('gold-coast'); await page.locator('.ws-month input').fill('2027-01')
  await cell(full, '05/01').getByText('06:30-14:30').waitFor()
  const regsOf = async (person) => (await call('/attendance/registrations')).data.filter((item) => item.userId === person.id && item.workDate.startsWith('2027-01')).map((item) => `${item.workDate.slice(8)} ${item.startTime}-${item.endTime}`).sort()
  const openSend = async () => { await page.getByRole('button', { name: 'Gửi lịch cho nhân viên' }).click(); await dialog.waitFor() }
  await openSend()
  await dialog.getByText('8 ngày mới sẽ được gửi cho 3 người.').waitFor()
  await dialog.getByText('Đang đăng ký 09:00-17:00, bạn xếp 06:30-14:30').waitFor()
  await dialog.getByText('Chưa gửi được vì khác chi nhánh trong hồ sơ').waitFor()
  await page.waitForTimeout(300); await page.screenshot({ path: join(out, '5-send.png') })
  assert.equal(await untouched(), before, 'Opening the preview writes nothing')
  await dialog.getByRole('button', { name: 'Gửi 9 ngày' }).waitFor(); await dialog.getByLabel('Thay tất cả').uncheck()
  await dialog.getByRole('button', { name: 'Gửi 8 ngày' }).click()
  await page.getByText('Đã gửi 8 ngày làm cho nhân viên.').waitFor()
  assert.deepEqual(await regsOf(full), ['04 09:00-17:00', '05 06:30-14:30', '06 06:30-14:30', '11 06:30-14:30', '12 06:30-14:30', '13 06:30-14:30', '20 09:00-21:00'])
  await openSend()
  await dialog.getByText('Không có ngày mới nào cần gửi. 8 ngày đã có sẵn đúng ca này.').waitFor()
  await dialog.getByLabel('Thay tất cả').uncheck(); assert.ok(await dialog.getByRole('button', { name: 'Gửi 0 ngày' }).isDisabled())
  await dialog.getByLabel('Thay tất cả').check()
  await dialog.getByRole('button', { name: 'Gửi 1 ngày' }).click()
  await page.getByText('trong đó thay 1 ngày đã đăng ký').waitFor()
  assert.equal((await regsOf(full))[0], '04 06:30-14:30')
  assert.equal((await call('/work-schedule/send', 'POST', { days: [] }, leader)).status, 403)
  const staff = await open(await login('qa.full'), { width: 1300, height: 900 })
  await staff.goto(`${base}/#attendance`); await staff.getByText('06:30').first().waitFor({ state: 'attached' }).catch(() => {}); await staff.waitForTimeout(800)
  await staff.screenshot({ path: join(out, '6-staff.png'), fullPage: true })
  assert.equal(await staff.getByText('Lương dự kiến').count(), 0)
  // Staff who registered at another branch are listed there without any click and cannot be removed there.
  await page.route('**/api/attendance/registrations?*', async (route) => {
    const real = await (await route.fetch()).json()
    await route.fulfill({ json: [...real, { ...real[0], id: 'visit', userId: part.id, branchId: 'lotte-vt', workDate: '2027-01-28', startTime: '10:00', endTime: '15:00', status: 'approved' }, { ...real[0], id: 'clash', userId: away.id, branchId: 'lotte-vt', workDate: '2027-01-29', startTime: '08:00', endTime: '14:00', status: 'approved' }, { ...real[0], id: 'clash2', userId: away.id, branchId: 'lotte-vt', workDate: '2027-01-29', startTime: '13:00', endTime: '18:00', status: 'approved' }] })
  })
  await page.locator('.ws-bar select').first().selectOption('lotte-vt')
  await cell(part, '28/01').getByText('10:00-15:00').waitFor()
  await cell(part, '04/01').getByText('14:00-22:00').waitFor()
  await page.getByText(`Đăng ký bị trùng giờ nên chưa hiện, hãy tự xếp: ${away.name} ngày 29/01.`).waitFor()
  await line(part).locator('.ws-person').click(); await dialog.getByText(/có đăng ký ca tại .* ngày 28\/01/).waitFor()
  assert.equal(await dialog.getByRole('button', { name: /Xóa/ }).count(), 0)
  await dialog.getByRole('button', { name: 'Đóng' }).click()
  // Others never see the page.
  const other = await open(leader, { width: 1300, height: 800 })
  await other.goto(`${base}/#work-schedule`); await other.waitForTimeout(1500)
  assert.equal(await other.getByText('Xếp lịch làm').count(), 0)
  assert.deepEqual(errors, [])
  console.log('WORK_SCHEDULE_OK', out)
} catch (error) {
  await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: join(out, 'fail.png') }).catch(() => {})
  console.error('FAILED', out); throw error
} finally {
  await browser?.close(); await vite?.close(); lan.kill()
}
process.exit(0)
