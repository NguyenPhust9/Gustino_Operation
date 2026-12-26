import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
const data = await mkdtemp(join(tmpdir(), 'gustino-bill-lan-'))
const probe = createServer()
await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))
const base = `http://127.0.0.1:${port}/api`
let server
async function start() {
  server = spawn(process.execPath, ['scripts/lan-server.mjs'], { cwd: new URL('../', import.meta.url), env: { ...process.env, GUSTINO_API_PORT: String(port), GUSTINO_DATA_DIR: data }, windowsHide: true, stdio: 'ignore' })
  for (let i = 0; i < 80; i++) {
    if (server.exitCode !== null) throw new Error('LAN exited')
    if (await fetch(`${base}/health`).then((r) => r.ok).catch(() => false)) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('LAN timeout')
}
async function stop() { const done = once(server, 'exit'); server.kill(); await done }
async function login(username) {
  const r = await fetch(`${base}/attendance/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password: '123456' }) })
  assert.equal(r.status, 200); return r.json()
}
const headers = (u) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${u.authToken}` })
const put = (u, policy) => fetch(`${base}/branch-bill-policies`, { method: 'PUT', headers: headers(u), body: JSON.stringify(policy) })
const policy = { branchId: 'lotte-2310', month: '2026-12', dailyTarget: 2000000 }
const readOwn = async (u, from = '2026-12-01', to = '2026-12-31') => {
  const r = await fetch(`${base}/my-bill-commissions?${new URLSearchParams({ from, to })}`, { headers: headers(u) })
  assert.equal(r.status, 200); return r.json()
}
try {
  await start()
  const admin = await login('admin'), staff = await login('nhanvien'), manager = await login('quanly')
  assert.equal((await fetch(`${base}/branch-bill-policies`)).status, 401)
  assert.equal((await fetch(`${base}/my-bill-commissions?from=2026-12-01&to=2026-12-31`, { headers: { 'X-User-Id': staff.id, 'X-User-Role': 'admin' } })).status, 401)
  for (const u of [staff, manager]) assert.equal((await put(u, policy)).status, 403)
  for (const bad of [null, {}, { ...policy, month: '2026-13' }, { ...policy, month: '2026-11' }, { ...policy, branchId: 'missing' }, ...[0,-1,1.5,'100',Number.MAX_SAFE_INTEGER+1].map((n) => ({ ...policy, dailyTarget: n }))]) assert.equal((await put(admin, bad)).status, 400)
  assert.equal((await put(admin, policy)).status, 200)
  const amounts = [32999,33000,94999,95000,329999,330000,1084003]
  for (let i=0;i<amounts.length;i++) {
    const payload = { id: `bill-${i}`, code: `TEST-${i}`, branchId: policy.branchId, businessDate: '2026-12-09', sellerId: i === 6 ? manager.id : staff.id,
      sellerName: i === 6 ? 'Other' : 'Staff', totalAmount: amounts[i], totalQuantity: 4,
      lines: [{ productId: ['cake-box','chestnut-110','snow-110','grilled-330','chestnut-330','chestnut-1kg','chestnut-1kg'][i], quantity: 1, unitPrice: amounts[i], total: amounts[i] }] }
    const r = await fetch(`${base}/sales-receipts`, { method: 'POST', headers: headers(admin), body: JSON.stringify(payload) })
    assert.equal(r.status,200)
  }
  let own = await readOwn(staff)
  assert.equal(own.length,6); assert.equal(own.reduce((s,r)=>s+r.commission,0),24000)
  assert.deepEqual([...own].sort((a,b)=>a.totalAmount-b.totalAmount).map((r)=>r.commission),[0,2000,2000,5000,5000,10000])
  assert.ok(own.every((r)=>!('sellerName' in r) && !('branchRevenue' in r)), 'Only own receipt fields exposed')
  assert.equal((await put(admin,{...policy,dailyTarget:2000001})).status,200)
  own=await readOwn(staff); assert.equal(own.reduce((s,r)=>s+r.commission,0),0)
  const disk=JSON.parse(await readFile(join(data,'lan-store.json'),'utf8'))
  assert.equal(disk.branchBillPolicies.find((r)=>r.branchId===policy.branchId).dailyTarget,2000001)
  await stop(); await start()
  const freshStaff=await login('nhanvien'), freshAdmin=await login('admin')
  assert.equal((await readOwn(freshStaff)).reduce((s,r)=>s+r.commission,0),0,'Persisted target survives restart')
  assert.equal((await put(freshAdmin,policy)).status,200)
  assert.equal((await readOwn(freshStaff)).reduce((s,r)=>s+r.commission,0),24000)
  assert.equal((await fetch(`${base}/my-bill-commissions?from=2026-02-30&to=2026-12-31`, { headers: headers(freshStaff) })).status,400)
  console.log('BILL_COMMISSION_LAN_OK')
} finally { if (server && server.exitCode === null) await stop() }
