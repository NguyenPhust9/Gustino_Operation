import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react'
import { branchBillTarget, effectiveBillPolicy } from '../lib/billCommission'
import { BILL_SETUP_MESSAGE, getBillSettingsSnapshot, refreshBillSettings, saveBillPolicy, subscribeBillSettings } from '../lib/billCommissionSettings'
import type { AppUser } from '../types'
import './KpiSettingsPanel.css'

const FIRST_MONTH = '2026-12'
function currentMonth() {
  const now = new Date()
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  return month < FIRST_MONTH ? FIRST_MONTH : month
}

export function BillCommissionSettingsPanel({ user, branches }: { user: AppUser; branches: { id: string; name: string }[] }) {
  const state = useSyncExternalStore(subscribeBillSettings, getBillSettingsSnapshot)
  const [branchId, setBranchId] = useState(branches[0]?.id || '')
  const [month, setMonth] = useState(currentMonth)
  const targetText = (id: string, period: string) => String(branchBillTarget(id, `${period}-01`) || '')
  const [target, setTarget] = useState(() => targetText(branchId, month))
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const branchKeys = branches.map((row) => row.id).join('|')
  useEffect(() => {
    if (dirty || busy) return
    const next = branches.some((row) => row.id === branchId) ? branchId : branches[0]?.id || ''
    setBranchId(next); setTarget(targetText(next, month))
  }, [branchKeys, branchId, month, state.revision, dirty, busy])
  if (user.role !== 'admin') return null
  const sourceMonth = effectiveBillPolicy(branchId, `${month}-01`)?.month
  const inherited = !dirty && sourceMonth && sourceMonth !== month
  const selected = branches.find((row) => row.id === branchId)
  async function save(event: FormEvent) {
    event.preventDefault()
    if (busy || !selected) return
    setBusy(true); setError(''); setSuccess('')
    try {
      if (!/^\d+$/.test(target.trim())) throw new Error('Nhập số nguyên dương, không có dấu phân cách.')
      await saveBillPolicy(user, { branchId, month, dailyTarget: Number(target) })
      setDirty(false); setSuccess(`Đã lưu KPI chi nhánh ${selected!.name}, tháng ${month}.`)
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Không thể lưu chính sách.') }
    finally { setBusy(false) }
  }
  return <form className="kpi-settings" onSubmit={save}>
    <header><h3>KPI chi nhánh & Hoa hồng bill</h3><p>Đặt mốc doanh thu ngày theo từng tháng · VNĐ</p></header>
    <div className="kpi-settings-grid">
      <label>Chi nhánh<select value={branchId} disabled={dirty || busy} onChange={(event) => { setBranchId(event.target.value); setSuccess(''); setError('') }}>
        {!branches.length && <option value="">Chưa có chi nhánh</option>}
        {branches.map((row) => <option value={row.id} key={row.id}>{row.name}</option>)}
      </select></label>
      <label>Tháng áp dụng<input type="month" min={FIRST_MONTH} required value={month} disabled={dirty || busy} onChange={(event) => { setMonth(event.target.value); setSuccess(''); setError('') }} /></label>
      <label>KPI doanh thu chi nhánh / ngày<input type="text" inputMode="numeric" required value={target} disabled={busy || !selected || !state.available} onChange={(event) => { setTarget(event.target.value); setDirty(true); setSuccess(''); setError('') }} />
        <small>{Number.isSafeInteger(Number(target)) && Number(target) > 0 ? `${Number(target).toLocaleString('vi-VN')} đ / ngày${inherited ? ` · đang dùng mốc tháng ${sourceMonth}` : ''}` : 'Chưa thiết lập cho tháng này'}</small>
      </label>
    </div>
    <table><thead><tr><th>Túi hạt dẻ rang / nướng / tuyết</th><th>Hoa hồng mỗi túi</th></tr></thead><tbody>
      <tr><td>Túi 33K</td><td>2.000đ</td></tr>
      <tr><td>Túi 95K (300g)</td><td>5.000đ</td></tr>
      <tr><td>Túi 500g</td><td>0đ</td></tr>
      <tr><td>Túi 330K (1kg)</td><td>10.000đ</td></tr>
    </tbody></table>
    <p className="kpi-settings-note">Chi nhánh đạt mốc doanh thu ngày thì tất cả bill trong ngày được tính hoa hồng cho người bán, kể cả bill bán trước lúc đạt mốc. Chưa đạt thì hoa hồng bằng 0. Hoa hồng tính theo số túi hạt dẻ đã bán, voucher không làm giảm hoa hồng; bánh, khoai và món khác không được tính.</p>
    <p className="kpi-settings-note">Chính sách này thay thưởng KPI ngày/tuần. Tháng chưa đặt mốc sẽ tự dùng mốc của tháng gần nhất trước đó. Thay đổi mốc sẽ tính lại hoa hồng chưa chốt của tháng được chọn và các tháng sau đang dùng lại mốc này.</p>
    {!state.available && <p role="alert">{BILL_SETUP_MESSAGE}</p>}
    {error && <p role="alert">{error}</p>}{success && <p role="status">{success}</p>}
    <footer>
      <button className="primary-button" type="submit" disabled={busy || !dirty || !selected || !state.available}>{busy ? 'Đang lưu…' : 'Lưu KPI chi nhánh'}</button>
      <button className="secondary-button" type="button" disabled={busy || !dirty} onClick={() => { setTarget(targetText(branchId, month)); setDirty(false); setError(''); setSuccess('') }}>Bỏ thay đổi</button>
      {!state.available && <button className="secondary-button" type="button" onClick={() => void refreshBillSettings(user, true)}>Tải lại</button>}
      {dirty && <small>Lưu hoặc bỏ thay đổi trước khi chuyển chi nhánh, tháng.</small>}
    </footer>
  </form>
}
