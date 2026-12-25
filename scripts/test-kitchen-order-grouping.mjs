import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import ts from 'typescript'

const source = await readFile(new URL('../src/lib/supplyRequests.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const calls = []
const supabase = { from: () => ({ update: (row) => ({
  in: async (_c, ids) => { calls.push([row.status, ids]); return { error: null } },
  eq: async (_c, id) => { calls.push([row.status, [id]]); return { error: null } },
}) }) }
const lib = { exports: {} }
new Function('require', 'module', 'exports', code)(() => ({ supabase, shouldUseLanApi: () => false }), lib, lib.exports)
const { groupSupplyOrders, compareSupplyOrdersByDelivery, updateSupplyRequestsStatus } = lib.exports

const row = (id, patch = {}) => ({ id, branchId: 'a', productName: id, quantity: 1, unit: 'kg', note: '', requestedBy: 'u1', requestedByName: 'A',
  status: 'pending', createdAt: '2026-12-25T01:00:00Z', requestedDeliveryDate: '2026-12-26', requestedDeliveryPeriod: 'noon', ...patch })
const orders = groupSupplyOrders([
  row('1'), row('2'),
  row('3', { createdAt: '2026-12-25T01:00:01Z' }),
  row('4', { branchId: 'b' }),
  row('5', { requestedBy: 'u2' }),
  row('6', { requestedDeliveryPeriod: 'morning' }),
  row('7', { requestedDeliveryDate: undefined, requestedDeliveryPeriod: undefined }),
])
assert.deepEqual(orders.map((o) => o.items.map((i) => i.id)), [['1', '2'], ['3'], ['4'], ['5'], ['6'], ['7']])
const sorted = orders.sort(compareSupplyOrdersByDelivery)
assert.equal(sorted[0].items[0].id, '6', 'Buổi sáng phải đứng trước buổi trưa')
assert.equal(sorted.at(-1).items[0].id, '7', 'Đơn chưa hẹn ngày đứng cuối')
assert.ok(sorted.findIndex((o) => o.items[0].id === '1') < sorted.findIndex((o) => o.items[0].id === '3'), 'Cùng lịch: đặt trước làm trước')
await updateSupplyRequestsStatus({}, ['1', '2'], 'acknowledged')
await updateSupplyRequestsStatus({}, [], 'cancelled')
assert.deepEqual(calls, [['acknowledged', ['1', '2']]], 'Cả phiếu chỉ được dùng một lệnh cập nhật')
console.log('KITCHEN_ORDER_GROUPING_OK')
