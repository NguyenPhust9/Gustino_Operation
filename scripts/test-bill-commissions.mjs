import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import * as bill from '../src/lib/billCommission.ts'
import * as receiptDiscount from '../src/lib/receiptDiscount.ts'

function load(file, exports, dependencies = {}) {
  const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8') + `\nexport { ${exports.join(', ')} }`
  const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', js)((name) => dependencies[name] || (name.endsWith('/receiptDiscount') ? receiptDiscount : {}), module, module.exports)
  return module.exports
}
bill.setBillPolicies(bill.DECEMBER_BILL_POLICIES)
const commission = load('src/lib/commission.ts', [], { './billCommission': bill, './constants': { configuredProductPrice: (_, fallback) => fallback } })
const line = (productId, quantity = 1, unitPrice = 0, productName = '') => ({ productId, productName, quantity, unitPrice, total: quantity * unitPrice })
for (const [lines, expected, message] of [
  [[line('chestnut-110', 1, 33000)], 2000, '33K bag'],
  [[line('grilled-330', 1, 89000)], 5000, 'Bag id wins over an older price'],
  [[line('snow-500', 1, 169000)], 0, '500g pays nothing'],
  [[line('snow-1kg', 2, 330000)], 20000, 'Quantity multiplies'],
  [[line('chestnut-110', 3, 33000)], 6000, 'Three small bags are not a 95K tier'],
  [[line('chestnut-110', 1, 33000), line('cake-box', 2, 36000, 'Bánh hạt dẻ hộp 4 cái')], 2000, 'Cakes do not top up a tier'],
  [[line('chestnut-500', 1, 165000), line('chestnut-110', 1, 33000)], 2000, 'Mixed 500g'],
  [[line('custom-menu-tp-hd-300', 1, 95000, 'Hạt dẻ rang 300g')], 5000, 'New 300g id'],
  [[line('custom-menu-tp-hd-300', 1, 95000, 'Hạt dẻ rang 300g'.normalize('NFD'))], 5000, 'Decomposed Vietnamese'],
  [[line('custom-cake', 1, 95000, 'Bánh hạt dẻ rang')], 0, 'Cake at bag price'],
  [undefined, 0, 'No lines'],
]) assert.equal(bill.billBagCommission(lines), expected, message)
const receipts = [32999, 33000, 94999, 95000, 329999, 330000].map((totalAmount, i) => ({ id: `b${i}`, branchId: 'lotte-2310', businessDate: '2026-12-09', sellerId: 'seller', sellerName: 'A', totalAmount, totalQuantity: 4,
  createdAt: `2026-12-09T0${i}:00:00Z`,
  lines: [{ total: totalAmount, quantity: 1, allocationId: 'linked', productId: ['cake-box', 'chestnut-110', 'snow-110', 'grilled-330', 'chestnut-330', 'chestnut-1kg'][i] }] }))
const baseTotal = receipts.reduce((sum, r) => sum + r.totalAmount, 0)
const other = { ...receipts[0], id: 'other', sellerId: 'other', sellerName: 'B', totalAmount: 2000000 - baseTotal }
let calculated = bill.calculateBillCommissions([...receipts, { ...other, totalAmount: other.totalAmount - 1 }])
assert.ok(calculated.every((r) => r.commission === 0), 'Below branch threshold by 1: everyone receives zero')
calculated = bill.calculateBillCommissions([...receipts, other, receipts[0]])
assert.deepEqual(calculated.slice(0, 6).map((r) => r.commission), [0, 2000, 2000, 5000, 5000, 10000])
assert.equal(calculated.length, 7, 'Receipt id deduplicated')
assert.ok(calculated.every((r) => r.branchRevenue === 2000000 && r.qualified))
assert.equal(bill.calculateBillCommissions(receipts)[1].commission, 0, 'Deleting the late bill removes eligibility for earlier bills')
assert.equal(bill.calculateBillCommissions([...receipts, { ...other, branchId: 'gold-coast' }])[1].commission, 0, 'No cross branch gate')
assert.equal(bill.calculateBillCommissions([...receipts, { ...other, businessDate: '2026-12-10' }])[1].commission, 0, 'No cross day gate')
assert.equal(bill.calculateBillCommissions([{ ...other, totalAmount: 9000000, businessDate: '2027-01-01', lines: [line('chestnut-110', 1, 33000)] }])[0].commission, 2000, 'January reuses December target')
const carried = [{ branchId: 'x', month: '2027-03', dailyTarget: 3 }, { branchId: 'x', month: '2026-12', dailyTarget: 1 }, { branchId: 'y', month: '2027-01', dailyTarget: 9 }]
assert.deepEqual(['2026-11-30', '2026-12-31', '2027-02-28', '2027-03-01', '2028-01-01'].map((date) => bill.branchBillTarget('x', date, carried)), [0, 1, 1, 3, 3], 'Own month wins, else latest earlier month, never a later month or other branch')
assert.equal(bill.calculateBillCommissions([{ ...other, totalAmount: 9000000, sellerId: undefined }])[0].commission, 0, 'Unassigned receipts qualify day but do not pay an employee')
const user = { id: 'seller', name: 'A', role: 'staff', employmentType: 'part_time', branchId: 'gold-coast' }
const reward = commission.calculatePersonalKpiReward(user, [], [...receipts, other], '2026-12-01', '2026-12-31')
assert.equal(reward.reward, 24000, 'Payroll pays every whole bill once even after seller transfers branch')
assert.equal(reward.dailyBonus, 0); assert.equal(reward.weeklyBonus, 0)
const legacy = { ...receipts[0], branchId: 'gold-coast', businessDate: '2026-11-10', totalAmount: 500000, lines: [{ quantity: 1, total: 500000 }] }
assert.equal(commission.calculatePersonalKpiReward(user, [], [legacy], '2026-11-01', '2026-11-30').dailyBonus, 20000)

const admin = load('src/pages/AdminPage.tsx', ['buildDailyEmployeeKpiRows', 'buildCommissionRows'], {
  '../lib/commission': commission, '../lib/billCommission': bill,
  '../lib/constants': { BRANCHES: [], PRODUCTS: [] },
  '../lib/branches': { configuredBranchName: (id) => id },
  '../lib/access': { roleLabel: (role) => role },
})
const employee = { ...user, active: true, branchId: 'lotte-2310' }
const daily = admin.buildDailyEmployeeKpiRows([], [...receipts, other], [employee], [], '2026-12-01', '2026-12-31')
assert.equal(daily[0].dailyBonus, 24000); assert.equal(daily[0].progress, 100); assert.equal(daily[0].targetRevenue, 2000000)
const monthly = admin.buildCommissionRows([], [employee], [], [...receipts, other], {}, {}, '2026-12-01', '2026-12-31')
assert.equal(monthly[0].commission, 24000); assert.equal(monthly[0].weeklyBonus, 0)
const report = load('src/pages/ReportPage.tsx', ['buildEmployeeRows'], { '../lib/commission': commission, '../lib/billCommission': bill,
  '../lib/constants': { PRODUCTS: [], productById: () => undefined } })
const reportRows = report.buildEmployeeRows([], [], [], receipts.slice(0, 3), {}, '2026-12-09', [...receipts, other])
assert.equal(reportRows[0].commission, 4000, 'Shift pays only selected bills using full-day gate')
assert.equal(reportRows[0].kpi, 100)
const drilldown = load('src/lib/competitionDrilldown.ts', [], { './billCommission': bill, './commission': commission })
const sources = drilldown.buildEmployeeCompetitionRevenueSources([], [...receipts, other], { branchId: 'lotte-2310', employeeId: 'seller', employeeName: 'A', from: '2026-12-01', to: '2026-12-31' })
assert.equal(sources.length, 6, 'Linked POS bills are present in drilldown')
assert.equal(sources.reduce((sum, row) => sum + row.billCommission, 0), 24000, 'Per-bill detail agrees with payroll')
const payroll = load('src/pages/PayrollPage.tsx', ['buildPayslipRow'], { '../lib/payroll': { KITCHEN_PAYROLL_BRANCH: { id: 'kitchen' } }, '../lib/access': { employeePositionLabel: () => 'Staff' } })
const slip = payroll.buildPayslipRow(employee, [{ employeeId: user.id, publishedAt: '2026-12-31', kpiBonus: 12345 }], [], [], { [user.id]: 99999 })
assert.equal(slip.values.kpiBonus, 12345, 'Published payslip remains frozen')
console.log('BILL_COMMISSIONS_OK: boundaries, branch/day gates, per bill, duplicates, transfer, history, admin, report shift, published payroll')
