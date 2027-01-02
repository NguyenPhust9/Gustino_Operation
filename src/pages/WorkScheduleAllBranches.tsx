import { useEffect, useMemo, useState } from 'react'
import { localDateKeyWeekday } from '../lib/dates'
import { KITCHEN_PAYROLL_BRANCH } from '../lib/payroll'
import { branchDayTotals, dayCost, fetchAllWorkSchedule, fetchRegisteredShifts, planFromRegistrations, resolveWage, wageGroup, type DayTotal, type ScheduleWage, type WorkScheduleEntry } from '../lib/workSchedule'
import type { AppUser, EmployeeProfile } from '../types'

const WEEKDAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7']
const number = (value: number) => Math.round(value).toLocaleString('vi-VN')
const hoursText = (value: number) => `${value.toLocaleString('vi-VN', { maximumFractionDigits: 2 })}h`
const shortDate = (date: string) => `${date.slice(8)}/${date.slice(5, 7)}`
const addDays = (lines: DayTotal[][], count: number) => Array.from({ length: count }, (_, day) => lines.reduce<DayTotal>((sum, line) => ({
  people: sum.people + line[day].people, hours: sum.hours + line[day].hours, pay: sum.pay + line[day].pay, missing: sum.missing || line[day].missing,
}), { people: 0, hours: 0, pay: 0, missing: false }))
const addUp = (days: DayTotal[]) => days.reduce((sum, day) => ({ hours: sum.hours + day.hours, pay: sum.pay + day.pay, missing: sum.missing || day.missing }), { hours: 0, pay: 0, missing: false })

/** Chi phí nhân sự dự kiến từng ngày của mọi điểm bán. Chỉ đọc, tính cùng công thức với bảng từng chi nhánh. */
export function WorkScheduleAllBranches({ user, employees, branches, dates, today, wages, flatRate, settled, onOpenBranch, onOpenWages }: {
  user: AppUser; employees: EmployeeProfile[] | null; branches: ReadonlyArray<{ id: string; name: string }>; dates: string[]; today: string
  wages: ScheduleWage[]; flatRate: number | null; settled: () => Promise<unknown>; onOpenBranch: (branchId: string) => void; onOpenWages: () => void
}) {
  const [data, setData] = useState<{ key: string; entries: WorkScheduleEntry[]; conflicts: WorkScheduleEntry[] } | null>(null)
  const [failed, setFailed] = useState('')
  const [retry, setRetry] = useState(0)
  const period = dates[0].slice(0, 7)
  const branchKey = branches.map((branch) => branch.id).join('|')
  const key = `${period}|${branchKey}`

  useEffect(() => {
    if (!employees) return
    let active = true
    setFailed('')
    const from = dates[0], to = dates[dates.length - 1]
    // Chờ các ô đang lưu xong rồi mới đọc.
    settled().then(() => Promise.all([fetchRegisteredShifts(user, from, to), fetchAllWorkSchedule(user, from, to)])).then(([shifts, saved]) => {
      if (!active) return
      const known = new Set(employees.map((employee) => employee.id)), places = new Set(branches.map((branch) => branch.id))
      const keyOf = (entry: WorkScheduleEntry) => `${entry.employeeId}|${entry.workDate}`
      const plan = planFromRegistrations(shifts.filter((shift) => known.has(shift.userId) && places.has(shift.branchId)))
      const savedKeys = new Set(saved.map(keyOf))
      setData({
        key, entries: [...new Map([...plan.entries, ...saved].map((entry) => [keyOf(entry), entry])).values()],
        conflicts: plan.conflicts.filter((entry) => !savedKeys.has(keyOf(entry))),
      })
    }).catch((reason) => { if (active) setFailed(reason instanceof Error && reason.message ? reason.message : 'Không tải được lịch của các điểm bán.') })
    return () => { active = false }
  }, [employees, key, retry])

  const ready = data?.key === key ? data : null
  const view = useMemo(() => {
    if (!ready || !employees) return null
    const plans = new Map<string, Map<string, WorkScheduleEntry>>()
    for (const entry of ready.entries) {
      if (!plans.has(entry.employeeId)) plans.set(entry.employeeId, new Map())
      plans.get(entry.employeeId)!.set(entry.workDate, entry)
    }
    const rows = employees.filter((employee) => plans.has(employee.id)).map((employee) => {
      const group = wageGroup(employee), wage = resolveWage(wages, employee.id, group, period)?.wage || null
      const own = dates.map((date) => plans.get(employee.id)!.get(date))
      return { name: employee.name, plans: own, results: own.map((plan) => dayCost(plan, group, wage, flatRate)) }
    })
    const lines = branches.map((branch) => ({ branch, days: branchDayTotals(rows, branch.id, dates.length) }))
    const selling = lines.filter((line) => line.branch.id !== KITCHEN_PAYROLL_BRANCH.id)
    const kitchen = lines.find((line) => line.branch.id === KITCHEN_PAYROLL_BRANCH.id && line.days.some((day) => day.hours > 0))
    const total = addDays(selling.map((line) => line.days), dates.length)
    return { selling, kitchen, total, withKitchen: kitchen ? addDays([total, kitchen.days], dates.length) : null, missing: rows.filter((row) => row.results.some((result) => result.pay === null)).map((row) => row.name) }
  }, [ready, employees, branchKey, wages, flatRate, period])

  const cost = (value: Pick<DayTotal, 'hours' | 'pay' | 'missing'>) => value.hours > 0 && <>{value.pay || !value.missing ? number(value.pay) : '?'}<small>{hoursText(value.hours)}</small></>
  const cells = (days: DayTotal[]) => <>{days.map((day, index) => <td key={dates[index]}>{cost(day)}</td>)}<td className="num">{cost(addUp(days))}</td></>
  const month = view && addUp(view.total)
  const todayIndex = dates.indexOf(today)
  const workingDays = view ? view.total.filter((day) => day.hours > 0).length : 0
  const amount = (value: { pay: number; hours: number; missing: boolean }) => value.missing && !value.pay ? '?' : `${number(value.pay)}đ`

  return <>
    {failed && <p className="ws-message error" role="alert">{failed} <button type="button" onClick={() => setRetry((value) => value + 1)}>Tải lại</button></p>}
    {view && month && <div className="ws-summary">
      <div><span>{todayIndex < 0 ? 'Hôm nay' : `Hôm nay ${shortDate(today)}, tất cả điểm bán`}</span><strong>{todayIndex < 0 ? '-' : amount(view.total[todayIndex])}</strong><small>{todayIndex < 0 ? 'Không nằm trong tháng đang xem' : `${view.total[todayIndex].people} lượt người, ${hoursText(view.total[todayIndex].hours)}`}</small></div>
      <div><span>Cả tháng, tất cả điểm bán</span><strong>{amount(month)}</strong><small>{hoursText(month.hours)} đã xếp</small></div>
      <div><span>Trung bình một ngày</span><strong>{workingDays ? amount({ ...month, pay: month.pay / workingDays }) : '-'}</strong><small>Tính trên {workingDays} ngày đã có lịch</small></div>
    </div>}
    {view && view.missing.length > 0 && <p className="ws-message warn">Chưa có lương của {view.missing.join(', ')} nên tổng chưa gồm tiền của {view.missing.length === 1 ? 'bạn này' : 'các bạn này'}. <button type="button" onClick={onOpenWages}>Nhập mức lương</button></p>}
    {ready && ready.conflicts.length > 0 && <p className="ws-message warn">Đăng ký bị trùng giờ nên chưa tính: {ready.conflicts.map((entry) => `${employees?.find((employee) => employee.id === entry.employeeId)?.name || ''} ngày ${shortDate(entry.workDate)}`).join(', ')}.</p>}
    <div className="ws-scroll" aria-busy={!view}>
      <table className="ws-all">
        <thead><tr><th className="ws-name" scope="col">Điểm bán</th>
          {dates.map((date) => { const weekday = localDateKeyWeekday(date); return <th scope="col" key={date} className={`${weekday === 0 || weekday === 6 ? 'weekend' : ''} ${date === today ? 'today' : ''}`}><span>{WEEKDAYS[weekday]}</span>{shortDate(date)}</th> })}
          <th scope="col">Cả tháng</th></tr></thead>
        {view && <><tbody>{view.selling.map(({ branch, days }) => <tr key={branch.id}><th scope="row" className="ws-name"><button type="button" className="ws-person" title="Xem lịch điểm bán này" onClick={() => onOpenBranch(branch.id)}><strong>{branch.name}</strong></button></th>{cells(days)}</tr>)}</tbody>
          <tfoot>
            <tr className="ws-total"><th scope="row" className="ws-name">Tổng các điểm bán</th>{cells(view.total)}</tr>
            {view.kitchen && view.withKitchen && <>
              <tr><th scope="row" className="ws-name"><button type="button" className="ws-person" title="Xem lịch bếp" onClick={() => onOpenBranch(KITCHEN_PAYROLL_BRANCH.id)}><strong>{KITCHEN_PAYROLL_BRANCH.name}</strong></button></th>{cells(view.kitchen.days)}</tr>
              <tr><th scope="row" className="ws-name">Tổng gồm cả bếp</th>{cells(view.withKitchen)}</tr>
            </>}
          </tfoot></>}
      </table>
      {!view && <p className="ws-empty">{failed ? 'Chưa tải được lịch.' : 'Đang tải lịch…'}</p>}
    </div>
    <p className="ws-hint">Đơn vị: đồng. Tính theo lịch đã xếp và ca nhân viên đăng ký, chưa phải giờ chấm công thực tế. Bấm tên điểm bán để xem lịch từng người.</p>
  </>
}
