// Calls the image handler directly with a made-up key. Sends nothing anywhere.
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
process.env.N8N_API_SECRET = 'qa-key'
delete process.env.N8N_REPORT_WEBHOOK_TOKEN
delete process.env.N8N_ORDER_WEBHOOK_TOKEN
const { default: handler } = await import('../api/n8n/order-image.ts')
const out = await mkdtemp(join(tmpdir(), 'gustino-order-image-'))
async function call(body, headers = { 'x-api-key': 'qa-key' }, method = 'POST') {
  const result = { headers: {} }
  const response = { setHeader: (k, v) => { result.headers[k] = v }, status: (code) => { result.status = code; return response }, json: (data) => { result.data = data }, send: (data) => { result.data = data } }
  await handler({ method, headers, body }, response)
  return result
}
const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })
const item = (name, quantity, unit, note = '') => ({ name, quantity, unit, note })
const order = { event: 'order.created', code: '29122026-001', branchId: 'lotte-vt', branch: 'Lotte Mart Vũng Tàu', orderedBy: 'Phạm Thị Quỳnh Như', orderedAt: `${today}T09:11:00+07:00`, deliveryDate: today, deliveryPeriod: 'Sáng',
  items: [item('Túi đựng hạt dẻ 100gram', 500, 'cái'), item('Bánh hạt dẻ', 100, 'cái'), item('Túi đựng hạt dẻ 300gram', 500, 'cái'), item('Chuối chiên', 30, 'cái'), item('Hạt dẻ rang', 15, 'túi')] }
const many = { ...order, branch: 'Chi nhánh có tên rất là dài để thử xuống dòng cho chắc', deliveryDate: '', items: Array.from({ length: 25 }, (_, i) => item(i % 5 ? `Món số ${i}` : 'Tên món rất dài cần phải xuống dòng để không đè lên số lượng', i + 0.5, 'thùng', i % 4 ? '' : 'Cần trước 9 giờ sáng, loại A, đóng gói riêng từng phần rồi ghi tên chi nhánh lên')) }
for (const [name, body] of Object.entries({ card: order, one: { ...order, items: [order.items[4]] }, many, text: JSON.stringify(order) })) {
  const result = await call(body)
  assert.equal(result.status, 200, JSON.stringify(result.data))
  assert.equal(result.headers['Content-Type'], 'image/png')
  assert.equal(result.data.subarray(1, 4).toString(), 'PNG')
  assert.equal(result.data.readUInt32BE(16), 1080)
  await writeFile(join(out, `${name}.png`), result.data)
}
assert.equal((await call(order, {})).status, 401)
assert.equal((await call(order, { 'x-api-key': 'wrong' })).status, 401)
assert.equal((await call(order, undefined, 'GET')).status, 405)
assert.equal((await call(order, { 'x-gustino-order-token': 'order-key' })).status, 401, 'Refused while the server has no order key')
process.env.N8N_ORDER_WEBHOOK_TOKEN = 'order-key'
assert.equal((await call(order, { 'x-gustino-order-token': 'order-key' })).status, 200)
assert.equal((await call(order, { 'x-gustino-order-token': 'wrong' })).status, 401)
for (const bad of [null, '{', {}, { ...order, items: [] }, { ...order, items: [null] }, { ...order, items: Array(61).fill(order.items[0]) }]) assert.equal((await call(bad)).status, 400)
console.log('ORDER_IMAGE_OK', out)
