import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import * as bill from '../src/lib/billCommission.ts'
import * as receiptDiscount from '../src/lib/receiptDiscount.ts'

function load(file, mocks = {}) {
  const source = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
  const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', js)((name) => mocks[name] || {}, module, module.exports)
  return module.exports
}
const commission = load('src/lib/commission.ts', { './billCommission': bill, './receiptDiscount': receiptDiscount, './supabase': { supabase: null }, './constants': { configuredProductPrice: (_, price) => price } })
const admin = { id: 'a', role: 'admin' }
const targets = commission.branchPositionKpis('gold-coast').map((row) => ({ ...row, weekdayTarget: 900000, weekendTarget: 1200000, monthlyTarget: 25000000 }))
const raw = (rows) => rows.map((row) => ({ branch_id: row.branchId, position_key: row.position, weekday_target: row.weekdayTarget, weekend_target: row.weekendTarget, monthly_target: row.monthlyTarget }))
let read = async () => ({ data: [], error: null })
let writes = 0
let save = async (_name, input) => { writes++; return { data: raw(input.p_targets), error: null } }
const cloud = { from: () => ({ select: () => ({ abortSignal: () => read() }) }), rpc: (...args) => save(...args) }
const service = load('src/lib/kpiSettings.ts', { './commission': commission, './supabase': { supabase: cloud, shouldUseLanApi: () => false } })

assert.equal(commission.positionKpiFormula('gold-coast', 'staff', 'part_time').weekdayTarget, 500000)
await service.refreshKpiSettings(admin)
assert.equal(service.getKpiSettingsSnapshot().available, true)
for (const value of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1, '100']) {
  await assert.rejects(service.savePositionKpis(admin, 'gold-coast', targets.map((row, i) => i ? row : { ...row, weekdayTarget: value })))
}
await assert.rejects(service.savePositionKpis(admin, 'gold-coast', [targets[0], targets[0], targets[2]]))
await assert.rejects(service.savePositionKpis(admin, 'wrong', targets))
await assert.rejects(service.savePositionKpis({ ...admin, role: 'manager' }, 'gold-coast', targets))
assert.equal(writes, 0, 'Invalid or unauthorized writes must not call the server')

let resolveOld
read = () => new Promise((resolve) => { resolveOld = resolve })
const oldRead = service.refreshKpiSettings(admin, true)
await service.savePositionKpis(admin, 'gold-coast', targets)
resolveOld({ data: [], error: null }); await oldRead
assert.equal(commission.positionKpiFormula('gold-coast', 'staff', 'part_time').weekdayTarget, 900000, 'Old read must not undo successful save')
assert.equal(commission.positionKpiFormula('lotte-vt', 'staff', 'part_time').weekdayTarget, 600000, 'Other branches unchanged')
assert.equal(commission.positionKpiFormula('new-branch', 'staff', 'part_time').weekdayTarget, 500000, 'New branch keeps original fallback')
assert.equal(commission.employeePeriodRevenueTarget('gold-coast', 'staff', 'part_time'), 25000000)

const revenue = 900000
const user = { id: 'staff', role: 'staff', branchId: 'gold-coast', employmentType: 'part_time', name: 'Employee' }
const receipt = { sellerId: user.id, branchId: user.branchId, businessDate: '2026-11-10', lines: [{ total: revenue }] }
const reward = commission.calculatePersonalKpiReward(user, [], [receipt], '2026-11-10', '2026-11-10')
assert.equal(reward.dailyBonus, 20000, 'Payroll/personal KPI must use configured target and existing reward thresholds')
assert.equal(commission.dailyKpiBonus(110, 'staff', 'part_time'), 40000)

read = async () => ({ data: raw(targets), error: null })
service.clearKpiSettings()
await service.refreshKpiSettings(admin)
assert.equal(commission.branchPositionKpis('gold-coast')[0].monthlyTarget, 25000000, 'Fresh session loads server values')
const revision = service.getKpiSettingsSnapshot().revision
await service.refreshKpiSettings(admin, true)
assert.equal(service.getKpiSettingsSnapshot().revision, revision, 'Unchanged refresh must not reload payroll')
read = async () => ({ data: null, error: { code: '42501', message: 'denied' } })
await service.refreshKpiSettings(admin, true)
assert.ok(service.getKpiSettingsSnapshot().error)
assert.equal(commission.branchPositionKpis('gold-coast')[0].weekdayTarget, 900000, 'Network/permission errors retain last good values with warning')
save = async () => ({ data: null, error: { message: 'write failed' } })
await assert.rejects(service.savePositionKpis(admin, 'gold-coast', targets.map((row) => ({ ...row, weekdayTarget: 1000000 }))), /write failed/)
assert.equal(commission.branchPositionKpis('gold-coast')[0].weekdayTarget, 900000)

read = () => new Promise((resolve) => { resolveOld = resolve })
const oldUser = service.refreshKpiSettings(admin, true)
read = async () => ({ data: [], error: null })
await service.refreshKpiSettings({ id: 'new', role: 'staff' })
resolveOld({ data: raw(targets), error: null }); await oldUser
assert.equal(commission.branchPositionKpis('gold-coast')[0].weekdayTarget, 500000, 'Previous account response discarded')
service.clearKpiSettings()
read = async () => ({ data: null, error: { code: 'PGRST205' } })
await service.refreshKpiSettings(admin)
assert.equal(service.getKpiSettingsSnapshot().loaded, true)
assert.equal(service.getKpiSettingsSnapshot().available, false)
await assert.rejects(service.savePositionKpis(admin, 'gold-coast', targets))
console.log('KPI_SETTINGS_BEHAVIOR_OK')
