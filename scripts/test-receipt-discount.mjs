import assert from 'node:assert/strict'
import { calculateReceiptDiscount as calculate, receiptRevenueLines } from '../src/lib/receiptDiscount.ts'

assert.deepEqual(calculate(18000, 'percent', 10), { subtotalAmount: 18000, discountType: 'percent', discountValue: 10, discountAmount: 1800, totalAmount: 16200 })
assert.equal(calculate(18000, 'amount', 5000).totalAmount, 13000)
assert.equal(calculate(18000, 'percent', 100).totalAmount, 0)
assert.equal(calculate(18000, 'amount', 18000).totalAmount, 0)
assert.equal(calculate(18005, 'percent', 10).discountAmount, 1801, 'Half đồng rounds up')
assert.equal(calculate(18000, 'percent', 12.55).discountAmount, 2259)
assert.deepEqual(calculate(18000, 'amount', 0), calculate(18000, null, 0))
assert.equal(calculate(0, 'percent', 0).totalAmount, 0)
for (const [type, value] of [['percent', -1], ['percent', 101], ['percent', 1.001], ['percent', NaN], ['percent', Infinity], ['amount', 18001], ['amount', 0.5], ['amount', '100'], ['unknown', 5], [null, 1]]) {
  assert.throws(() => calculate(18000, type, value), `${type} ${value} must be rejected`)
}
const lines = [18000, 24000, 33000].map((total, i) => ({ productId: `item-${i}`, productName: 'Món', quantity: i+1, unitPrice: total/(i+1), total, ...(i === 1 ? { allocationId: 'bag' } : {}) }))
assert.equal(receiptRevenueLines({ lines, totalAmount: 75000 }), lines, 'Historical undiscounted invoices are unchanged')
for (const [type, value] of [['percent', 12.55], ['amount', 1], ['amount', 5000], ['percent', 100]]) {
  const totals = calculate(75000, type, value)
  const netLines = receiptRevenueLines({ lines, ...totals })
  assert.equal(Math.round(netLines.reduce((sum, line) => sum + line.total, 0)*100), totals.totalAmount*100)
  netLines.forEach((line,i) => {
    assert.ok(line.total >= 0 && line.total <= lines[i].total)
    assert.equal(line.quantity, lines[i].quantity)
    assert.equal(line.unitPrice, lines[i].unitPrice)
    assert.equal(line.allocationId, lines[i].allocationId)
  })
}
assert.deepEqual(lines.map((line) => line.total), [18000,24000,33000], 'Revenue allocation must not mutate receipt print amounts')
console.log('RECEIPT_DISCOUNT_OK')
