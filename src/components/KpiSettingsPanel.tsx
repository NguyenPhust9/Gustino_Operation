import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react'
import { branchPositionKpis, type PositionKpiFormula } from '../lib/commission'
import { getKpiSettingsSnapshot, KPI_SETUP_MESSAGE, refreshKpiSettings, savePositionKpis, subscribeKpiSettings } from '../lib/kpiSettings'
import type { AppUser } from '../types'
import './KpiSettingsPanel.css'

const labels = { pg_part_time: 'PG part-time', pg_full_time: 'PG full-time', shift_leader: 'Ca trưởng / Ca phó' }
const fields = [ ['weekdayTarget', 'Ngày thường'], ['weekendTarget', 'Cuối tuần'], ['monthlyTarget', 'Cả tháng'] ] as const
type Draft = { position: PositionKpiFormula['position']; weekdayTarget: string; weekendTarget: string; monthlyTarget: string }
function makeDraft(branchId: string): Draft[] {
  return branchPositionKpis(branchId).map((row) => ({ position: row.position,
    weekdayTarget: String(row.weekdayTarget), weekendTarget: String(row.weekendTarget), monthlyTarget: String(row.monthlyTarget) }))
}

export function KpiSettingsPanel({ user, branches }: { user: AppUser; branches: { id: string; name: string }[] }) {
  const state = useSyncExternalStore(subscribeKpiSettings, getKpiSettingsSnapshot)
  const [branchId, setBranchId] = useState(branches[0]?.id || '')
  const [draft, setDraft] = useState(() => makeDraft(branchId))
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const branchKeys = branches.map((branch) => branch.id).join('|')
  useEffect(() => {
    if (dirty) return // Background sync never overwrites an unsaved draft.
    const nextBranch = branches.some((branch) => branch.id === branchId) ? branchId : branches[0]?.id || ''
    setBranchId(nextBranch)
    setDraft(makeDraft(nextBranch))
  }, [branchKeys, branchId, state.revision, dirty])
  if (user.role !== 'admin') return null
  const selectedBranch = branches.find((branch) => branch.id === branchId)
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || !selectedBranch) return
    setError(''); setSuccess(''); setBusy(true)
    try {
      const targets = draft.map((row) => {
        for (const [key] of fields) if (!/^\d+$/.test(row[key].trim())) throw new Error('Nhập chỉ tiêu bằng số nguyên dương, không có dấu phân cách.')
        return { branchId, position: row.position, weekdayTarget: Number(row.weekdayTarget), weekendTarget: Number(row.weekendTarget), monthlyTarget: Number(row.monthlyTarget) }
      })
      await savePositionKpis(user, branchId, targets)
      setDirty(false)
      setSuccess(`Đã lưu KPI cho ${selectedBranch!.name}.`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không thể lưu KPI. Vui lòng thử lại.')
    } finally { setBusy(false) }
  }
  return <form className="kpi-settings" onSubmit={save}>
    <header><h3>Cài đặt KPI</h3><p>Chỉ tiêu doanh thu theo chi nhánh và vị trí · VNĐ</p></header>
    <label className="kpi-settings-branch">Chi nhánh
      <select value={branchId} disabled={busy || dirty} onChange={(event) => {
        setBranchId(event.target.value); setDraft(makeDraft(event.target.value)); setError(''); setSuccess('')
      }}>
        {!branches.length && <option value="">Chưa có chi nhánh</option>}
        {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
      </select>
    </label>
    {!state.available && <p role="alert">{KPI_SETUP_MESSAGE} Các mức bên dưới là chỉ tiêu mặc định.</p>}
    <div className="kpi-settings-grid">
      {draft.map((row, index) => <fieldset key={row.position} disabled={busy || !state.available || !selectedBranch}>
        <legend>{labels[row.position]}</legend>
        {fields.map(([key, label]) => <label key={key}>{label}<span className="kpi-money-input">
          <input aria-label={`${labels[row.position]} — ${label}`} type="text" inputMode="numeric" required value={row[key]} onChange={(event) => {
            setDraft((current) => current.map((item, i) => i === index ? { ...item, [key]: event.target.value } : item))
            setDirty(true); setSuccess(''); setError('')
          }} /><span>đ</span></span>
          <small>{Number.isSafeInteger(Number(row[key])) && Number(row[key]) > 0 ? `${Number(row[key]).toLocaleString('vi-VN')} đ` : 'Nhập số nguyên lớn hơn 0'}</small>
        </label>)}
      </fieldset>)}
    </div>
    <p className="kpi-settings-note">Ngày thường: thứ Hai–thứ Sáu. Cuối tuần: thứ Bảy, Chủ nhật. Chỉ tiêu tháng được nhập riêng.</p>
    <p className="kpi-settings-note">Cấu hình mới áp dụng ngay cho các phép tính KPI, kể cả kỳ cũ khi xem lại. Phiếu lương và báo cáo đã lưu giữ nguyên dữ liệu đã chốt.</p>
    {error && <p role="alert" className="kpi-settings-error">{error}</p>}
    {success && <p role="status" className="kpi-settings-success">{success}</p>}
    <footer>
      <button type="submit" className="primary-button" disabled={busy || !dirty || !state.available || !selectedBranch}>{busy ? 'Đang lưu…' : 'Lưu KPI'}</button>
      <button type="button" className="secondary-button" disabled={busy || !dirty} onClick={() => { setDraft(makeDraft(branchId)); setDirty(false); setError(''); setSuccess('') }}>Bỏ thay đổi</button>
      {!state.available && <button type="button" className="secondary-button" onClick={() => void refreshKpiSettings(user, true)}>Tải lại cấu hình</button>}
      {dirty && <small>Lưu hoặc bỏ thay đổi trước khi chọn chi nhánh khác.</small>}
    </footer>
  </form>
}
