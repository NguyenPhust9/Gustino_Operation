import { useEffect, useMemo, useRef, useState } from 'react'
import { fetchAttendanceRecords, fetchEmployees, fetchShiftRegistrations, fetchWorkShifts } from '../lib/attendance'
import { employeePositionLabel } from '../lib/access'
import { useConfiguredBranches } from '../lib/branches'
import { addLocalDateKeyDays, localDateKey, localDateKeyWeekday } from '../lib/dates'
import { isCurrentStaff } from '../lib/employmentStatus'
import { KITCHEN_PAYROLL_BRANCH, payrollBranchId } from '../lib/payroll'
import {
  branchDayTotals, dayCost, FLAT_HOURLY_RATE, compareWithRegistrations, sendWorkSchedule, clearWorkScheduleDay, DEFAULT_HOURS_PER_DAY, fillEmptyWorkSchedule, fetchBranchDailyRevenue, fetchRegisteredShifts, fetchScheduleWages, fetchWorkSchedule,
  planFromRegistrations, paidByHour, planHours, resolveWage, saveScheduleWages, saveWorkSchedule, validatePlan, wageGroup, WAGE_GROUP_LABELS,
  type DayPlan, type ScheduleWage, type SendDay, type WageGroup, type WorkScheduleEntry,
} from '../lib/workSchedule'
import { buildWorkScheduleWorkbook, planTone } from '../lib/workScheduleWorkbook'
import type { AppUser, EmployeeProfile } from '../types'
import { WorkScheduleAllBranches } from './WorkScheduleAllBranches'
import './WorkSchedulePage.css'

const WEEKDAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']
const TEMPLATE_SHIFTS = ['06:30-14:30', '08:00-16:00', '14:00-22:00']
const GROUPS: WageGroup[] = ['leader', 'full_time', 'part_time']
const ERASE = 'erase'
const OFF: DayPlan = { status: 'OFF', segments: [], extraHours: 0, note: '' }
type Brush = null | typeof ERASE | DayPlan
type Editing = { employeeId: string; date: string }

const keyOf = (employeeId: string, date: string) => `${employeeId}|${date}`
const money = (value: number) => `${Math.round(value).toLocaleString('vi-VN')}đ`
const decimal = (value: number) => value.toLocaleString('vi-VN', { maximumFractionDigits: 2 })
const shortDate = (date: string) => `${date.slice(8)}/${date.slice(5, 7)}`
const shiftMonth = (period: string, step: number) => {
  const date = new Date(`${period}-15T12:00:00Z`)
  date.setUTCMonth(date.getUTCMonth() + step)
  return date.toISOString().slice(0, 7)
}
const mondayOf = (date: string) => addLocalDateKeyDays(date, -((localDateKeyWeekday(date) + 6) % 7))
const errorText = (reason: unknown, fallback: string) => reason instanceof Error && reason.message ? reason.message : fallback

export function WorkSchedulePage({ user }: { user: AppUser }) {
  const configured = useConfiguredBranches({ user })
  const branches = useMemo(() => [...configured.filter((branch) => branch.id !== KITCHEN_PAYROLL_BRANCH.id), KITCHEN_PAYROLL_BRANCH], [configured])
  const [period, setPeriod] = useState(() => localDateKey().slice(0, 7))
  const [chosenBranch, setChosenBranch] = useState('')
  const branchId = branches.some((branch) => branch.id === chosenBranch) ? chosenBranch : branches[0].id
  const [view, setView] = useState<'shift' | 'pay' | 'all'>('shift')
  /** Tính thử mọi người cùng một mức giờ. Chỉ đổi số tiền trên màn hình, không lưu và không đổi mức lương đã nhập. */
  const [flat, setFlat] = useState(false)
  const flatRate = flat ? FLAT_HOURLY_RATE : null
  const [employees, setEmployees] = useState<EmployeeProfile[] | null>(null)
  const [shiftTimes, setShiftTimes] = useState<Array<{ branchId: string; time: string }>>([])
  /** `saved` là ô admin tự xếp; `registered` là ca nhân viên đăng ký, luôn đọc mới và chỉ hiện ở ô admin chưa xếp. */
  const [saved, setSaved] = useState<Record<string, WorkScheduleEntry>>({})
  const [registered, setRegistered] = useState<Record<string, WorkScheduleEntry>>({})
  const [conflicts, setConflicts] = useState<WorkScheduleEntry[]>([])
  const entries = useMemo(() => ({ ...registered, ...saved }), [registered, saved])
  const [wages, setWages] = useState<ScheduleWage[]>([])
  const [revenue, setRevenue] = useState<{ key: string; days: Record<string, number>; error: string } | null>(null)
  const [added, setAdded] = useState<string[]>([])
  const [loadedKey, setLoadedKey] = useState('')
  const [reload, setReload] = useState(0)
  const [brush, setBrush] = useState<Brush>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  const [wageOpen, setWageOpen] = useState(false)
  const [sendDays, setSendDays] = useState<SendDay[] | null>(null)
  const [removing, setRemoving] = useState<{ id: string; name: string; away: boolean; registeredDays: string[]; plans: WorkScheduleEntry[] } | null>(null)
  const [copyWeek, setCopyWeek] = useState('')
  const [pending, setPending] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const queue = useRef<Promise<unknown>>(Promise.resolve())

  const dates = useMemo(() => {
    const list: string[] = []
    for (let date = `${period}-01`; date.startsWith(period); date = addLocalDateKeyDays(date, 1)) list.push(date)
    return list
  }, [period])
  const from = addLocalDateKeyDays(mondayOf(dates[0]), -7)
  const to = dates[dates.length - 1]
  const today = localDateKey()
  const scopeKey = `${branchId}|${period}`
  const scopeRef = useRef(scopeKey)
  scopeRef.current = scopeKey
  const branchName = (id: string) => branches.find((branch) => branch.id === id)?.name || id

  useEffect(() => {
    let active = true
    Promise.all([fetchEmployees(user, { includeInactive: true }), fetchScheduleWages(user), fetchWorkShifts(user).catch(() => [])])
      .then(([people, nextWages, shifts]) => {
        if (!active) return
        setEmployees(people.filter((employee) => !['admin', 'manager', 'supmt'].includes(employee.role)))
        setWages(nextWages)
        setShiftTimes(shifts.map((shift) => ({ branchId: shift.branchId, time: `${shift.startTime.slice(0, 5)}-${shift.endTime.slice(0, 5)}` })))
      })
      .catch((reason) => { if (active) { setEmployees([]); setError(errorText(reason, 'Không tải được dữ liệu xếp lịch.')) } })
    return () => { active = false }
  }, [user.id])

  useEffect(() => {
    if (!employees) return
    let active = true
    setLoadedKey('')
    // Gồm cả người vừa thêm, để thấy lịch họ đã có ở chi nhánh khác và không xếp đè.
    const own = new Set(employees.filter((employee) => payrollBranchId(employee) === branchId || added.includes(employee.id)).map((employee) => employee.id))
    const known = new Set(employees.map((employee) => employee.id))
    const here = (entry: WorkScheduleEntry) => entry.workDate.startsWith(period) && entry.segments.some((segment) => segment.branchId === branchId)
    const byKey = (rows: WorkScheduleEntry[]) => Object.fromEntries(rows.map((row) => [keyOf(row.employeeId, row.workDate), row]))
    // Chờ các ô đang lưu xong rồi mới đọc lại, để không hiện dữ liệu cũ.
    queue.current.then(async () => {
      const shifts = await fetchRegisteredShifts(user, from, to)
      const plan = planFromRegistrations(shifts.filter((shift) => known.has(shift.userId) && branches.some((branch) => branch.id === shift.branchId)))
      // Người chỉ đăng ký ca ở đây cũng phải đọc đủ ô admin đã xếp cho họ ở nơi khác.
      const employeeIds = [...new Set([...own, ...plan.entries.filter(here).map((entry) => entry.employeeId)])]
      return { plan, rows: await fetchWorkSchedule(user, { branchId, employeeIds, from, to }) }
    })
      .then(({ plan, rows }) => {
        if (!active) return
        const savedRows = byKey(rows)
        const shown = new Set([...own, ...Object.values({ ...byKey(plan.entries), ...savedRows }).filter(here).map((entry) => entry.employeeId)])
        const visible = (entry: WorkScheduleEntry) => shown.has(entry.employeeId)
        setSaved(byKey(rows.filter(visible)))
        setRegistered(byKey(plan.entries.filter(visible)))
        setConflicts(plan.conflicts.filter((entry) => here(entry) && !savedRows[keyOf(entry.employeeId, entry.workDate)]))
        setLoadedKey(scopeKey)
      })
      .catch((reason) => { if (active) { setSaved({}); setRegistered({}); setConflicts([]); setError(errorText(reason, 'Không tải được lịch làm.')) } })
    return () => { active = false }
  }, [employees, scopeKey, reload, added])

  useEffect(() => {
    if (view !== 'pay' || branchId === KITCHEN_PAYROLL_BRANCH.id) return
    let active = true
    fetchBranchDailyRevenue(user, branchId, dates[0], to)
      .then((days) => { if (active) setRevenue({ key: scopeKey, days, error: '' }) })
      .catch(() => { if (active) setRevenue({ key: scopeKey, days: {}, error: 'Không tải được doanh thu.' }) })
    return () => { active = false }
  }, [view, scopeKey])

  const loading = loadedKey !== scopeKey
  const people = useMemo(() => {
    if (!employees) return []
    const scheduled = new Set(Object.values(entries).filter((entry) => entry.workDate.startsWith(period)).map((entry) => entry.employeeId))
    const order = (employee: EmployeeProfile) => { const group = wageGroup(employee); return group ? GROUPS.indexOf(group) : GROUPS.length }
    return employees
      .filter((employee) => scheduled.has(employee.id) || added.includes(employee.id) || (payrollBranchId(employee) === branchId && isCurrentStaff(employee)))
      .map((employee) => ({ employee, group: wageGroup(employee), away: payrollBranchId(employee) !== branchId }))
      .sort((a, b) => Number(a.away) - Number(b.away) || order(a.employee) - order(b.employee) || a.employee.name.localeCompare(b.employee.name, 'vi'))
  }, [employees, entries, added, branchId, period])

  const rows = useMemo(() => people.map((person) => {
    const applied = resolveWage(wages, person.employee.id, person.group, period)
    const plans = dates.map((date) => entries[keyOf(person.employee.id, date)] as WorkScheduleEntry | undefined)
    const results = plans.map((plan) => dayCost(plan, person.group, applied?.wage || null, flatRate))
    const total = results.reduce<{ days: number; hours: number; overtime: number; pay: number }>((sum, item) => ({ days: sum.days + item.days, hours: sum.hours + item.hours, overtime: sum.overtime + item.overtime, pay: sum.pay + (item.pay || 0) }), { days: 0, hours: 0, overtime: 0, pay: 0 })
    return { ...person, applied, plans, results, total }
  }), [people, wages, entries, dates, period, flatRate])

  const footer = useMemo(() => branchDayTotals(rows, branchId, dates.length), [rows, dates, branchId])
  const monthPay = footer.reduce((sum, day) => sum + day.pay, 0)
  const missingWage = rows.filter((row) => !flat && row.total.days > 0 && !row.applied)
  const crossBranch = rows.some((row) => row.plans.some((plan) => plan?.segments.some((segment) => segment.branchId !== branchId)))
  const revenueDays = revenue?.key === scopeKey && !revenue.error ? revenue.days : null
  const monthRevenue = revenueDays ? Object.values(revenueDays).reduce((sum, value) => sum + value, 0) : 0
  // % chỉ so những ngày đã có doanh thu, nếu không tháng đang chạy sẽ bị đội lên.
  const payOnRevenueDays = revenueDays ? footer.reduce((sum, day, index) => sum + (revenueDays[dates[index]] ? day.pay : 0), 0) : 0

  const presets = useMemo(() => [...new Set([...TEMPLATE_SHIFTS, ...shiftTimes.filter((shift) => shift.branchId === branchId).map((shift) => shift.time)])].sort(), [shiftTimes, branchId])
  const weeks = useMemo(() => [...new Set(dates.map(mondayOf))].map((monday) => ({ monday, days: dates.filter((date) => mondayOf(date) === monday) })), [dates])

  /** Lưu lần lượt theo đúng thứ tự bấm; lỗi thì tải lại để màn hình luôn khớp máy chủ. */
  function enqueue(work: () => Promise<void>) {
    setPending((count) => count + 1)
    setError('')
    queue.current = queue.current.then(work).catch((reason) => {
      setError(`${errorText(reason, 'Không lưu được lịch.')} Lịch đã được tải lại, hãy kiểm tra ô vừa xếp.`)
      setReload((value) => value + 1)
    }).finally(() => setPending((count) => count - 1))
  }

  function savePlan(employeeId: string, date: string, plan: DayPlan | null) {
    const key = keyOf(employeeId, date)
    setNotice('')
    if (!plan) {
      if (registered[key]) setNotice(`Ngày ${shortDate(date)} nhân viên đã đăng ký ca nên ô hiện ca đăng ký. Muốn cho nghỉ, hãy chọn OFF.`)
      if (!saved[key]) return
      setSaved((current) => { const next = { ...current }; delete next[key]; return next })
      enqueue(() => clearWorkScheduleDay(user, employeeId, date))
      return
    }
    const entry: WorkScheduleEntry = { ...plan, employeeId, workDate: date }
    setSaved((current) => ({ ...current, [key]: entry }))
    enqueue(() => saveWorkSchedule(user, [entry]))
  }

  /** Bỏ người chi nhánh khác khỏi bảng: chỉ xóa ca tại chi nhánh đang xem, ca ở nơi khác và ngày OFF giữ nguyên. */
  function removePerson(id: string, plans: WorkScheduleEntry[]) {
    for (const { employeeId, workDate, ...plan } of plans) {
      const segments = plan.segments.filter((segment) => segment.branchId !== branchId)
      savePlan(employeeId, workDate, segments.length ? { ...plan, segments } : null)
    }
    setAdded((current) => current.filter((item) => item !== id))
    setReload((value) => value + 1)
    setRemoving(null)
  }

  function openPerson(id: string, name: string, away: boolean, plans: Array<WorkScheduleEntry | undefined>) {
    const atBranch = (plan?: WorkScheduleEntry) => Boolean(plan?.segments.some((segment) => segment.branchId === branchId))
    setRemoving({ id, name, away, registeredDays: dates.filter((date) => atBranch(registered[keyOf(id, date)])), plans: plans.filter((plan): plan is WorkScheduleEntry => atBranch(plan)) })
  }

  function clickCell(employeeId: string, date: string) {
    if (brush === null) setEditing({ employeeId, date })
    else savePlan(employeeId, date, brush === ERASE ? null : brush)
  }

  function copyPreviousWeek() {
    const week = weeks.find((item) => item.monday === copyWeek)
    if (!week) return
    const copies: WorkScheduleEntry[] = []
    for (const { employee } of people) {
      if (!isCurrentStaff(employee)) continue
      for (const date of week.days) {
        const source = entries[keyOf(employee.id, addLocalDateKeyDays(date, -7))]
        // Chỉ điền ô trống. Tăng ca phát sinh và ghi chú là chuyện của riêng ngày đó nên không chép.
        if (source && !entries[keyOf(employee.id, date)]) copies.push({ ...source, workDate: date, extraHours: 0, note: '' })
      }
    }
    if (!copies.length) { setNotice('Không có ô nào để chép: tuần trước chưa có lịch, hoặc tuần này đã xếp hết.'); return }
    setSaved((current) => ({ ...current, ...Object.fromEntries(copies.map((entry) => [keyOf(entry.employeeId, entry.workDate), entry])) }))
    enqueue(async () => { if (await fillEmptyWorkSchedule(user, copies) < copies.length) setReload((value) => value + 1) })
    setNotice(`Đã chép ${copies.length} ô từ tuần trước. Ô đã xếp sẵn được giữ nguyên.`)
  }

  /** Chỉ gửi ô admin tự xếp; ô theo ca đăng ký thì nhân viên đã có sẵn. Đọc ca đăng ký mới nhất rồi mở bảng xem trước. Chưa ghi gì cho tới khi admin bấm gửi. */
  function prepareSend() {
    setNotice('')
    const plans = rows.flatMap((row) => isCurrentStaff(row.employee) ? row.plans.filter((plan): plan is WorkScheduleEntry => Boolean(plan && plan.workDate >= today && saved[keyOf(plan.employeeId, plan.workDate)])) : [])
    if (!plans.length) { setNotice('Chưa có gì cần gửi: từ hôm nay trở đi bạn chưa xếp hay sửa ca nào.'); return }
    const start = plans.reduce((min, plan) => plan.workDate < min ? plan.workDate : min, to)
    enqueue(async () => {
      const [registrations, records] = await Promise.all([fetchShiftRegistrations(user, { from: start, to }), fetchAttendanceRecords(user, { from: start, to })])
      if (scopeRef.current !== scopeKey) return
      setSendDays(compareWithRegistrations(plans, registrations, new Set(records.map((record) => record.shiftRegistrationId)), employees || []))
    })
  }

  async function exportExcel() {
    try {
      const workbook = await buildWorkScheduleWorkbook({
        branchId, branchName, period, dates,
        people: rows.map((row) => ({ name: row.employee.name, position: employeePositionLabel(row.employee), group: row.group, startDate: row.employee.employmentStartDate, plans: row.plans, results: row.results })),
      })
      const url = URL.createObjectURL(new Blob([await workbook.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
      const link = document.createElement('a')
      link.href = url
      link.download = `Lich-lam-${branchName(branchId).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').replace(/[^a-zA-Z0-9]+/g, '-')}-${period}.xlsx`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 10000)
    } catch (reason) { setError(errorText(reason, 'Không xuất được file Excel.')) }
  }

  if (user.role !== 'admin') return null
  const editingRow = editing ? rows.find((row) => row.employee.id === editing.employeeId) : undefined
  const isBrush = (plan: DayPlan) => brush !== null && brush !== ERASE && JSON.stringify(brush) === JSON.stringify(plan)
  const customBrush = brush !== null && brush !== ERASE && ![...presets.map(presetPlan), OFF].some(isBrush)
  function presetPlan(time: string): DayPlan { return { status: 'work', segments: [{ start: time.slice(0, 5), end: time.slice(6), branchId }], extraHours: 0, note: '' } }

  return <section className="work-schedule">
    <header className="ws-head">
      <div><h1>Xếp lịch làm</h1><p>Ca nhân viên đăng ký tự hiện trong bảng. Bạn xếp hoặc sửa ca xong thì bấm Gửi lịch cho nhân viên để họ thấy. Không làm đổi chấm công hay phiếu lương.</p></div>
      <span className="ws-status" role="status">{pending > 0 ? 'Đang lưu…' : view === 'all' ? '' : loading ? error ? 'Chưa tải được' : 'Đang tải…' : 'Đã lưu'}</span>
    </header>

    <div className="ws-bar">
      {view !== 'all' && <label>Chi nhánh<select value={branchId} onChange={(event) => { setChosenBranch(event.target.value); setAdded([]); setBrush(null); setCopyWeek(''); setNotice('') }}>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>}
      <div className="ws-month">
        <button type="button" aria-label="Tháng trước" onClick={() => { setPeriod(shiftMonth(period, -1)); setAdded([]); setCopyWeek('') }}>‹</button>
        <label>Tháng<input type="month" value={period} onChange={(event) => { if (event.target.value) { setPeriod(event.target.value); setAdded([]); setCopyWeek('') } }} /></label>
        <button type="button" aria-label="Tháng sau" onClick={() => { setPeriod(shiftMonth(period, 1)); setAdded([]); setCopyWeek('') }}>›</button>
      </div>
      <div className="ws-tabs" role="group" aria-label="Kiểu xem">
        <button type="button" aria-pressed={view === 'shift'} onClick={() => setView('shift')}>Lịch ca</button>
        <button type="button" aria-pressed={view === 'pay'} onClick={() => setView('pay')}>Công &amp; lương</button>
        <button type="button" aria-pressed={view === 'all'} onClick={() => setView('all')}>Tất cả điểm bán</button>
      </div>
      <div className="ws-actions">
        <button type="button" className="ws-button ws-flat" aria-pressed={flat} onClick={() => setFlat((value) => !value)}>{flat ? 'Đang tính 28k/giờ' : 'Tính 28k/giờ'}</button>
        <button type="button" className="ws-button" onClick={() => setWageOpen(true)} disabled={!employees}>Nhập mức lương</button>
        {view !== 'all' && <><button type="button" className="ws-button" onClick={() => void exportExcel()} disabled={loading || !rows.length}>Xuất Excel</button>
        <button type="button" className="ws-button primary" onClick={prepareSend} disabled={loading || pending > 0 || !rows.length}>Gửi lịch cho nhân viên</button></>}
      </div>
    </div>

    {error && <p className="ws-message error" role="alert">{error}</p>}
    {notice && <p className="ws-message">{notice}</p>}
    {flat && <p className="ws-message">Đang tính mọi người {money(FLAT_HOURLY_RATE)} một giờ, kể cả giờ tăng ca. Mức lương đã nhập vẫn giữ nguyên, bấm lại nút để tính theo mức đó.</p>}
    {view !== 'all' && !loading && conflicts.length > 0 && <p className="ws-message warn">Đăng ký bị trùng giờ nên chưa hiện, hãy tự xếp: {conflicts.map((entry) => `${employees?.find((employee) => employee.id === entry.employeeId)?.name || ''} ngày ${shortDate(entry.workDate)}`).join(', ')}.</p>}

    {view === 'shift' && <>
      <div className="ws-brushes" role="group" aria-label="Chọn ca để xếp">
        <button type="button" aria-pressed={brush === null} onClick={() => setBrush(null)}>Bấm ô để sửa</button>
        {presets.map((time) => { const plan = presetPlan(time); return <button type="button" key={time} className={planTone(plan)} aria-pressed={isBrush(plan)} onClick={() => setBrush(plan)}>{time.replace('-', ' - ')}</button> })}
        <button type="button" className="off" aria-pressed={isBrush(OFF)} onClick={() => setBrush(OFF)}>OFF</button>
        {customBrush && <button type="button" aria-pressed="true" onClick={() => setBrush(null)}>Ca vừa chép: {(brush as DayPlan).segments.map((segment) => `${segment.start}-${segment.end}`).join(' + ') || (brush as DayPlan).status}</button>}
        <button type="button" aria-pressed={brush === ERASE} onClick={() => setBrush(ERASE)}>Xóa ô</button>
      </div>
      <p className="ws-hint">{brush === null ? 'Bấm vào một ô để nhập giờ, chia 2 ca, đổi chi nhánh hoặc ghi tăng ca. Muốn xếp nhanh, chọn một ca ở trên rồi bấm lần lượt vào các ô.' : brush === ERASE ? 'Bấm vào ô nào thì bỏ ca bạn đã xếp ở ô đó. Ca nhân viên tự đăng ký vẫn hiện, muốn cho nghỉ hãy chọn OFF.' : 'Bấm vào ô nào thì điền ca đang chọn vào ô đó, thay cho lịch cũ của ô.'}</p>
      <div className="ws-bar ws-tools">
        <label>Chép từ tuần trước sang<select value={copyWeek} onChange={(event) => setCopyWeek(event.target.value)}><option value="">Chọn tuần…</option>{weeks.map((week) => <option key={week.monday} value={week.monday}>{shortDate(week.days[0])} - {shortDate(week.days[week.days.length - 1])}</option>)}</select></label>
        <button type="button" className="ws-button" disabled={!copyWeek || loading} onClick={copyPreviousWeek}>Chép vào ô trống</button>
        <label>Thêm người chi nhánh khác<select value="" onChange={(event) => { if (event.target.value) setAdded((current) => [...current, event.target.value]) }}><option value="">Chọn nhân viên…</option>{(employees || []).filter((employee) => isCurrentStaff(employee) && !people.some((person) => person.employee.id === employee.id)).sort((a, b) => a.name.localeCompare(b.name, 'vi')).map((employee) => <option key={employee.id} value={employee.id}>{employee.name}{payrollBranchId(employee) ? ` - ${branchName(payrollBranchId(employee))}` : ''}</option>)}</select></label>
      </div>
    </>}

    {view === 'pay' && <div className="ws-summary">
      <div><span>Lương dự kiến tại chi nhánh</span><strong>{money(monthPay)}</strong></div>
      <div><span>Doanh thu đã có</span><strong>{branchId === KITCHEN_PAYROLL_BRANCH.id ? '-' : revenueDays ? money(monthRevenue) : revenue?.key === scopeKey ? revenue.error : 'Đang tải…'}</strong></div>
      <div><span>Lương / doanh thu</span><strong>{monthRevenue ? `${decimal(payOnRevenueDays / monthRevenue * 100)}%` : '-'}</strong><small>Chỉ tính các ngày đã có doanh thu</small></div>
    </div>}
    {view === 'pay' && missingWage.length > 0 && <p className="ws-message warn">Chưa có lương của {missingWage.map((row) => row.employee.name).join(', ')} nên tổng lương chưa gồm {missingWage.length === 1 ? 'bạn này' : 'các bạn này'}. <button type="button" onClick={() => setWageOpen(true)}>Nhập mức lương</button></p>}

    {view === 'all' && <WorkScheduleAllBranches user={user} employees={employees} branches={branches} dates={dates} today={today} wages={wages} flatRate={flatRate} settled={() => queue.current}
      onOpenBranch={(id) => { setChosenBranch(id); setAdded([]); setBrush(null); setCopyWeek(''); setNotice(''); setView('shift') }} onOpenWages={() => setWageOpen(true)} />}

    {view !== 'all' && <div className="ws-scroll" aria-busy={loading}>
      <table>
        <thead><tr>
          <th className="ws-name" scope="col">Nhân viên</th>
          {dates.map((date) => { const weekday = localDateKeyWeekday(date); return <th scope="col" key={date} className={`${weekday === 0 || weekday === 6 ? 'weekend' : ''} ${date === today ? 'today' : ''}`}><span>{WEEKDAYS[weekday]}</span>{shortDate(date)}</th> })}
          <th scope="col">Công</th><th scope="col">Giờ</th><th scope="col">Tăng ca</th><th scope="col">Lương dự kiến</th>
        </tr></thead>
        <tbody>
          {!loading && rows.map((row) => <tr key={row.employee.id}>
            <th scope="row" className="ws-name"><button type="button" className="ws-person" title="Bấm để xóa khỏi bảng" onClick={() => openPerson(row.employee.id, row.employee.name, row.away, row.plans)}><strong>{row.employee.name}</strong><small>{employeePositionLabel(row.employee)}{row.away ? ` · ${branchName(payrollBranchId(row.employee)) || 'Lưu động'}` : ''}{isCurrentStaff(row.employee) ? '' : ' · Đã nghỉ việc'}</small></button></th>
            {dates.map((date, day) => {
              const plan = row.plans[day], result = row.results[day]
              const label = `${row.employee.name} ngày ${shortDate(date)}`
              if (view === 'pay') return <td key={date} className={plan && plan.status !== 'work' ? 'muted' : ''}>{!plan ? '' : plan.status !== 'work' ? plan.status : paidByHour(row.group, row.applied?.wage) ? `${decimal(result.hours)}h` : <>{result.days < 1 ? decimal(result.days) : 'X'}{result.overtime > 0 && <small title={plan.note || undefined}>+{decimal(result.overtime)}h</small>}</>}</td>
              return <td key={date} className="ws-cell"><button type="button" aria-label={label} title={plan?.note || undefined} className={planTone(plan)} onClick={() => clickCell(row.employee.id, date)}>
                {plan?.status === 'work' ? <>{plan.segments.map((segment, index) => <span key={index}>{segment.branchId !== branchId && <em>{branchName(segment.branchId)}</em>}{segment.start}-{segment.end}</span>)}{plan.extraHours > 0 && <small>+{decimal(plan.extraHours)}h tăng ca</small>}</> : plan?.status}
              </button></td>
            })}
            <td className="num">{decimal(row.total.days)}</td><td className="num">{decimal(row.total.hours)}</td><td className="num">{row.total.overtime ? decimal(row.total.overtime) : ''}</td>
            <td className="num pay">{flat || row.applied || !row.total.days ? money(row.total.pay) : 'Chưa có lương'}{!flat && row.applied?.personal && <small>mức riêng</small>}</td>
          </tr>)}
        </tbody>
        {!loading && rows.length > 0 && <tfoot>
          <tr><th scope="row" className="ws-name">Số người làm</th>{footer.map((day, index) => <td key={index}>{day.people || ''}</td>)}<td colSpan={4} /></tr>
          <tr><th scope="row" className="ws-name">Tổng giờ</th>{footer.map((day, index) => <td key={index}>{day.hours ? decimal(day.hours) : ''}</td>)}<td /><td className="num">{decimal(footer.reduce((sum, day) => sum + day.hours, 0))}</td><td colSpan={2} /></tr>
          <tr><th scope="row" className="ws-name">Lương dự kiến</th>{footer.map((day, index) => <td key={index}>{day.pay ? Math.round(day.pay).toLocaleString('vi-VN') : day.missing ? '?' : ''}</td>)}<td colSpan={3} /><td className="num pay">{money(monthPay)}</td></tr>
          {view === 'pay' && <>
            {revenueDays && branchId !== KITCHEN_PAYROLL_BRANCH.id && <>
              <tr><th scope="row" className="ws-name">Doanh thu</th>{dates.map((date) => <td key={date}>{revenueDays[date] ? Math.round(revenueDays[date]).toLocaleString('vi-VN') : ''}</td>)}<td colSpan={3} /><td className="num pay">{money(monthRevenue)}</td></tr>
              <tr><th scope="row" className="ws-name">% lương / doanh thu</th>{dates.map((date, index) => <td key={date}>{revenueDays[date] && footer[index].pay ? `${decimal(footer[index].pay / revenueDays[date] * 100)}%` : ''}</td>)}<td colSpan={3} /><td className="num pay">{monthRevenue ? `${decimal(payOnRevenueDays / monthRevenue * 100)}%` : ''}</td></tr>
            </>}
          </>}
        </tfoot>}
      </table>
      {(loading || !rows.length) && <p className="ws-empty">{loading ? error ? 'Chưa tải được lịch.' : 'Đang tải lịch…' : 'Chi nhánh này chưa có nhân viên nào đang làm.'}</p>}
    </div>}
    {view !== 'all' && crossBranch && <p className="ws-hint">Cột bên phải là tổng của mỗi người ở mọi chi nhánh. Các dòng tổng bên dưới chỉ tính phần giờ làm tại {branchName(branchId)}.</p>}

    {editing && editingRow && <CellEditor key={keyOf(editing.employeeId, editing.date)} name={editingRow.employee.name} hourly={paidByHour(editingRow.group, editingRow.applied?.wage)} hoursPerDay={editingRow.applied?.wage.hoursPerDay || DEFAULT_HOURS_PER_DAY} date={editing.date} branchId={branchId} branches={branches} presets={presets}
      plan={entries[keyOf(editing.employeeId, editing.date)]} onClose={() => setEditing(null)}
      onSave={(plan) => { savePlan(editing.employeeId, editing.date, plan); setEditing(null) }}
      onCopy={(plan) => { setBrush({ ...plan, extraHours: 0, note: '' }); setEditing(null) }} />}
    {removing && <Dialog label={removing.name} onClose={() => setRemoving(null)}>
      <form onSubmit={(event) => { event.preventDefault(); if (removing.away && !removing.registeredDays.length) removePerson(removing.id, removing.plans) }}>
        <h2>{removing.name}</h2>
        {!removing.away ? <p>Bạn này thuộc {branchName(branchId)} nên luôn có tên trong bảng. Muốn bỏ thì đổi chi nhánh hoặc đánh dấu nghỉ việc trong Nhân sự.</p> : removing.registeredDays.length ? <p>Bạn này có đăng ký ca tại {branchName(branchId)} ngày {removing.registeredDays.map(shortDate).join(', ')} nên tự có tên trong bảng. Muốn bỏ thì xóa ca đó trong Lịch đăng ký ca.</p> : !removing.plans.length ? <p>Chưa xếp ca nào tại {branchName(branchId)} trong tháng này.</p> : <><p>Sẽ xóa ca đã xếp tại {branchName(branchId)} trong tháng {period.slice(5)}/{period.slice(0, 4)}, {removing.plans.length} ngày: {removing.plans.map((plan) => shortDate(plan.workDate)).join(', ')}.</p>
        <p>Ca ở chi nhánh khác được giữ nguyên. Ca đã gửi cho nhân viên vẫn còn trong Lịch đăng ký ca, cần xóa riêng bên đó.</p></>}
        <div className="ws-dialog-actions"><button type="button" className="ws-button" onClick={() => setRemoving(null)}>Đóng</button>{removing.away && !removing.registeredDays.length && <button type="submit" className="ws-button danger">{removing.plans.length ? `Xóa ${removing.plans.length} ngày và bỏ khỏi bảng` : 'Xóa khỏi bảng'}</button>}</div>
      </form>
    </Dialog>}
    {sendDays && <SendDialog user={user} days={sendDays} period={period} nameOf={(id) => rows.find((row) => row.employee.id === id)?.employee.name || ''} branchName={branchName} onClose={() => setSendDays(null)}
      onSent={(message) => { setSendDays(null); setNotice(message); setReload((value) => value + 1) }} />}
    {wageOpen && employees && <WageDialog user={user} period={period} wages={wages} people={view === 'all' ? employees.filter(isCurrentStaff).sort((a, b) => a.name.localeCompare(b.name, 'vi')).map((employee) => ({ id: employee.id, name: employee.name, group: wageGroup(employee) })) : rows.map((row) => ({ id: row.employee.id, name: row.employee.name, group: row.group }))} onClose={() => setWageOpen(false)}
      onSaved={(saved) => { setWages((current) => [...current.filter((wage) => !saved.some((item) => item.scope === wage.scope && item.period === wage.period)), ...saved]); setWageOpen(false); setNotice('Đã lưu mức lương.') }} />}
  </section>
}

function Dialog({ label, wide, onClose, children }: { label: string; wide?: boolean; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { ref.current?.showModal() }, [])
  return <dialog ref={ref} className={`ws-dialog ${wide ? 'wide' : ''}`} aria-label={label} onCancel={(event) => { event.preventDefault(); onClose() }}>{children}</dialog>
}

/** Giờ kiểu 24h, gõ 0630 hay 6:30 đều được. Ô giờ của trình duyệt hiện AM/PM theo ngôn ngữ máy nên không dùng. */
function TimeInput({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const format = (raw: string) => { const text = raw.replace(/\D/g, '').slice(0, 4); return text.length > 2 ? `${text.slice(0, 2)}:${text.slice(2)}` : text }
  const complete = (raw: string) => {
    const [hour, minute = ''] = raw.includes(':') && raw.length === 5 ? raw.split(':') : raw.replace(':', '').length === 3 ? [raw[0], raw.replace(':', '').slice(1)] : [raw.replace(':', ''), '']
    return hour ? `${hour.padStart(2, '0')}:${minute.padEnd(2, '0')}` : ''
  }
  return <input inputMode="numeric" autoComplete="off" aria-label={label} placeholder="06:30" value={value} onChange={(event) => onChange(format(event.target.value))} onBlur={(event) => onChange(complete(event.target.value))} />
}

function CellEditor({ name, hourly, hoursPerDay, date, branchId, branches, presets, plan, onClose, onSave, onCopy }: {
  name: string; hourly: boolean; hoursPerDay: number; date: string; branchId: string; branches: ReadonlyArray<{ id: string; name: string }>; presets: string[]
  plan?: WorkScheduleEntry; onClose: () => void; onSave: (plan: DayPlan | null) => void; onCopy: (plan: DayPlan) => void
}) {
  const [draft, setDraft] = useState<DayPlan>(() => plan ? { status: plan.status, segments: plan.segments, extraHours: plan.extraHours, note: plan.note } : { status: 'work', segments: [{ start: '', end: '', branchId }], extraHours: 0, note: '' })
  const [extra, setExtra] = useState(plan?.extraHours ? String(plan.extraHours) : '')
  const [error, setError] = useState('')
  const working = draft.status === 'work'
  const setSegment = (index: number, patch: Partial<DayPlan['segments'][number]>) => { setError(''); setDraft((current) => ({ ...current, segments: current.segments.map((segment, position) => position === index ? { ...segment, ...patch } : segment) })) }
  const complete = working && draft.segments.every((segment) => segment.start.length === 5 && segment.end.length === 5)
  const hours = complete ? planHours(draft) : 0
  function finish(done: (plan: DayPlan) => void) {
    const next: DayPlan = { ...draft, segments: working ? draft.segments : [], extraHours: working ? Number(extra.replace(',', '.') || 0) : 0, note: draft.note.trim() }
    const problem = validatePlan(next)
    if (problem) setError(problem); else done(next)
  }
  return <Dialog label={`Lịch của ${name} ngày ${shortDate(date)}`} onClose={onClose}>
    <form onSubmit={(event) => { event.preventDefault(); finish(onSave) }}>
      <h2>{name}</h2><p>{WEEKDAYS[localDateKeyWeekday(date)]}, {shortDate(date)}/{date.slice(0, 4)}</p>
      <div className="ws-brushes">
        <button type="button" aria-pressed={working} onClick={() => setDraft((current) => ({ ...current, status: 'work', segments: current.segments.length ? current.segments : [{ start: '', end: '', branchId }] }))}>Đi làm</button>
        <button type="button" aria-pressed={!working} onClick={() => { setError(''); setDraft((current) => ({ ...current, status: 'OFF' })) }}>OFF</button>
      </div>
      {working && <>
        {draft.segments.map((segment, index) => <fieldset key={index} className="ws-segment">
          <legend>Ca {index + 1}</legend>
          <select aria-label={`Chọn ca có sẵn ${index + 1}`} value={presets.includes(`${segment.start}-${segment.end}`) ? `${segment.start}-${segment.end}` : ''} onChange={(event) => { if (event.target.value) setSegment(index, { start: event.target.value.slice(0, 5), end: event.target.value.slice(6) }) }}><option value="">Tự nhập giờ</option>{presets.map((time) => <option key={time} value={time}>{time.replace('-', ' - ')}</option>)}</select>
          <label>Từ<TimeInput label={`Giờ vào ca ${index + 1}`} value={segment.start} onChange={(value) => setSegment(index, { start: value })} /></label>
          <label>Đến<TimeInput label={`Giờ ra ca ${index + 1}`} value={segment.end} onChange={(value) => setSegment(index, { end: value })} /></label>
          <label className="ws-segment-branch">Chi nhánh<select aria-label={`Chi nhánh ca ${index + 1}`} value={segment.branchId} onChange={(event) => setSegment(index, { branchId: event.target.value })}>{!branches.some((branch) => branch.id === segment.branchId) && <option value={segment.branchId}>{segment.branchId}</option>}{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></label>
          {draft.segments.length > 1 && <button type="button" className="ws-link" onClick={() => setDraft((current) => ({ ...current, segments: current.segments.filter((_, position) => position !== index) }))}>Bỏ ca {index + 1}</button>}
        </fieldset>)}
        {draft.segments.length < 4 && <button type="button" className="ws-link" onClick={() => setDraft((current) => ({ ...current, segments: [...current.segments, { start: '', end: '', branchId }] }))}>+ Thêm ca trong ngày</button>}
        {complete && <p className="ws-hours">{decimal(hours)} giờ{hourly ? '' : hours > hoursPerDay ? ` = 1 công + ${decimal(hours - hoursPerDay)} giờ tăng ca` : ` = ${decimal(hours / hoursPerDay)} công`}</p>}
        <label>{hourly ? 'Giờ làm thêm ngoài lịch' : 'Tăng ca phát sinh ngoài lịch (giờ)'}<input type="number" min="0" max="24" step="0.25" inputMode="decimal" value={extra} onChange={(event) => setExtra(event.target.value)} placeholder="0" /></label>
      </>}
      <label>Ghi chú<input value={draft.note} maxLength={300} onChange={(event) => setDraft((current) => ({ ...current, note: event.target.value }))} placeholder="Ví dụ: đông khách, ở lại thêm 1 giờ" /></label>
      {error && <p className="ws-message error" role="alert">{error}</p>}
      <div className="ws-dialog-actions">
        {plan && <button type="button" className="ws-button danger" onClick={() => onSave(null)}>Xóa ô</button>}
        <button type="button" className="ws-button" onClick={() => finish(onCopy)}>Chép ca này sang ô khác</button>
        <button type="button" className="ws-button" onClick={onClose}>Đóng</button>
        <button type="submit" className="ws-button primary">Lưu</button>
      </div>
    </form>
  </Dialog>
}

function SendDialog({ user, days, period, nameOf, branchName, onClose, onSent }: { user: AppUser; days: SendDay[]; period: string; nameOf: (id: string) => string; branchName: (id: string) => string; onClose: () => void; onSent: (message: string) => void }) {
  const [replace, setReplace] = useState<Set<string>>(() => new Set(days.filter((day) => day.state === 'different').map((day) => keyOf(day.plan.employeeId, day.plan.workDate))))
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const of = (state: SendDay['state']) => days.filter((day) => day.state === state)
  const dayKey = (day: SendDay) => keyOf(day.plan.employeeId, day.plan.workDate)
  const fresh = of('new'), different = of('different')
  const total = fresh.length + replace.size
  const planned = (day: SendDay) => day.plan.segments.map((segment) => `${segment.start}-${segment.end}`).join(' + ')
  const registered = (day: SendDay) => day.current.map((item) => `${item.startTime.slice(0, 5)}-${item.endTime.slice(0, 5)}${day.plan.segments.some((segment) => segment.branchId !== item.branchId) ? ` (${branchName(item.branchId)})` : ''}`).join(' + ')
  const list = (state: SendDay['state'], title: string, text: (day: SendDay) => string) => of(state).length > 0 && <><h3>{title}</h3><ul>{of(state).map((day) => <li key={dayKey(day)}><strong>{nameOf(day.plan.employeeId)}, {shortDate(day.plan.workDate)}</strong> {text(day)}</li>)}</ul></>

  async function send() {
    setSending(true); setError('')
    try {
      const chosen = [...fresh, ...different.filter((day) => replace.has(dayKey(day)))]
      const result = await sendWorkSchedule(user, chosen.map((day) => ({ employeeId: day.plan.employeeId, workDate: day.plan.workDate, replace: day.state === 'different' })))
      const skipped = result.skipped.length ? ` Có ${result.skipped.length} ngày chưa gửi được vì ca vừa thay đổi: ${result.skipped.map((item) => `${nameOf(item.employeeId)} ${shortDate(item.workDate)}`).join(', ')}. Bấm gửi lại để xem.` : ''
      onSent(`Đã gửi ${result.sent + result.replaced} ngày làm cho nhân viên${result.replaced ? `, trong đó thay ${result.replaced} ngày đã đăng ký` : ''}.${skipped}`)
    } catch (reason) { setError(errorText(reason, 'Không gửi được lịch.')); setSending(false) }
  }

  return <Dialog label="Gửi lịch cho nhân viên" wide onClose={() => { if (!sending) onClose() }}>
    <form className="ws-send" onSubmit={(event) => { event.preventDefault(); void send() }}>
      <h2>Gửi lịch cho nhân viên</h2><p>Lịch tháng {period.slice(5)}/{period.slice(0, 4)}{localDateKey().startsWith(period) ? ', từ hôm nay trở đi' : ''}. Nhân viên sẽ thấy trong Lịch đăng ký ca và chấm công theo ca đó.</p>
      <p className="ws-hours">{fresh.length ? `${fresh.length} ngày mới sẽ được gửi cho ${new Set(fresh.map((day) => day.plan.employeeId)).size} người.` : 'Không có ngày mới nào cần gửi.'}{of('same').length ? ` ${of('same').length} ngày đã có sẵn đúng ca này.` : ''}</p>
      {different.length > 0 && <>
        <h3>Đã đăng ký khác với lịch bạn xếp ({different.length})</h3>
        <p>Các ngày đánh dấu sẽ thay bằng lịch bạn xếp. Bỏ đánh dấu ngày nào thì giữ ca nhân viên đã đăng ký.</p>
        <label className="ws-check"><input type="checkbox" checked={replace.size === different.length} onChange={(event) => setReplace(event.target.checked ? new Set(different.map(dayKey)) : new Set())} /><span>Thay tất cả</span></label>
        <div className="ws-send-list">{different.map((day) => <label className="ws-check" key={dayKey(day)}><input type="checkbox" checked={replace.has(dayKey(day))} onChange={() => setReplace((current) => { const next = new Set(current); if (!next.delete(dayKey(day))) next.add(dayKey(day)); return next })} /><span><strong>{nameOf(day.plan.employeeId)}, {shortDate(day.plan.workDate)}</strong> Đang đăng ký {registered(day)}, bạn xếp {planned(day)}</span></label>)}</div>
      </>}
      {list('attended', 'Đã chấm công nên giữ nguyên', (day) => `Đang làm ca ${registered(day)}`)}
      {list('branch', 'Chưa gửi được vì khác chi nhánh trong hồ sơ', (day) => `Xếp tại ${[...new Set(day.plan.segments.map((segment) => branchName(segment.branchId)))].join(', ')}. Cần đổi chi nhánh của bạn này trong Nhân sự trước.`)}
      {list('off', 'Bạn xếp OFF nhưng nhân viên đã đăng ký ca', (day) => `Ca ${registered(day)} vẫn còn. Nếu cho nghỉ, hãy xóa ca này trong Lịch đăng ký ca.`)}
      {error && <p className="ws-message error" role="alert">{error}</p>}
      <div className="ws-dialog-actions"><button type="button" className="ws-button" disabled={sending} onClick={onClose}>Đóng</button><button type="submit" className="ws-button primary" disabled={sending || !total}>{sending ? 'Đang gửi…' : `Gửi ${total} ngày`}</button></div>
    </form>
  </Dialog>
}

type WageDraft = { byHour: boolean; monthly: string; days: string; hours: string; hourly: string; multiplier: string }
const digits = (value: string) => { const clean = value.replace(/\D/g, '').slice(0, 12); return clean ? Number(clean).toLocaleString('vi-VN') : '' }
const amount = (value: string) => Number(value.replace(/\D/g, '')) || null
const toDraft = (wage?: ScheduleWage): WageDraft => ({
  byHour: Boolean(wage?.hourlyRate), monthly: wage?.monthlySalary ? digits(String(Math.round(wage.monthlySalary))) : '', days: wage?.standardDays ? String(wage.standardDays) : '', hours: String(wage?.hoursPerDay || DEFAULT_HOURS_PER_DAY),
  hourly: wage?.hourlyRate ? digits(String(Math.round(wage.hourlyRate))) : '', multiplier: String(wage?.overtimeMultiplier ?? 1),
})

function WageDialog({ user, period, wages, people, onClose, onSaved }: { user: AppUser; period: string; wages: ScheduleWage[]; people: Array<{ id: string; name: string; group: WageGroup | null }>; onClose: () => void; onSaved: (wages: ScheduleWage[]) => void }) {
  const latest = (scope: string) => wages.filter((wage) => wage.scope === scope && wage.period <= period).sort((a, b) => b.period.localeCompare(a.period))[0]
  const filled = (wage?: ScheduleWage) => Boolean(wage && (wage.monthlySalary || wage.hourlyRate))
  const [initial] = useState(() => Object.fromEntries([...GROUPS, ...people.map((person) => person.id)].map((scope) => { const draft = toDraft(latest(scope)); return [scope, scope === 'full_time' && !filled(latest(scope)) ? { ...draft, days: '28' } : draft] })))
  const [drafts, setDrafts] = useState<Record<string, WageDraft>>(initial)
  const [personal, setPersonal] = useState<string[]>(() => people.filter((person) => filled(latest(person.id))).map((person) => person.id))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const update = (scope: string, patch: Partial<WageDraft>) => { setError(''); setDrafts((current) => ({ ...current, [scope]: { ...current[scope], ...patch } })) }

  async function save() {
    const changed: ScheduleWage[] = []
    for (const [scope, group, name] of [...GROUPS.map((item) => [item, item, WAGE_GROUP_LABELS[item]] as const), ...people.map((person) => [person.id, person.group, person.name] as const)]) {
      if (!group) continue
      const removed = scope !== group && !personal.includes(scope)
      if (removed && !filled(latest(scope))) continue
      const draft = removed ? toDraft() : drafts[scope]
      if (!removed && JSON.stringify(draft) === JSON.stringify(initial[scope])) continue
      const hourly = group === 'part_time' || draft.byHour
      const wage: ScheduleWage = {
        scope, period, monthlySalary: hourly ? null : amount(draft.monthly), standardDays: hourly ? null : Number(draft.days.replace(',', '.')) || null,
        hoursPerDay: hourly ? DEFAULT_HOURS_PER_DAY : Number(draft.hours.replace(',', '.')),
        hourlyRate: hourly ? amount(draft.hourly) : null, overtimeMultiplier: hourly ? 1 : Number(draft.multiplier.replace(',', '.')),
      }
      if (!removed && scope !== group && hourly && !wage.hourlyRate) { setError(`${name}: hãy nhập lương 1 giờ.`); return }
      if (!hourly && Boolean(wage.monthlySalary) !== Boolean(wage.standardDays)) { setError(`${name}: hãy nhập đủ lương tháng và số ngày công chuẩn.`); return }
      if (wage.standardDays && (wage.standardDays < 1 || wage.standardDays > 31)) { setError(`${name}: số ngày công chuẩn phải từ 1 đến 31.`); return }
      if (!(wage.hoursPerDay >= 1 && wage.hoursPerDay <= 24)) { setError(`${name}: số giờ 1 công phải từ 1 đến 24.`); return }
      if (!(wage.overtimeMultiplier >= 0 && wage.overtimeMultiplier <= 10)) { setError(`${name}: hệ số tăng ca phải từ 0 đến 10.`); return }
      changed.push(wage)
    }
    if (!changed.length) { onClose(); return }
    setSaving(true)
    try { await saveScheduleWages(user, changed); onSaved(changed) } catch (reason) { setError(errorText(reason, 'Không lưu được mức lương.')); setSaving(false) }
  }

  const fields = (scope: string, name: string, group: WageGroup) => {
    const draft = drafts[scope], monthly = amount(draft.monthly), days = Number(draft.days.replace(',', '.')), hours = Number(draft.hours.replace(',', '.')), multiplier = Number(draft.multiplier.replace(',', '.'))
    const rate = <label>Lương 1 giờ<input inputMode="numeric" aria-label={`Lương 1 giờ ${name}`} value={draft.hourly} onChange={(event) => update(scope, { hourly: digits(event.target.value) })} placeholder="Chưa nhập" /></label>
    if (group === 'part_time') return <div className="ws-wage-fields">{rate}</div>
    const mode = <label className="ws-wage-mode">Cách trả lương<select aria-label={`Cách trả lương ${name}`} value={draft.byHour ? 'hour' : 'month'} onChange={(event) => update(scope, { byHour: event.target.value === 'hour' })}><option value="month">Theo tháng (quy ra công)</option><option value="hour">Theo giờ (số giờ × lương 1 giờ)</option></select></label>
    if (draft.byHour) return <div className="ws-wage-fields">{mode}{rate}</div>
    return <><div className="ws-wage-fields">{mode}</div><div className="ws-wage-fields">
      <label>Lương tháng<input inputMode="numeric" aria-label={`Lương tháng ${name}`} value={draft.monthly} onChange={(event) => update(scope, { monthly: digits(event.target.value) })} placeholder="Chưa nhập" /></label>
      <label>Ngày công chuẩn<input inputMode="decimal" aria-label={`Ngày công chuẩn ${name}`} value={draft.days} onChange={(event) => update(scope, { days: event.target.value })} placeholder="Chưa nhập" /></label>
      <label>Số giờ 1 công<input inputMode="decimal" aria-label={`Số giờ 1 công ${name}`} value={draft.hours} onChange={(event) => update(scope, { hours: event.target.value })} /></label>
      <label>Hệ số tăng ca<input inputMode="decimal" aria-label={`Hệ số tăng ca ${name}`} value={draft.multiplier} onChange={(event) => update(scope, { multiplier: event.target.value })} /></label>
    </div>{monthly && days > 0 && hours > 0 ? <p className="ws-hours">{decimal(days * hours)} giờ/tháng. 1 công = {money(monthly / days)}, 1 giờ = {money(monthly / days / hours)}, 1 giờ tăng ca = {money(monthly / days / hours * (multiplier || 0))}</p> : null}</>
  }
  const candidates = people.filter((person) => person.group && !personal.includes(person.id))
  return <Dialog label="Mức lương" wide onClose={() => { if (!saving) onClose() }}>
    <form onSubmit={(event) => { event.preventDefault(); void save() }}>
      <h2>Mức lương</h2><p>Áp dụng từ tháng {period.slice(5)}/{period.slice(0, 4)} trở đi, cho tới khi bạn đổi mức mới. Các tháng trước giữ nguyên.</p>
      <h3>Mức chung cho tất cả chi nhánh</h3>
      {GROUPS.map((group) => <fieldset key={group}><legend>{WAGE_GROUP_LABELS[group]}</legend>{fields(group, WAGE_GROUP_LABELS[group], group)}</fieldset>)}
      <h3>Mức riêng từng người</h3>
      {people.filter((person) => person.group && personal.includes(person.id)).map((person) => <fieldset key={person.id}><legend>{person.name}</legend>{fields(person.id, person.name, person.group!)}<button type="button" className="ws-link" onClick={() => setPersonal((current) => current.filter((id) => id !== person.id))}>Bỏ mức riêng, dùng mức chung</button></fieldset>)}
      {candidates.length > 0 && <label>Thêm mức riêng cho<select value="" onChange={(event) => { const id = event.target.value; if (!id) return; const group = people.find((person) => person.id === id)!.group!; setDrafts((current) => ({ ...current, [id]: { ...current[group] } })); setPersonal((current) => [...current, id]) }}><option value="">Chọn nhân viên…</option>{candidates.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></label>}
      {error && <p className="ws-message error" role="alert">{error}</p>}
      <div className="ws-dialog-actions"><button type="button" className="ws-button" disabled={saving} onClick={onClose}>Đóng</button><button type="submit" className="ws-button primary" disabled={saving}>{saving ? 'Đang lưu…' : 'Lưu mức lương'}</button></div>
    </form>
  </Dialog>
}
