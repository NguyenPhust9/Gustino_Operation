// Lịch làm do admin xếp. Đây là KẾ HOẠCH: không ghi sang đăng ký ca, chấm công hay phiếu lương.
import { apiJson } from './core'
import { shouldUseLanApi, supabase } from './supabase'
import type { AppUser, EmployeeProfile, ShiftRegistration } from '../types'

export interface ScheduleSegment { start: string; end: string; branchId: string }
export interface DayPlan { status: 'work' | 'OFF'; segments: ScheduleSegment[]; extraHours: number; note: string }
export interface WorkScheduleEntry extends DayPlan { employeeId: string; workDate: string }

export type WageGroup = 'leader' | 'full_time' | 'part_time'
export const WAGE_GROUP_LABELS: Record<WageGroup, string> = { leader: 'Ca trưởng / Ca phó', full_time: 'Full-time', part_time: 'Part-time' }
export interface ScheduleWage {
  scope: string
  period: string
  monthlySalary: number | null
  standardDays: number | null
  /** Số giờ làm tính đủ 1 công. */
  hoursPerDay: number
  hourlyRate: number | null
  overtimeMultiplier: number
}

export const DEFAULT_HOURS_PER_DAY = 10

export function wageGroup(employee: Pick<EmployeeProfile, 'role' | 'employmentType'>): WageGroup | null {
  if (employee.employmentType === 'leader' || employee.role === 'shift_leader') return 'leader'
  return employee.employmentType === 'full_time' || employee.employmentType === 'part_time' ? employee.employmentType : null
}

const toMinutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))

/** Ca kết thúc sau nửa đêm (18:00 - 06:00) được tính sang ngày hôm sau. */
export function segmentHours(segment: Pick<ScheduleSegment, 'start' | 'end'>) {
  return ((toMinutes(segment.end) - toMinutes(segment.start) + 1440) % 1440) / 60
}

export function planHours(plan: Pick<DayPlan, 'segments'>) {
  return plan.segments.reduce((sum, segment) => sum + segmentHours(segment), 0)
}

export function validatePlan(plan: DayPlan): string {
  if (plan.status !== 'work') return ''
  if (!plan.segments.length) return 'Hãy nhập ít nhất một ca.'
  if (plan.segments.length > 4) return 'Mỗi ngày tối đa 4 ca.'
  const ranges = plan.segments.map((segment) => {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(segment.start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(segment.end)) return null
    const start = toMinutes(segment.start)
    return { start, end: start + segmentHours(segment) * 60 }
  })
  if (ranges.some((range) => !range)) return 'Hãy nhập đủ giờ vào và giờ ra.'
  if (ranges.some((range) => range!.start === range!.end)) return 'Giờ vào và giờ ra không được trùng nhau.'
  if (plan.segments.some((segment) => !segment.branchId)) return 'Hãy chọn chi nhánh cho từng ca.'
  const sorted = (ranges as Array<{ start: number; end: number }>).sort((a, b) => a.start - b.start)
  if (sorted.some((range, index) => index > 0 && range.start < sorted[index - 1].end)) return 'Các ca trong ngày đang bị trùng giờ.'
  if (sorted[sorted.length - 1].end > sorted[0].start + 1440) return 'Các ca trong ngày đang bị trùng giờ.'
  if (!(plan.extraHours >= 0 && plan.extraHours <= 24)) return 'Giờ tăng ca thêm phải từ 0 đến 24.'
  return ''
}

/** Mức lương đang áp dụng: mức riêng của nhân viên trước, rồi tới mức chung của nhóm. */
export function resolveWage(wages: ScheduleWage[], employeeId: string, group: WageGroup | null, period: string) {
  const latest = (scope: string) => wages
    .filter((wage) => wage.scope === scope && wage.period <= period)
    .sort((a, b) => b.period.localeCompare(a.period))[0]
  const usable = (wage?: ScheduleWage) => Boolean(wage && (wage.hourlyRate || (group !== 'part_time' && wage.monthlySalary && wage.standardDays)))
  if (!group) return null
  const own = latest(employeeId)
  if (usable(own)) return { wage: own, personal: true }
  const shared = latest(group)
  return usable(shared) ? { wage: shared, personal: false } : null
}

/** Part-time luôn trả theo giờ; nhóm khác trả theo giờ khi mức lương đang áp dụng là lương 1 giờ. */
export const paidByHour = (group: WageGroup | null, wage?: ScheduleWage | null) => group === 'part_time' || Boolean(group && wage?.hourlyRate)

export interface DayResult { days: number; hours: number; overtime: number; pay: number | null }

/**
 * Ca trưởng / Full-time: công tính theo giờ, đủ `hoursPerDay` giờ là 1 công (28 công x 10 giờ = 280 giờ/tháng),
 * thiếu giờ thì ra công lẻ; phần quá số giờ đó là tăng ca, cộng giờ tăng ca nhập thêm.
 * Trả theo giờ (Part-time, hoặc người được nhập lương 1 giờ): mọi giờ đều trả theo giờ, không tách tăng ca.
 */
export function calculateDay(plan: DayPlan | undefined, group: WageGroup | null, wage: ScheduleWage | null): DayResult {
  if (!plan || plan.status !== 'work') return { days: 0, hours: 0, overtime: 0, pay: 0 }
  const planned = planHours(plan)
  const hours = planned + plan.extraHours
  if (paidByHour(group, wage)) return { days: 1, hours, overtime: 0, pay: wage?.hourlyRate ? hours * wage.hourlyRate : null }
  const hoursPerDay = wage?.hoursPerDay || DEFAULT_HOURS_PER_DAY
  const days = Math.min(1, planned / hoursPerDay)
  const overtime = Math.max(0, planned - hoursPerDay) + plan.extraHours
  if (!group || !wage?.monthlySalary || !wage.standardDays) return { days, hours, overtime, pay: null }
  const daily = wage.monthlySalary / wage.standardDays
  return { days, hours, overtime, pay: days * daily + overtime * (daily / hoursPerDay) * wage.overtimeMultiplier }
}

/** Phần của một ngày thuộc về chi nhánh đang xem, chia theo số giờ xếp tại từng nơi. */
export function branchShare(plan: DayPlan | undefined, branchId: string) {
  if (!plan || plan.status !== 'work') return 0
  const total = planHours(plan)
  return total ? plan.segments.filter((segment) => segment.branchId === branchId).reduce((sum, segment) => sum + segmentHours(segment), 0) / total : 0
}

/** Mức tính thử chung cho mọi người khi admin bật nút trên trang Xếp lịch làm. */
export const FLAT_HOURLY_RATE = 28000

/** Như calculateDay; khi có `flatRate` thì tiền = tổng giờ × mức đó cho mọi người, công và tăng ca vẫn giữ nguyên. */
export function dayCost(plan: DayPlan | undefined, group: WageGroup | null, wage: ScheduleWage | null, flatRate: number | null): DayResult {
  const result = calculateDay(plan, group, wage)
  return flatRate === null ? result : { ...result, pay: result.hours * flatRate }
}

export interface DayTotal { people: number; hours: number; pay: number; missing: boolean }
/** Tổng từng ngày của một chi nhánh; `missing` là có người chưa có mức lương. */
export function branchDayTotals(rows: Array<{ plans: Array<DayPlan | undefined>; results: DayResult[] }>, branchId: string, dayCount: number): DayTotal[] {
  return Array.from({ length: dayCount }, (_, day) => rows.reduce<DayTotal>((sum, row) => {
    const share = branchShare(row.plans[day], branchId)
    return { people: sum.people + Number(share > 0), hours: sum.hours + row.results[day].hours * share, pay: sum.pay + (row.results[day].pay || 0) * share, missing: sum.missing || (share > 0 && row.results[day].pay === null) }
  }, { people: 0, hours: 0, pay: 0, missing: false }))
}

/** Đổi ca đã duyệt bên Lịch đăng ký ca thành ô lịch. Chỉ đọc; ngày có ca trùng giờ được trả về ở `conflicts` để admin tự xếp. */
export type RegisteredShift = Pick<ShiftRegistration, 'userId' | 'workDate' | 'branchId' | 'startTime' | 'endTime' | 'status'>
export function planFromRegistrations(registrations: RegisteredShift[]) {
  const days = new Map<string, WorkScheduleEntry>()
  for (const item of registrations) {
    if (item.status !== 'approved') continue
    const key = `${item.userId}|${item.workDate}`
    const entry = days.get(key) || { employeeId: item.userId, workDate: item.workDate, status: 'work' as const, segments: [], extraHours: 0, note: '' }
    const segment = { start: item.startTime.slice(0, 5), end: item.endTime.slice(0, 5), branchId: item.branchId }
    if (!entry.segments.some((other) => other.start === segment.start && other.end === segment.end)) entry.segments.push(segment)
    days.set(key, entry)
  }
  const entries: WorkScheduleEntry[] = [], conflicts: WorkScheduleEntry[] = []
  for (const entry of days.values()) {
    entry.segments.sort((a, b) => a.start.localeCompare(b.start))
    ;(validatePlan(entry) ? conflicts : entries).push(entry)
  }
  return { entries, conflicts }
}

export type SendState = 'new' | 'same' | 'different' | 'attended' | 'branch' | 'off'
export interface SendDay { plan: WorkScheduleEntry; current: ShiftRegistration[]; state: SendState }

/** So lịch đã xếp với ca nhân viên đã đăng ký. Cùng quy tắc với hàm admin_send_work_schedule trên máy chủ. */
export function compareWithRegistrations(plans: WorkScheduleEntry[], registrations: ShiftRegistration[], attendedIds: Set<string>, employees: EmployeeProfile[]): SendDay[] {
  const people = new Map(employees.map((employee) => [employee.id, employee]))
  const text = (items: Array<{ start: string; end: string; branchId: string }>) => items.map((item) => `${item.start}-${item.end}@${item.branchId}`).sort().join('|')
  return plans.flatMap((plan): SendDay[] => {
    const current = registrations.filter((item) => item.userId === plan.employeeId && item.workDate === plan.workDate && item.status !== 'rejected').sort((a, b) => a.startTime.localeCompare(b.startTime))
    if (plan.status === 'OFF') return current.length ? [{ plan, current, state: 'off' }] : []
    const person = people.get(plan.employeeId)
    const state: SendState = !person?.canRoamBranches && plan.segments.some((segment) => segment.branchId !== person?.branchId) ? 'branch'
      : text(plan.segments) === text(current.map((item) => ({ start: item.startTime.slice(0, 5), end: item.endTime.slice(0, 5), branchId: item.branchId }))) ? 'same'
        : current.some((item) => attendedIds.has(item.id)) ? 'attended' : current.length ? 'different' : 'new'
    return [{ plan, current, state }]
  })
}

function assertAdmin(user: AppUser) {
  if (user.role !== 'admin') throw new Error('Chỉ Admin hệ thống được xếp lịch làm.')
}

function readable(error: { code?: string; message?: string }) {
  if (error.code === '42P01' || error.code === 'PGRST205') return new Error('Máy chủ chưa có bảng xếp lịch làm. Hãy cập nhật database trước khi dùng trang này.')
  return new Error(error.message || 'Không thể xử lý lịch làm.')
}

const PAGE_SIZE = 1000
async function readAll(build: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: any }>) {
  const rows: any[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await build(from, from + PAGE_SIZE - 1)
    if (error) throw readable(error)
    rows.push(...(data || []))
    if ((data || []).length < PAGE_SIZE) return rows
  }
}

const ENTRY_COLUMNS = 'employee_id, work_date, status, segments, extra_hours, note'
const mapEntry = (row: any): WorkScheduleEntry => ({
  employeeId: row.employee_id, workDate: row.work_date, status: row.status,
  segments: row.segments || [], extraHours: Number(row.extra_hours || 0), note: row.note || '',
})

/** Lịch của nhân viên thuộc chi nhánh, cùng những người nơi khác có ca tại chi nhánh này. */
export async function fetchWorkSchedule(user: AppUser, filters: { branchId: string; employeeIds: string[]; from: string; to: string }): Promise<WorkScheduleEntry[]> {
  assertAdmin(user)
  if (shouldUseLanApi(user) || !supabase) {
    const all = await apiJson<WorkScheduleEntry[]>(`/work-schedule?from=${filters.from}&to=${filters.to}`, {}, { user })
    const ids = new Set([...filters.employeeIds, ...all.filter((entry) => entry.segments.some((segment) => segment.branchId === filters.branchId)).map((entry) => entry.employeeId)])
    return all.filter((entry) => ids.has(entry.employeeId))
  }
  const client = supabase
  const visitors = await readAll((from, to) => client.from('work_schedule_entries').select('employee_id')
    .gte('work_date', filters.from).lte('work_date', filters.to)
    .contains('segments', JSON.stringify([{ branchId: filters.branchId }]))
    .order('employee_id').order('work_date').range(from, to))
  const ids = [...new Set([...filters.employeeIds, ...visitors.map((row) => row.employee_id as string)])]
  if (!ids.length) return []
  return (await readAll((from, to) => client.from('work_schedule_entries').select(ENTRY_COLUMNS)
    .in('employee_id', ids).gte('work_date', filters.from).lte('work_date', filters.to)
    .order('employee_id').order('work_date').range(from, to))).map(mapEntry)
}

/** Lịch admin đã xếp của mọi nhân viên ở mọi chi nhánh. */
export async function fetchAllWorkSchedule(user: AppUser, from: string, to: string): Promise<WorkScheduleEntry[]> {
  assertAdmin(user)
  if (shouldUseLanApi(user) || !supabase) return apiJson<WorkScheduleEntry[]>(`/work-schedule?from=${from}&to=${to}`, {}, { user })
  const client = supabase
  return (await readAll((start, end) => client.from('work_schedule_entries').select(ENTRY_COLUMNS)
    .gte('work_date', from).lte('work_date', to).order('employee_id').order('work_date').range(start, end))).map(mapEntry)
}

/** Ca nhân viên đã đăng ký ở mọi chi nhánh, gồm cả người đã nghỉ việc. Chỉ đọc các cột cần để vẽ lịch. */
export async function fetchRegisteredShifts(user: AppUser, from: string, to: string): Promise<RegisteredShift[]> {
  assertAdmin(user)
  if (shouldUseLanApi(user) || !supabase) return apiJson<RegisteredShift[]>(`/attendance/registrations?from=${from}&to=${to}`, {}, { user })
  const client = supabase
  return (await readAll((start, end) => client.from('shift_registrations').select('user_id, work_date, branch_id, start_time, end_time, status')
    .eq('status', 'approved').gte('work_date', from).lte('work_date', to).order('work_date').order('id').range(start, end)))
    .map((row) => ({ userId: row.user_id, workDate: row.work_date, branchId: row.branch_id, startTime: row.start_time, endTime: row.end_time, status: row.status }))
}

const entryRow = (user: AppUser, entry: WorkScheduleEntry) => ({
  employee_id: entry.employeeId, work_date: entry.workDate, status: entry.status, segments: entry.segments,
  extra_hours: entry.extraHours, note: entry.note, updated_by: user.id, updated_at: new Date().toISOString(),
})

export async function saveWorkSchedule(user: AppUser, entries: WorkScheduleEntry[]): Promise<void> {
  assertAdmin(user)
  if (!entries.length) return
  const invalid = entries.map(validatePlan).find(Boolean)
  if (invalid) throw new Error(invalid)
  if (shouldUseLanApi(user) || !supabase) {
    await apiJson('/work-schedule', { method: 'PUT', body: JSON.stringify({ entries }) }, { user })
    return
  }
  const { error } = await supabase.from('work_schedule_entries').upsert(entries.map((entry) => entryRow(user, entry)), { onConflict: 'employee_id,work_date' })
  if (error) throw readable(error)
}

/** Chỉ điền ô còn trống: máy chủ tự bỏ qua ô đã có lịch, kể cả ô chưa hiện trên màn hình. Trả về số ô đã điền. */
export async function fillEmptyWorkSchedule(user: AppUser, entries: WorkScheduleEntry[]): Promise<number> {
  assertAdmin(user)
  if (!entries.length) return 0
  if (shouldUseLanApi(user) || !supabase) {
    return (await apiJson<{ saved: number }>('/work-schedule', { method: 'PUT', body: JSON.stringify({ entries, onlyEmpty: true }) }, { user })).saved
  }
  const { data, error } = await supabase.from('work_schedule_entries').upsert(entries.map((entry) => entryRow(user, entry)), { onConflict: 'employee_id,work_date', ignoreDuplicates: true }).select('employee_id')
  if (error) throw readable(error)
  return (data || []).length
}

export interface SendResult { sent: number; replaced: number; same: number; skipped: Array<{ employeeId: string; workDate: string; reason: string }> }
/** Đưa lịch đã xếp sang Lịch đăng ký ca. Ngày đã đăng ký khác chỉ thay khi `replace` là true. */
export async function sendWorkSchedule(user: AppUser, days: Array<{ employeeId: string; workDate: string; replace: boolean }>): Promise<SendResult> {
  assertAdmin(user)
  if (shouldUseLanApi(user) || !supabase) return apiJson<SendResult>('/work-schedule/send', { method: 'POST', body: JSON.stringify({ days }) }, { user })
  const { data, error } = await supabase.rpc('admin_send_work_schedule', { p_days: days })
  if (error) throw error.code === 'PGRST202' ? new Error('Máy chủ chưa có chức năng gửi lịch. Hãy cập nhật database trước.') : readable(error)
  return data as SendResult
}

export async function clearWorkScheduleDay(user: AppUser, employeeId: string, workDate: string): Promise<void> {
  assertAdmin(user)
  if (shouldUseLanApi(user) || !supabase) {
    await apiJson('/work-schedule', { method: 'DELETE', body: JSON.stringify({ employeeId, workDate }) }, { user })
    return
  }
  const { error } = await supabase.from('work_schedule_entries').delete().eq('employee_id', employeeId).eq('work_date', workDate)
  if (error) throw readable(error)
}

export async function fetchScheduleWages(user: AppUser): Promise<ScheduleWage[]> {
  assertAdmin(user)
  if (shouldUseLanApi(user) || !supabase) return apiJson<ScheduleWage[]>('/work-schedule/wages', {}, { user })
  const client = supabase
  const number = (value: unknown) => value === null || value === undefined ? null : Number(value)
  return (await readAll((from, to) => client.from('work_schedule_wages')
    .select('scope, period, monthly_salary, standard_days, hours_per_day, hourly_rate, overtime_multiplier').order('scope').order('period').range(from, to)))
    .map((row) => ({ scope: row.scope, period: row.period, monthlySalary: number(row.monthly_salary), standardDays: number(row.standard_days), hoursPerDay: Number(row.hours_per_day), hourlyRate: number(row.hourly_rate), overtimeMultiplier: Number(row.overtime_multiplier) }))
}

export async function saveScheduleWages(user: AppUser, wages: ScheduleWage[]): Promise<void> {
  assertAdmin(user)
  if (!wages.length) return
  if (shouldUseLanApi(user) || !supabase) {
    await apiJson('/work-schedule/wages', { method: 'PUT', body: JSON.stringify({ wages }) }, { user })
    return
  }
  const { error } = await supabase.from('work_schedule_wages').upsert(wages.map((wage) => ({
    scope: wage.scope, period: wage.period, monthly_salary: wage.monthlySalary, standard_days: wage.standardDays, hours_per_day: wage.hoursPerDay,
    hourly_rate: wage.hourlyRate, overtime_multiplier: wage.overtimeMultiplier, updated_by: user.id, updated_at: new Date().toISOString(),
  })), { onConflict: 'scope,period' })
  if (error) throw readable(error)
}

/** Doanh thu POS sau giảm giá theo ngày. Chỉ đọc hai cột cần dùng, không tải chi tiết hóa đơn. */
export async function fetchBranchDailyRevenue(user: AppUser, branchId: string, from: string, to: string): Promise<Record<string, number>> {
  assertAdmin(user)
  let rows: Array<{ date: string; amount: number }>
  if (shouldUseLanApi(user) || !supabase) {
    rows = (await apiJson<any[]>(`/sales-receipts/range?branchIds=${encodeURIComponent(branchId)}&from=${from}&to=${to}`, {}, { user }))
      .map((row) => ({ date: row.businessDate, amount: Number(row.totalAmount || 0) }))
  } else {
    const client = supabase
    rows = (await readAll((start, end) => client.from('sales_receipts').select('business_date, total_amount').eq('branch_id', branchId)
      .gte('business_date', from).lte('business_date', to).order('business_date').order('id').range(start, end)))
      .map((row) => ({ date: row.business_date, amount: Number(row.total_amount || 0) }))
  }
  const totals: Record<string, number> = {}
  for (const row of rows) totals[row.date] = (totals[row.date] || 0) + row.amount
  return totals
}
