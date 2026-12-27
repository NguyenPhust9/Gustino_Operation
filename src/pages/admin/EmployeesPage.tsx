import { useEffect, useMemo, useState } from 'react'
import { Pagination } from '../../components/admin/Pagination'
import { ErpListToolbar } from '../../components/admin/ErpListToolbar'
import { isBranchlessRole, roleLabel } from '../../lib/access'
import { emailToUsername } from '../../lib/authIdentity'
import { localDateKey } from '../../lib/dates'
import { payslipAccessUntil } from '../../lib/employmentStatus'
import { canReceivePayslip } from '../../lib/payroll'
import type { EmployeeProfile, EmploymentStatus, EmploymentType, Role } from '../../types'

interface EmployeesPageProps {
  employees: EmployeeProfile[]
  branches: Array<{ id: string; name: string }>
  loading: boolean
  createOpen: boolean
  // Bỏ trống với vai trò chỉ xem (SUP MT): thiếu handler thì ErpListToolbar không vẽ nút "Tạo mới".
  onToggleCreate?: () => void
  onOpenEmployee: (employee: EmployeeProfile) => void
  /** Chỉ Admin hệ thống. Bỏ trống thì bảng chỉ để xem. */
  onChangeStatus?: (employee: EmployeeProfile, status: EmploymentStatus, endDate?: string) => Promise<void>
}

type StatusFilter = 'all' | EmploymentStatus | 'inactive'
interface StatusUndo { employee: EmployeeProfile; status: EmploymentStatus; endDate?: string }

const STATUS_TABS: Array<[StatusFilter, string]> = [
  ['all', 'Tất cả'], ['working', 'Đang làm việc'], ['probation', 'Thử việc'], ['ended', 'Nghỉ việc'], ['inactive', 'Ngừng hoạt động'],
]

export function EmployeesPage({
  employees,
  branches,
  loading,
  createOpen,
  onToggleCreate,
  onOpenEmployee,
  onChangeStatus,
}: EmployeesPageProps) {
  const [search, setSearch] = useState('')
  const [branchId, setBranchId] = useState('')
  const [status, setStatus] = useState<StatusFilter>('all')
  const [role, setRole] = useState<'all' | Role>('all')
  const [employmentType, setEmploymentType] = useState<'all' | EmploymentType>('all')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(20)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [endDate, setEndDate] = useState(localDateKey())
  const [busyIds, setBusyIds] = useState<Set<string>>(new Set())
  const [notice, setNotice] = useState<{ text: string; failed?: boolean; undo?: StatusUndo[] } | null>(null)

  const branchMap = useMemo(() => new Map(branches.map((branch) => [branch.id, branch.name])), [branches])
  const matchedEmployees = useMemo(() => employees.filter((employee) => {
    const query = normalizeSearch(search)
    const branchName = branchMap.get(employee.branchId || '') || ''
    const matchesSearch = !query || normalizeSearch([
      employee.name,
      employee.email,
      employee.positionTitle,
      roleLabel(employee.role),
      branchName,
    ].filter(Boolean).join(' ')).includes(query)
    const matchesBranch = !branchId
      || employee.branchId === branchId
      || (isBranchlessRole(employee.role) && branchId === 'all-branches')
    const matchesRole = role === 'all' || employee.role === role
    const matchesType = employmentType === 'all' || employee.employmentType === employmentType
    return matchesSearch && matchesBranch && matchesRole && matchesType
  }), [branchId, branchMap, employees, employmentType, role, search])
  // Số trên từng thẻ theo đúng ô tìm kiếm và bộ lọc đang bật.
  const statusCounts = useMemo(() => {
    const counts: Record<StatusFilter, number> = { all: matchedEmployees.length, working: 0, probation: 0, ended: 0, inactive: 0 }
    matchedEmployees.forEach((employee) => { counts[employeeStatus(employee)] += 1 })
    return counts
  }, [matchedEmployees])
  const filteredEmployees = useMemo(
    () => matchedEmployees.filter((employee) => status === 'all' || employeeStatus(employee) === status),
    [matchedEmployees, status],
  )

  useEffect(() => { setPage(1); setSelectedIds(new Set()) }, [search, branchId, status, role, employmentType])
  const totalPages = Math.max(1, Math.ceil(filteredEmployees.length / pageSize))
  const safePage = Math.min(page, totalPages)
  const rows = filteredEmployees.slice((safePage - 1) * pageSize, safePage * pageSize)

  const canMarkEnded = (employee: EmployeeProfile) => Boolean(onChangeStatus)
    && employee.role !== 'admin' && employee.active !== false && employee.employmentStatus !== 'ended'
  const selectableRows = rows.filter(canMarkEnded)
  const selectedEmployees = employees.filter((employee) => selectedIds.has(employee.id) && canMarkEnded(employee))
  const allRowsSelected = selectableRows.length > 0 && selectableRows.every((employee) => selectedIds.has(employee.id))
  const saving = busyIds.size > 0

  function toggleSelected(ids: string[], selected: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current)
      ids.forEach((id) => { if (selected) next.add(id); else next.delete(id) })
      return next
    })
  }

  async function applyStatus(changes: StatusUndo[], doneText: (names: string) => string, allowUndo = true) {
    if (!onChangeStatus || saving || !changes.length) return
    setNotice(null)
    setBusyIds(new Set(changes.map((change) => change.employee.id)))
    const done: StatusUndo[] = []
    const failed: string[] = []
    for (const { employee, status: nextStatus, endDate: nextEndDate } of changes) {
      try {
        await onChangeStatus(employee, nextStatus, nextEndDate)
        done.push({ employee, status: employee.employmentStatus || 'working', endDate: employee.employmentEndDate })
      } catch (reason) {
        failed.push(`${employee.name} (${reason instanceof Error ? reason.message : (reason as { message?: string })?.message || 'lỗi kết nối'})`)
      }
    }
    toggleSelected(done.map((change) => change.employee.id), false)
    setBusyIds(new Set())
    const names = done.length === 1 ? done[0].employee.name : `${done.length} nhân viên`
    setNotice({
      text: [done.length ? doneText(names) : '', failed.length ? `Chưa cập nhật được: ${failed.join(', ')}.` : ''].filter(Boolean).join(' '),
      failed: failed.length > 0,
      undo: allowUndo && done.length ? done : undefined,
    })
  }

  const markEnded = (targets: EmployeeProfile[], date: string) => applyStatus(
    targets.map((employee) => ({ employee, status: 'ended', endDate: date })),
    (names) => `Đã đánh dấu ${names} nghỉ việc từ ${formatDate(date)}. ${
      targets.every((employee) => canReceivePayslip(employee.role)) && payslipAccessUntil(date) >= localDateKey()
        ? `Chỉ còn đăng nhập xem phiếu lương đến hết ${formatDate(payslipAccessUntil(date))}.`
        : 'Tài khoản đã khóa đăng nhập, trừ nhân viên còn trong 45 ngày xem phiếu lương.'}`,
  )

  return (
    <section className="admin-module-page admin-employees-page">
      <header className="admin-module-header">
        <div>
          <span>Nhân sự / Nhân viên</span>
          <h2>Nhân viên</h2>
        </div>
      </header>

      <ErpListToolbar
        title="nhân viên"
        count={filteredEmployees.length}
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Tìm tên, tài khoản, vị trí, chi nhánh…"
        primaryLabel={onToggleCreate ? (createOpen ? 'Đóng' : 'Tạo mới') : undefined}
        onPrimary={onToggleCreate}
        filters={<div className="admin-employee-directory-filters">
        <label>Chi nhánh
          <select value={branchId} onChange={(event) => setBranchId(event.target.value)}>
            <option value="">Tất cả</option>
            <option value="all-branches">Toàn hệ thống</option>
            {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </select>
        </label>
        <label>Vai trò
          <select value={role} onChange={(event) => setRole(event.target.value as typeof role)}>
            <option value="all">Tất cả</option>
            <option value="admin">Admin hệ thống</option>
            <option value="manager">Quản lý</option>
            <option value="supmt">Giám sát (SUP MT)</option>
            <option value="shift_leader">Ca trưởng</option>
            <option value="staff">Nhân viên</option>
            <option value="cashier">Thu ngân POS</option>
            <option value="kitchen">Bếp</option>
          </select>
        </label>
        <label>Nhóm làm việc
          <select value={employmentType} onChange={(event) => setEmploymentType(event.target.value as typeof employmentType)}>
            <option value="all">Tất cả</option>
            <option value="leader">Ca trưởng / Ca phó</option>
            <option value="full_time">Full-time</option>
            <option value="part_time">Part-time</option>
          </select>
        </label>
        </div>}
      />

      <div className="employee-status-tabs" role="group" aria-label="Lọc theo tình trạng">
        {STATUS_TABS.filter(([id]) => id === 'all' || id === status || statusCounts[id] > 0).map(([id, label]) => (
          <button type="button" key={id} aria-pressed={status === id} onClick={() => setStatus(id)}>{label} <b>{statusCounts[id]}</b></button>
        ))}
      </div>

      {notice && (
        <div className={`employee-status-notice ${notice.failed ? 'failed' : ''}`} role={notice.failed ? 'alert' : 'status'}>
          <span>{notice.text}</span>
          {notice.undo && <button type="button" disabled={saving} onClick={() => void applyStatus(
            notice.undo!, (names) => `Đã hoàn tác cho ${names}.`, false,
          )}>Hoàn tác</button>}
          <button type="button" aria-label="Đóng thông báo" onClick={() => setNotice(null)}>×</button>
        </div>
      )}

      {selectedEmployees.length > 0 && (
        <form className="employee-bulk-bar" onSubmit={(event) => { event.preventDefault(); void markEnded(selectedEmployees, endDate) }}>
          <strong>Đã chọn {selectedEmployees.length}</strong>
          <label>Ngày nghỉ<input type="date" required max={localDateKey()} value={endDate} onChange={(event) => setEndDate(event.target.value)} /></label>
          <button type="submit" className="employee-bulk-submit" disabled={saving}>{saving ? 'Đang lưu…' : 'Đánh dấu nghỉ việc'}</button>
          <button type="button" disabled={saving} onClick={() => setSelectedIds(new Set())}>Bỏ chọn</button>
        </form>
      )}

      <div className="admin-data-table-scroll">
        <table className="admin-data-table employee-table">
          <thead>
            <tr>
              {onChangeStatus && <th className="employee-select-cell"><input type="checkbox" aria-label="Chọn tất cả nhân viên đang làm trong trang" checked={allRowsSelected} disabled={!selectableRows.length || saving} onChange={(event) => toggleSelected(selectableRows.map((employee) => employee.id), event.target.checked)} /></th>}
              <th>Nhân viên</th><th>Vị trí</th><th>Chi nhánh</th><th>Tình trạng</th><th>Tài khoản</th><th aria-label="Thao tác" />
            </tr>
          </thead>
          <tbody>
            {rows.map((employee) => (
              <tr key={employee.id} className={[selectedIds.has(employee.id) ? 'selected' : '', employeeStatus(employee) === 'ended' ? 'ended' : ''].filter(Boolean).join(' ')} onClick={() => onOpenEmployee(employee)}>
                {onChangeStatus && <td className="employee-select-cell" onClick={(event) => event.stopPropagation()}>
                  {canMarkEnded(employee) && <label><input type="checkbox" aria-label={`Chọn ${employee.name}`} checked={selectedIds.has(employee.id)} disabled={saving} onChange={(event) => toggleSelected([employee.id], event.target.checked)} /></label>}
                </td>}
                <td><span className="admin-table-person"><i>{employee.avatarUrl ? <img src={employee.avatarUrl} alt="" /> : employee.name.slice(0, 1).toUpperCase()}</i><b>{employee.name}</b></span></td>
                <td>{employee.positionTitle || roleLabel(employee.role)}</td>
                <td>{employee.role === 'manager' ? 'Toàn hệ thống' : employee.role === 'kitchen' ? 'Bếp trung tâm' : branchMap.get(employee.branchId || '') || 'Chưa gán'}</td>
                <td><span className={`admin-status-badge ${employee.active === false ? 'inactive' : employee.employmentStatus || 'working'}`}>{employmentStatusLabel(employee)}</span>{employeeStatus(employee) === 'ended' && employee.employmentEndDate && <small className="employee-end-date">từ {formatDate(employee.employmentEndDate)}</small>}</td>
                <td>@{emailToUsername(employee.email) || employee.id}</td>
                <td className="employee-row-actions">
                  {canMarkEnded(employee) && <button type="button" className="employee-quick-end" disabled={saving} aria-label={`Đánh dấu ${employee.name} nghỉ việc từ hôm nay`} onClick={(event) => { event.stopPropagation(); void markEnded([employee], localDateKey()) }}>{busyIds.has(employee.id) ? 'Đang lưu…' : 'Cho nghỉ'}</button>}
                  {onChangeStatus && employeeStatus(employee) === 'ended' && <button type="button" className="employee-quick-return" disabled={saving} aria-label={`Đánh dấu ${employee.name} đi làm lại`} onClick={(event) => { event.stopPropagation(); void applyStatus([{ employee, status: 'working' }], (names) => `Đã chuyển ${names} về đang làm việc và mở lại đăng nhập.`) }}>{busyIds.has(employee.id) ? 'Đang lưu…' : 'Đi làm lại'}</button>}
                  <button type="button" className="admin-row-action" onClick={(event) => { event.stopPropagation(); onOpenEmployee(employee) }}>Xem →</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {loading && <p className="empty-copy">Đang tải danh sách nhân sự…</p>}
      {!loading && !rows.length && <p className="empty-copy">Không có nhân viên phù hợp bộ lọc.</p>}
      {!loading && filteredEmployees.length > 0 && (
        <Pagination
          total={filteredEmployees.length}
          page={safePage}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={(size) => { setPageSize(size); setPage(1) }}
        />
      )}
    </section>
  )
}

function normalizeSearch(value: string) {
  return value.trim().toLocaleLowerCase('vi').normalize('NFD').replace(/\p{Diacritic}/gu, '')
}

function employeeStatus(employee: EmployeeProfile): EmploymentStatus | 'inactive' {
  return employee.active === false ? 'inactive' : employee.employmentStatus || 'working'
}

function formatDate(value: string) {
  return value.split('-').reverse().join('/')
}

function employmentStatusLabel(employee: EmployeeProfile) {
  if (employee.active === false) return 'Ngừng hoạt động'
  if (employee.employmentStatus === 'probation') return 'Thử việc'
  if (employee.employmentStatus === 'ended') return 'Nghỉ việc'
  return 'Đang làm việc'
}
