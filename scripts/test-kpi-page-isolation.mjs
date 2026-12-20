import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate as tick } from 'node:timers/promises'
import * as jsx from 'react/jsx-runtime'
import ts from 'typescript'

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8')
function load(file, mocks) {
  const code = ts.transpileModule(read(file), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', code)((name) => {
    assert.ok(name in mocks, `Unexpected dependency ${name}`)
    return mocks[name]
  }, module, module.exports)
  return module.exports
}
function nodes(node) {
  if (!node || typeof node !== 'object') return []
  if (Array.isArray(node)) return node.flatMap(nodes)
  return [node, ...nodes(node.props?.children)]
}
function content(node) {
  if (node == null || typeof node === 'boolean') return ''
  if (Array.isArray(node)) return node.map(content).join('')
  return typeof node === 'object' ? content(node.props?.children) : String(node)
}
function findAst(node, predicate) {
  if (predicate(node)) return node
  return ts.forEachChild(node, (child) => findAst(child, predicate))
}
const user = { id: 'staff-1', role: 'staff', branchId: 'gold-coast' }
const ready = { scope: user.id, loaded: true, available: true, error: '', revision: 1 }
let position = { ...ready }, bill = { ...ready }
let effects = 0, refreshes = 0, clears = 0
const positionService = {
  getKpiSettingsSnapshot: () => position, kpiSettingsScope: (u) => u.id,
  subscribeKpiSettings() {}, clearKpiSettings() { clears++ },
  refreshKpiSettings: async (_user, force) => { assert.equal(force, true); position = { ...ready }; refreshes++ },
}
const billService = {
  getBillSettingsSnapshot: () => bill, subscribeBillSettings() {}, clearBillSettings() { clears++ },
  refreshBillSettings: async (_user, force) => { assert.equal(force, true); bill = { ...ready }; refreshes++ },
}
const boundary = load('src/components/KpiConfigurationBoundary.tsx', {
  react: { useSyncExternalStore: (_sub, get) => get(), useEffect() { effects++ } },
  'react/jsx-runtime': jsx, '../lib/kpiSettings': positionService, '../lib/billCommissionSettings': billService,
})
// Execute the actual route predicate from App, so adding management here regresses this test.
const app = ts.createSourceFile('App.tsx', read('src/App.tsx'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const wrapper = findAst(app, (n) => ts.isJsxOpeningElement(n) && n.tagName.getText(app) === 'KpiConfigurationBoundary')
assert.ok(wrapper)
const required = wrapper.attributes.properties.find((n) => n.name?.getText(app) === 'required').initializer.expression
const routeRequiresKpi = new Function('page', `return (${required.getText(app)})`)
const child = jsx.jsx('main', { children: 'Page data' })
function renderRoute(page) {
  const result = boundary.KpiConfigurationBoundary({ user, required: routeRequiresKpi(page), children: child })
  return typeof result?.type === 'function' ? result.type(result.props) : result
}
for (const state of [
  { ...ready, loaded: false, available: false },
  { ...ready, available: false, error: 'Missing bill policy table' },
  { ...ready, loaded: false, available: false, error: 'Network timeout' },
  { ...ready, scope: 'previous-account' },
]) {
  bill = state
  for (const page of ['management', 'manager-business', 'manager-revenue', 'manager-inventory',
    'manager-attendance', 'dashboard', 'my-timesheet', 'admin-accounts', 'manager-requests']) {
    assert.equal(renderRoute(page), child, `${page} remains accessible: ${state.error}`)
  }
  for (const page of ['manager-payroll', 'report']) {
    assert.ok(!nodes(renderRoute(page)).includes(child), `${page} cannot export/write uncalculated commission`)
  }
}
// Navigation within ManagementPage is local state, so the guard must be INSIDE the commission tab.
const admin = ts.createSourceFile('Admin.tsx', read('src/pages/AdminPage.tsx'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const guard = findAst(admin, (n) => ts.isJsxElement(n) && n.openingElement.tagName.getText(admin) === 'KpiFeatureBoundary')
assert.ok(guard)
let condition = guard.parent
while (ts.isParenthesizedExpression(condition)) condition = condition.parent
assert.ok(ts.isBinaryExpression(condition))
assert.equal(condition.left.getText(admin), "activeSection === 'commission'")
assert.ok(findAst(guard, (n) => ts.isIdentifier(n) && n.text === 'exportKpiEvidenceExcel'), 'Exports are inside the feature guard')
assert.doesNotMatch(guard.getText(admin), /activeSection === '(inventory|attendance|staff|revenue)'/)
bill = { ...ready, available: false, error: 'Missing bill policy table' }
const beforeEffects = effects
let feature = boundary.KpiFeatureBoundary({ user, children: child })
assert.match(content(feature), /Missing bill policy table/)
await nodes(feature).find((n) => n.type === 'button').props.onClick()
assert.equal(refreshes, 2)
feature = boundary.KpiFeatureBoundary({ user, children: child })
assert.ok(nodes(feature).includes(child), 'Successful retry restores commission without logout')
assert.equal(effects, beforeEffects, 'Feature guard does not start/stop global synchronization on tab changes')
assert.equal(clears, 0)
bill = { ...ready } // A successful empty policy query is available; no invented setup failure.
assert.ok(nodes(boundary.KpiFeatureBoundary({ user, children: child })).includes(child))
position = { ...ready, loaded: false, error: 'Position settings unavailable' }
assert.equal(renderRoute('management'), child)
assert.match(content(boundary.KpiFeatureBoundary({ user, children: child })), /Position settings unavailable/)
position = { ...ready }

// Execute the actual timesheet load and rendered markup with independent attendance/reward services.
let slots = [], cursor = 0, loadPage, tree, attendanceError = ''
let rewardRead = async () => { throw new Error('Missing bill commission RPC') }
const hooks = {
  useState(initial) {
    const i = cursor++
    if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
    return [slots[i], (value) => { slots[i] = typeof value === 'function' ? value(slots[i]) : value }]
  },
  useMemo: (fn) => fn(), useEffect() {}, useCallback: (fn) => { loadPage = fn; return fn },
}
const record = { userId: user.id, workDate: '2026-12-09', scheduledStart: '09:00', scheduledEnd: '17:00',
  totalHours: 8, workDayCredit: 1, attendanceRecordId: 'record-1', registrationId: 'reg-1', lateMinutes: 0, status: 'completed' }
let legacyReads = 0
const { MyTimesheetPage } = load('src/pages/MyTimesheetPage.tsx', {
  react: hooks, 'react/jsx-runtime': jsx,
  '../lib/billCommissionSettings': { ...billService, fetchMyBillReward: (...args) => rewardRead(...args) },
  '../lib/kpiSettings': positionService,
  '../lib/billCommission': { BILL_COMMISSION_START: '2026-12-01', usesBillCommission: (_id, date) => date >= '2026-12-01' },
  '../components/KpiConfigurationBoundary': { useKpiSettingsRevision: () => '1:1' },
  '../lib/dates': { localDateKey: () => '2026-12-09' },
  '../lib/commission': { calculatePersonalKpiReward: () => ({ revenue: 500000, dailyBonus: 20000, weeklyBonus: 0, reward: 20000, achievedDays: 1 }) },
  '../lib/salesReceipts': { fetchSalesReceiptsRange: async () => { legacyReads++; return [] } },
  '../lib/shiftLedger': { fetchBagAllocations: async () => [] },
  '../lib/attendance': {
    fetchWorkShifts: async () => [], fetchShiftRegistrations: async () => [],
    fetchAttendanceRecords: async () => { if (attendanceError) throw new Error(attendanceError); return [record] },
    buildAttendanceDetailRows: (_regs, rows) => rows, permittedBranchIds: () => [user.branchId],
    withAttendanceReadDeadline: (fn) => Promise.resolve().then(fn),
  },
})
function renderTimesheet() { cursor = 0; tree = MyTimesheetPage({ user }); return tree }
function rewardCard() { return nodes(tree).find((n) => n.type === 'article' && /Hoa hồng bill|Thưởng KPI/.test(content(n))) }
function assertAttendance() {
  assert.ok(nodes(tree).some((n) => n.props?.className === 'tsheet-calendar'))
  assert.ok(nodes(tree).some((n) => n.type === 'article' && content(n) === 'Tổng giờ8g'))
  assert.ok(!nodes(tree).some((n) => n.props?.className === 'feedback-bar'))
}
renderTimesheet(); await loadPage(); renderTimesheet()
assertAttendance()
assert.match(content(rewardCard()), /Missing bill commission RPC/)
assert.equal(content(nodes(rewardCard()).find((n) => n.type === 'strong')), '—', 'Unavailable reward must not be displayed as zero')
let resolveReward
rewardRead = () => new Promise((resolve) => { resolveReward = resolve })
const pending = loadPage(); await tick(); renderTimesheet()
assertAttendance()
assert.match(content(rewardCard()), /Đang tải hoa hồng/)
resolveReward({ revenue: 100000, reward: 5000, achievedDays: 1,
  bills: [{ id: 'bill-12345678', branchId: user.branchId, businessDate: '2026-12-09', totalAmount: 100000,
    commission: 5000, qualified: true }] })
await pending; renderTimesheet()
nodes(rewardCard()).find((n) => n.props?.className === 'tsheet-reward-open').props.onClick()
renderTimesheet()
const detail = nodes(tree).find((n) => n.props?.role === 'dialog')
assert.ok(detail, 'Clicking commission opens a dialog')
assert.match(content(detail), /bill-123/)
assert.match(content(detail), /100\.000/)
nodes(detail).find((n) => n.props?.['aria-label'] === 'Đóng chi tiết hoa hồng').props.onClick()
renderTimesheet()
assert.ok(!nodes(tree).some((n) => n.props?.role === 'dialog'), 'Close button hides detail')
assert.match(content(rewardCard()), /5\.000đ/)
assert.doesNotMatch(content(rewardCard()), /Missing|Thử lại/)
attendanceError = 'Attendance query failed'
rewardRead = async () => ({ revenue: 100000, reward: 5000, achievedDays: 1 })
await loadPage(); renderTimesheet()
assert.match(content(nodes(tree).find((n) => n.props?.className === 'feedback-bar')), /Attendance query failed/)
assert.match(content(rewardCard()), /5\.000đ/, 'Attendance failure does not invalidate independently loaded reward')
attendanceError = ''
nodes(tree).find((n) => n.props?.['aria-label'] === 'Tháng trước').props.onClick()
renderTimesheet(); await loadPage(); renderTimesheet()
assert.match(content(rewardCard()), /20\.000đ/)
assert.equal(legacyReads, 1, 'Historical month keeps legacy reward calculation')
console.log('KPI_PAGE_ISOLATION_OK: routes, feature retry, attendance/RPC error isolation, slow RPC and historical rewards')
