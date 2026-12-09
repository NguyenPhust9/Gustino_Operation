import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'

const data = await mkdtemp(join(tmpdir(), 'gustino-kpi-lan-'))
const probe = createServer()
await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))
const base = `http://127.0.0.1:${port}`
let server
async function start() {
  server = spawn(process.execPath, ['scripts/lan-server.mjs'], { cwd: new URL('../', import.meta.url),
    env: { ...process.env, GUSTINO_API_PORT: String(port), GUSTINO_DATA_DIR: data }, windowsHide: true, stdio: 'ignore' })
  for (let i = 0; i < 80; i++) {
    if (server.exitCode !== null) throw new Error('LAN server exited before ready')
    if (await fetch(`${base}/api/health`).then((r) => r.ok).catch(() => false)) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('LAN startup timed out')
}
async function stop() { const exited = once(server, 'exit'); server.kill(); await exited }
async function login(username) {
  const result = await fetch(`${base}/api/attendance/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: '123456' }) })
  assert.equal(result.status, 200)
  return result.json()
}
const headers = (user) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${user.authToken}` })
const targets = ['pg_part_time', 'pg_full_time', 'shift_leader'].map((position) => ({ branchId: 'gold-coast', position, weekdayTarget: 1000000, weekendTarget: 1500000, monthlyTarget: 28000000 }))
const write = (head, payload) => fetch(`${base}/api/position-kpi-targets`, { method: 'PUT', headers: head, body: JSON.stringify(payload) })
try {
  await start()
  const admin = await login('admin')
  const staff = await login('nhanvien')
  const manager = await login('quanly')
  assert.equal((await fetch(`${base}/api/position-kpi-targets`)).status, 401)
  assert.equal((await write({ 'Content-Type': 'application/json', 'X-User-Id': admin.id, 'X-User-Role': 'admin' }, { branchId: 'gold-coast', targets })).status, 401)
  for (const user of [staff, manager]) assert.equal((await write(headers(user), { branchId: 'gold-coast', targets })).status, 403)
  for (const payload of [null, {}, { branchId: 'missing', targets }, { branchId: 'gold-coast', targets: [targets[0], targets[0], targets[2]] },
    ...[0, -1, 2.5, '100', Number.MAX_SAFE_INTEGER + 1].map((value) => ({ branchId: 'gold-coast', targets: targets.map((row, i) => i ? row : { ...row, weekdayTarget: value }) }))]) {
    assert.equal((await write(headers(admin), payload)).status, 400)
  }
  assert.equal((await write(headers(admin), { branchId: 'gold-coast', targets })).status, 200)
  const staffRead = await fetch(`${base}/api/position-kpi-targets`, { headers: headers(staff) }).then((r) => r.json())
  assert.deepEqual(staffRead, targets)
  const other = targets.map((row) => ({ ...row, branchId: 'lotte-vt', weekdayTarget: 600000 }))
  assert.equal((await write(headers(admin), { branchId: 'lotte-vt', targets: other })).status, 200)
  const disk = JSON.parse(await readFile(join(data, 'lan-store.json'), 'utf8'))
  assert.equal(disk.positionKpiTargets.length, 6)
  assert.equal(disk.positionKpiTargets.find((row) => row.branchId === 'gold-coast').weekdayTarget, 1000000)
  await stop(); await start()
  const relogin = await login('admin')
  const afterRestart = await fetch(`${base}/api/position-kpi-targets`, { headers: headers(relogin) }).then((r) => r.json())
  assert.deepEqual(afterRestart, disk.positionKpiTargets, 'Settings survive process restart')
  console.log('KPI_SETTINGS_LAN_OK')
} finally {
  if (server && server.exitCode === null) await stop()
}
