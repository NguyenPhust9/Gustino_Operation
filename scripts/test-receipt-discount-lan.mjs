import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
const data = await mkdtemp(join(tmpdir(), 'gustino-discount-lan-'))
const probe = createServer()
await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
const port = probe.address().port
await new Promise((resolve) => probe.close(resolve))
const base = `http://127.0.0.1:${port}/api`
let server
async function start() {
  server = spawn(process.execPath, ['scripts/lan-server.mjs'], { cwd: new URL('../', import.meta.url), env: { ...process.env, GUSTINO_API_PORT: String(port), GUSTINO_DATA_DIR: data }, windowsHide: true, stdio: 'ignore' })
  for (let i=0; i<80; i++) {
    if (server.exitCode !== null) throw new Error('LAN exited')
    if (await fetch(`${base}/health`).then((r)=>r.ok).catch(()=>false)) return
    await new Promise((resolve)=>setTimeout(resolve,100))
  }
  throw new Error('LAN timeout')
}
async function stop() { const done=once(server,'exit'); server.kill(); await done }
async function login() {
  const r=await fetch(`${base}/attendance/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'123456'})})
  assert.equal(r.status,200); return r.json()
}
const headers=(u)=>({'Content-Type':'application/json',Authorization:`Bearer ${u.authToken}`})
const post=(u,p)=>fetch(`${base}/sales-receipts`,{method:'POST',headers:headers(u),body:JSON.stringify(p)})
const receipt={id:'discount-1',code:'DISCOUNT-1',branchId:'lotte-2310',businessDate:'2026-12-22',sellerName:'Discount QA',totalAmount:1,
  lines:[{productId:'chestnut-110',productName:'Món',quantity:2,unitPrice:18000,total:36000}],discountType:'percent',discountValue:10,
  stockMovements:[{id:'discount-stock-1',productId:'chestnut-cooked-kg',quantity:0.22}]}
try {
  await start()
  const admin=await login()
  let r=await post(admin,receipt)
  assert.equal(r.status,200)
  let saved=await r.json()
  assert.equal(saved.totalAmount,32400,'Server recomputes net amount')
  assert.equal(saved.subtotalAmount,36000)
  assert.equal(saved.discountAmount,3600)
  assert.equal(saved.lines[0].total,36000)
  r=await post(admin,{...receipt,discountValue:50})
  assert.deepEqual(await r.json(),saved,'Retry returns original persisted discount')
  r=await post(admin,{...receipt,id:'discount-2',code:'DISCOUNT-2',discountType:'amount',discountValue:5000,stockMovements:[]})
  assert.equal(r.status,200); assert.equal((await r.json()).totalAmount,31000)
  r=await post(admin,{...receipt,id:'discount-3',code:'DISCOUNT-3',discountValue:100,stockMovements:[]})
  assert.equal(r.status,200); assert.equal((await r.json()).totalAmount,0,'100% must not fall back to gross amount')
  for (const value of [-1,101,1.001,'10']) assert.equal((await post(admin,{...receipt,id:`invalid-${value}`,code:`INVALID-${value}`,discountValue:value})).status,400)
  assert.equal((await post(admin,{...receipt,id:'over',code:'OVER',discountType:'amount',discountValue:36001})).status,400)
  let disk=JSON.parse(await readFile(join(data,'lan-store.json'),'utf8'))
  assert.equal(disk.salesReceipts.filter((r)=>r.id.startsWith('discount-')).length,3)
  assert.equal(disk.movements.filter((m)=>m.documentId===receipt.id).length,1,'Retry deducts stock once')
  await stop(); await start()
  const freshAdmin=await login()
  r=await fetch(`${base}/sales-receipts?branchId=lotte-2310&date=2026-12-22`,{headers:headers(freshAdmin)})
  saved=(await r.json()).find((r)=>r.id===receipt.id)
  assert.equal(saved.discountValue,10); assert.equal(saved.totalAmount,32400)
  assert.equal((await fetch(`${base}/sales-receipts/${receipt.id}`,{method:'DELETE',headers:headers(freshAdmin)})).status,200)
  disk=JSON.parse(await readFile(join(data,'lan-store.json'),'utf8'))
  assert.equal(disk.movements.filter((m)=>m.documentId===receipt.id).length,0,'Delete restores stock')
  console.log('RECEIPT_DISCOUNT_LAN_OK')
} finally { if(server && server.exitCode===null) await stop() }
