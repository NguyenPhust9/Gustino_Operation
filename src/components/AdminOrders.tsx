import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import './AdminOrders.css'
import { CancelOrderDialog } from './CancelOrderDialog'
import { getProducts } from '../lib/constants'
import { localDateKey } from '../lib/dates'
import { fetchConfiguredProducts } from '../lib/products'
import {
  canCancelSupplyRequest, cancelSupplyRequests, createBranchSupplyOrders, groupSupplyOrders,
  type SupplyDeliveryPeriod, type SupplyOrder, type SupplyRequest, type SupplyRequestStatus,
} from '../lib/supplyRequests'
import type { AppUser, Branch, Product } from '../types'

export type QuickRange = 'today' | 'month' | 'previousMonth'

interface Props {
  user: AppUser
  branches: Pick<Branch, 'id' | 'name'>[]
  /** Ca trưởng: khóa cứng một chi nhánh, thấy mọi đơn của chi nhánh đó. Bỏ trống là admin: chọn chi nhánh, chỉ thấy đơn mình gửi. */
  lockedBranch?: Pick<Branch, 'id' | 'name'>
  requests: SupplyRequest[]
  branchName: (id?: string) => string
  branchId: string
  onBranchChange: (id: string) => void
  from: string
  to: string
  onFromChange: (value: string) => void
  onToChange: (value: string) => void
  quickRange: QuickRange | ''
  onQuickRange: (kind: QuickRange) => void
  onChanged: () => void
}

interface DraftLine { id: string; productName: string; custom: boolean; quantity: string; unit: string; note: string; hint: string }

const CUSTOM = '__custom__'
const UNITS = ['kg', 'túi', 'thùng', 'hộp', 'cái', 'chai', 'phần', 'lít']
const PERIODS: Array<[SupplyDeliveryPeriod, string]> = [['morning', 'Sáng'], ['noon', 'Trưa'], ['afternoon', 'Chiều']]
const PRODUCT_GROUPS: Array<[Product['category'], string]> = [['raw', 'Hàng bếp giao'], ['finished', 'Thành phẩm'], ['packaging', 'Bao bì']]
const QUICK_RANGES: Array<[QuickRange, string]> = [['today', 'Hôm nay'], ['month', 'Tháng này'], ['previousMonth', 'Tháng trước']]
const HISTORY_STEP = 20

const emptyLine = (): DraftLine => ({ id: `${Date.now()}-${Math.random().toString(36).slice(2)}`, productName: '', custom: false, quantity: '', unit: 'kg', note: '', hint: '' })
const hasContent = (line: DraftLine) => Boolean(line.productName.trim() || line.quantity || line.note.trim())
const formatQuantity = (value: number) => Number(value.toFixed(2)).toLocaleString('vi-VN')
const formatDay = (value?: string) => value ? value.split('-').reverse().join('/') : '—'
const periodLabel = (period?: SupplyDeliveryPeriod) => PERIODS.find(([id]) => id === period)?.[1] || '—'
const sumQuantity = (items: Array<{ quantity: number | string }>) => items.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0)

/** Cả đơn hiện theo món chậm nhất; chỉ hiện "Đã hủy" khi mọi món đều bị hủy. */
function orderStatus(order: SupplyOrder): SupplyRequestStatus {
  return (['pending', 'acknowledged', 'fulfilled'] as const).find((status) => order.items.some((item) => item.status === status)) || 'cancelled'
}

// Đơn không qua bước duyệt: gửi là bếp thấy, bếp xác nhận rồi báo làm xong.
function statusLabel(status: SupplyRequestStatus) {
  return status === 'pending' ? 'Đã gửi bếp' : status === 'acknowledged' ? 'Bếp đã xác nhận' : status === 'fulfilled' ? 'Bếp đã làm xong' : 'Đã hủy'
}

/** Trang Đặt hàng: tạo đơn, xem trước và lịch sử đơn đã gửi. Admin chọn chi nhánh, ca trưởng chỉ đặt cho chi nhánh mình. */
export function AdminOrders(props: Props) {
  const { user, branches, requests, branchName, branchId, from, to, lockedBranch } = props
  const [date, setDate] = useState(() => localDateKey())
  const [period, setPeriod] = useState<SupplyDeliveryPeriod>('morning')
  const [lines, setLines] = useState(() => [emptyLine()])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [detailKey, setDetailKey] = useState('')
  const [cancelling, setCancelling] = useState<SupplyOrder | null>(null)
  const [visibleCount, setVisibleCount] = useState(HISTORY_STEP)
  const [productTick, setProductTick] = useState(0)
  const formRef = useRef<HTMLFormElement>(null)
  const branchRef = useRef<HTMLSelectElement>(null)

  // Tên trùng giữa các nhóm (ví dụ "Chuối chiên") chỉ hiện một lần.
  const products = useMemo(() => {
    const seen = new Set<string>()
    const active = getProducts().filter((product) => product.active !== false)
    return PRODUCT_GROUPS.flatMap(([category]) => active.filter((product) => product.category === category))
      .filter((product) => !seen.has(product.name) && Boolean(seen.add(product.name)))
  }, [productTick])
  const branch = lockedBranch || branches.find((item) => item.id === branchId)
  const lockedBranchId = lockedBranch?.id
  const filled = lines.filter(hasContent)
  const history = useMemo(() => groupSupplyOrders(lockedBranchId
    ? requests.filter((request) => request.branchId === lockedBranchId)
    : requests.filter((request) => request.requestedBy === user.id))
    .filter((order) => {
      const created = localDateKey(new Date(order.createdAt))
      return created >= from && created <= to
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [requests, user.id, lockedBranchId, from, to])
  const detail = history.find((order) => order.key === detailKey)

  useEffect(() => {
    void fetchConfiguredProducts(user).then(() => setProductTick((tick) => tick + 1)).catch(() => {})
  }, [user.id, user.authToken])
  useEffect(() => setVisibleCount(HISTORY_STEP), [from, to])

  function updateLine(id: string, patch: Partial<DraftLine>) {
    setLines((items) => items.map((line) => line.id === id ? { ...line, ...patch } : line))
  }

  function chooseProduct(id: string, value: string) {
    if (value === CUSTOM) return updateLine(id, { custom: true, productName: '', hint: '' })
    const product = products.find((item) => item.name === value)
    updateLine(id, { custom: false, productName: value, unit: product?.inboundUnit || product?.unit || 'kg', hint: product?.orderSpecificationHint || '' })
  }

  function resetForm() {
    setLines([emptyLine()])
    setDate(localDateKey())
    setPeriod('morning')
    setError('')
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    setNotice('')
    setError('')
    if (!branch) {
      branchRef.current?.focus()
      return setError('Hãy chọn chi nhánh ở thanh phía trên.')
    }
    if (!filled.length) return setError('Hãy chọn ít nhất một món.')
    if (filled.some((line) => !line.productName.trim() || !(Number(line.quantity) > 0))) return setError('Mỗi món cần có tên và số lượng lớn hơn 0.')
    if (!date || date < localDateKey()) return setError('Ngày nhận không thể trước hôm nay.')
    setBusy(true)
    try {
      await createBranchSupplyOrders(user, [{
        branchId: branch.id,
        requestedDeliveryDate: date,
        requestedDeliveryPeriod: period,
        lines: filled.map((line) => ({ productName: line.productName.trim(), quantity: Number(line.quantity), unit: line.unit, note: line.note.trim() })),
      }])
      resetForm()
      setNotice(`Đã gửi đơn của ${branch.name} cho bếp.`)
      props.onChanged()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Không thể tạo đơn đặt hàng.')
    } finally {
      setBusy(false)
    }
  }

  function copyOrder(order: SupplyOrder) {
    if (filled.length && !window.confirm('Thay các món đang nhập bằng đơn này?')) return
    setLines(order.items.map((item) => {
      const product = products.find((entry) => entry.name === item.productName)
      return { ...emptyLine(), productName: item.productName, custom: !product, quantity: String(item.quantity), unit: item.unit, note: item.note, hint: product?.orderSpecificationHint || '' }
    }))
    setDate(order.requestedDeliveryDate && order.requestedDeliveryDate >= localDateKey() ? order.requestedDeliveryDate : localDateKey())
    setPeriod(order.requestedDeliveryPeriod || 'morning')
    if (branches.some((item) => item.id === order.branchId)) props.onBranchChange(order.branchId)
    setDetailKey('')
    setError('')
    setNotice(`Đã chép đơn ${order.code} vào phiếu. Kiểm tra lại rồi bấm Tạo đơn hàng.`)
    formRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }

  async function cancelOrder(order: SupplyOrder) {
    const items = order.items.filter(canCancelSupplyRequest)
    if (busy || !items.length) return
    const name = branchName(order.branchId)
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const cancelled = await cancelSupplyRequests(user, items.map((item) => item.id))
      setNotice(cancelled === items.length
        ? `Đã hủy đơn ${order.code} của ${name}.`
        : `Hủy được ${cancelled}/${items.length} món. Món còn lại bếp đã làm xong hoặc đã đổi trạng thái.`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Không thể hủy đơn đặt hàng.')
    } finally {
      setDetailKey('')
      setBusy(false)
      props.onChanged()
    }
  }

  return (
    <div className="admin-orders">
      <div className="ao-card ao-filter">
        <label><span><Icon name="store" />Chi nhánh</span>
          {lockedBranch ? <b className="ao-locked">{lockedBranch.name}</b> : <select ref={branchRef} value={branch ? branchId : ''} onChange={(event) => { setError(''); props.onBranchChange(event.target.value) }}>
            <option value="">Chọn chi nhánh</option>
            {branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>}
        </label>
        <label><span><Icon name="calendar" />Từ ngày</span><input type="date" value={from} max={to} onChange={(event) => event.target.value && props.onFromChange(event.target.value)} /></label>
        <label><span><Icon name="calendar" />Đến ngày</span><input type="date" value={to} min={from} onChange={(event) => event.target.value && props.onToChange(event.target.value)} /></label>
        <div className="ao-quick">
          {QUICK_RANGES.map(([id, label]) => <button type="button" key={id} aria-pressed={props.quickRange === id} onClick={() => props.onQuickRange(id)}>{label}</button>)}
        </div>
      </div>

      {notice && <p className="ao-notice" role="status">{notice}<button type="button" aria-label="Đóng thông báo" onClick={() => setNotice('')}>×</button></p>}

      <div className="ao-columns">
        <form ref={formRef} className="ao-card ao-form" aria-label="Tạo đơn đặt hàng" onSubmit={submit} onChange={() => setError('')}>
          <h2 className="ao-head"><Icon name="cart" />Tạo đơn đặt hàng</h2>
          <div className="ao-delivery">
            <label><span><Icon name="calendar" />Ngày nhận mong muốn<i>*</i></span><input type="date" required min={localDateKey()} value={date} onChange={(event) => setDate(event.target.value)} /></label>
            <label><span><Icon name="clock" />Buổi nhận<i>*</i></span>
              <select value={period} onChange={(event) => setPeriod(event.target.value as SupplyDeliveryPeriod)}>
                {PERIODS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            </label>
          </div>
          <div className="ao-lines">
            <div className="ao-line ao-line-head" aria-hidden="true"><span>#</span><span>Hàng cần đặt</span><span>Gợi ý quy cách</span><span>Số lượng</span><span>Đơn vị</span><span>Ghi chú</span><span /></div>
            {lines.map((line, index) => (
              <div className="ao-line" key={line.id}>
                <b className="ao-index">{index + 1}</b>
                <div className="ao-product">
                  <select aria-label={`Hàng cần đặt ${index + 1}`} value={line.custom ? CUSTOM : line.productName} onChange={(event) => chooseProduct(line.id, event.target.value)}>
                    <option value="" disabled>Chọn món…</option>
                    {PRODUCT_GROUPS.map(([category, label]) => {
                      const items = products.filter((product) => product.category === category)
                      return items.length > 0 && <optgroup key={category} label={label}>{items.map((product) => <option key={product.id} value={product.name}>{product.name}</option>)}</optgroup>
                    })}
                    <option value={CUSTOM}>Món khác (tự nhập)</option>
                  </select>
                  {line.custom && <input aria-label={`Tên món khác ${index + 1}`} placeholder="Nhập tên món" value={line.productName} onChange={(event) => updateLine(line.id, { productName: event.target.value })} />}
                </div>
                <span className="ao-hint">{line.hint || '—'}</span>
                <input aria-label={`Số lượng ${index + 1}`} type="number" inputMode="decimal" min="0.1" step="0.1" placeholder="0" value={line.quantity} onChange={(event) => updateLine(line.id, { quantity: event.target.value })} />
                <select aria-label={`Đơn vị ${index + 1}`} value={line.unit} onChange={(event) => updateLine(line.id, { unit: event.target.value })}>
                  {(UNITS.includes(line.unit) ? UNITS : [line.unit, ...UNITS]).map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                </select>
                <input className="ao-note" aria-label={`Ghi chú ${index + 1}`} placeholder="Ghi chú..." value={line.note} onChange={(event) => updateLine(line.id, { note: event.target.value })} />
                <button type="button" className="ao-icon-button ao-remove" aria-label={`Xóa món ${index + 1}`} onClick={() => setLines((items) => items.length > 1 ? items.filter((item) => item.id !== line.id) : [emptyLine()])}><Icon name="trash" /></button>
              </div>
            ))}
          </div>
          <button type="button" className="ao-add" onClick={() => setLines((items) => [...items, emptyLine()])}><Icon name="plus" />Thêm món</button>
          {error && <p className="ao-error" role="alert">{error}</p>}
          <div className="ao-actions">
            <button type="button" className="ao-button" disabled={busy} onClick={() => { if (!filled.length || window.confirm('Xóa các món đang nhập để làm lại?')) resetForm() }}><Icon name="refresh" />Làm lại</button>
            <button type="submit" className="ao-button primary" disabled={busy}><Icon name="send" />{busy ? 'Đang gửi…' : 'Tạo đơn hàng'}</button>
          </div>
        </form>

        <section className="ao-card ao-preview" aria-label="Xem trước đơn hàng">
          <div className="ao-preview-head">
            <h2><Icon name="eye" />Xem trước đơn hàng</h2>
            <span className={branch ? 'ao-branch' : 'ao-branch missing'}><Icon name="store" />{branch ? `Chi nhánh: ${branch.name}` : 'Chưa chọn chi nhánh'}</span>
          </div>
          <div className="ao-preview-delivery">
            <span><Icon name="calendar" />Ngày nhận: {formatDay(date)}</span>
            <span><Icon name="clock" />Buổi nhận: {periodLabel(period)}</span>
          </div>
          <table>
            <thead><tr><th>#</th><th>Tên món</th><th>Quy cách</th><th>Số lượng</th><th>Đơn vị</th></tr></thead>
            <tbody>
              {filled.map((line, index) => (
                <tr key={line.id}><td>{index + 1}</td><td>{line.productName || '—'}{line.note.trim() && <small>{line.note}</small>}</td><td className="muted">{line.hint || '—'}</td><td>{line.quantity ? formatQuantity(Number(line.quantity)) : '—'}</td><td>{line.unit}</td></tr>
              ))}
              {!filled.length && <tr><td colSpan={5} className="ao-empty">Chưa có món nào.</td></tr>}
            </tbody>
          </table>
          <div className="ao-total">
            <span><Icon name="box" />Tổng số món: {filled.length}</span>
            <span className="ao-total-quantity">Tổng số lượng: <strong>{formatQuantity(sumQuantity(filled))}</strong></span>
          </div>
        </section>
      </div>

      <section className="ao-card ao-history" aria-label="Lịch sử đơn hàng">
        <h2><Icon name="file" />Lịch sử đơn hàng</h2>
        <table>
          <thead><tr><th>Mã đơn</th><th>{lockedBranch ? 'Người đặt' : 'Chi nhánh'}</th><th>Ngày nhận</th><th>Buổi nhận</th><th className="num">Số món</th><th className="num">Tổng số lượng</th><th>Trạng thái</th><th>Ngày tạo</th><th className="num">Thao tác</th></tr></thead>
          <tbody>
            {history.slice(0, visibleCount).map((order) => {
              const status = orderStatus(order)
              return (
                <tr key={order.key}>
                  <td data-label="Mã đơn"><b>{order.code}</b></td>
                  <td data-label={lockedBranch ? 'Người đặt' : 'Chi nhánh'}>{lockedBranch ? order.requestedByName : branchName(order.branchId)}</td>
                  <td data-label="Ngày nhận">{formatDay(order.requestedDeliveryDate)}</td>
                  <td data-label="Buổi nhận">{periodLabel(order.requestedDeliveryPeriod)}</td>
                  <td data-label="Số món" className="num">{order.items.length}</td>
                  <td data-label="Tổng số lượng" className="num">{formatQuantity(sumQuantity(order.items))}</td>
                  <td data-label="Trạng thái"><span className={`ao-status ${status}`}>{statusLabel(status)}</span></td>
                  <td data-label="Ngày tạo">{formatCreated(order.createdAt)}</td>
                  <td data-label="Thao tác" className="num"><span className="ao-row-actions">
                    <button type="button" className="ao-icon-button" title="Xem chi tiết" aria-label={`Xem đơn ${order.code}`} onClick={() => setDetailKey(order.key)}><Icon name="eye" /></button>
                    <button type="button" className="ao-icon-button" title="Chép thành đơn mới" aria-label={`Chép đơn ${order.code}`} onClick={() => copyOrder(order)}><Icon name="copy" /></button>
                  </span></td>
                </tr>
              )
            })}
            {!history.length && <tr><td colSpan={9} className="ao-empty">{lockedBranch ? 'Chưa có đơn nào trong khoảng ngày này.' : 'Bạn chưa gửi đơn nào trong khoảng ngày này.'}</td></tr>}
          </tbody>
        </table>
        {history.length > visibleCount && <button type="button" className="ao-button ao-more" onClick={() => setVisibleCount((count) => count + HISTORY_STEP)}>Xem thêm {Math.min(HISTORY_STEP, history.length - visibleCount)} đơn</button>}
      </section>

      {detail && <OrderDetail order={detail} busy={busy} branch={branchName(detail.branchId)} onClose={() => setDetailKey('')} onCopy={() => copyOrder(detail)} onCancel={() => { setCancelling(detail); setDetailKey('') }} />}
      {cancelling && <CancelOrderDialog
        branch={branchName(cancelling.branchId)}
        code={cancelling.code}
        items={cancelling.items.filter(canCancelSupplyRequest)}
        note={cancelling.items.some((item) => item.status === 'acknowledged') ? 'Bếp đã xác nhận đơn này, hãy báo bếp biết.' : undefined}
        onClose={() => setCancelling(null)}
        onConfirm={() => { setCancelling(null); void cancelOrder(cancelling) }}
      />}
    </div>
  )
}

function OrderDetail({ order, branch, busy, onClose, onCopy, onCancel }: { order: SupplyOrder; branch: string; busy: boolean; onClose: () => void; onCopy: () => void; onCancel: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal() }, [])
  return (
    <dialog ref={ref} className="admin-orders ao-dialog" aria-labelledby="ao-dialog-title" onClose={onClose}>
      <h2 id="ao-dialog-title">Đơn {order.code}</h2>
      <p>{branch} · Nhận {formatDay(order.requestedDeliveryDate)}, buổi {periodLabel(order.requestedDeliveryPeriod).toLowerCase()} · {order.requestedByName} đặt {formatCreated(order.createdAt)}</p>
      <ul>
        {order.items.map((item) => (
          <li key={item.id}><span>{item.productName} · <b>{formatQuantity(item.quantity)} {item.unit}</b>{item.note && <small>{item.note}</small>}</span><span className={`ao-status ${item.status}`}>{statusLabel(item.status)}</span></li>
        ))}
      </ul>
      <div className="ao-actions">
        {order.items.some(canCancelSupplyRequest) && <button type="button" className="ao-button danger" disabled={busy} onClick={onCancel}>{busy ? 'Đang hủy…' : 'Hủy đơn'}</button>}
        <button type="button" className="ao-button" disabled={busy} onClick={onCopy}><Icon name="copy" />Chép đơn</button>
        <button type="button" className="ao-button primary" disabled={busy} autoFocus onClick={onClose}>Đóng</button>
      </div>
    </dialog>
  )
}

function formatCreated(value: string) {
  const date = new Date(value)
  return `${formatDay(localDateKey(date))} ${date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', hour12: false })}`
}

const ICONS = {
  store: <><path d="M4 10v10h16V10" /><path d="M3 10l2-6h14l2 6a3 3 0 01-6 0 3 3 0 01-6 0 3 3 0 01-6 0z" /><path d="M10 20v-5h4v5" /></>,
  calendar: <><rect x="3" y="4" width="18" height="17" rx="2" /><path d="M8 2v4M16 2v4M3 10h18" /></>,
  clock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
  cart: <><circle cx="9" cy="20" r="1.5" /><circle cx="18" cy="20" r="1.5" /><path d="M2 3h3l3 12h11l3-9H6" /></>,
  eye: <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  copy: <><rect x="9" y="9" width="12" height="12" rx="2" /><path d="M5 15H4a1 1 0 01-1-1V4a1 1 0 011-1h10a1 1 0 011 1v1" /></>,
  trash: <path d="M3 6h18M8 6V4h8v2M6 6l1 15h10l1-15M10 11v6M14 11v6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  refresh: <path d="M20 11a8 8 0 00-14-4L3 10M3 4v6h6M4 13a8 8 0 0014 4l3-3M21 20v-6h-6" />,
  send: <path d="M22 2L11 13M22 2l-7 20-4-9-9-4z" />,
  box: <><path d="M21 8l-9-5-9 5v8l9 5 9-5z" /><path d="M3 8l9 5 9-5M12 13v8" /></>,
  file: <><path d="M14 2H6a1 1 0 00-1 1v18a1 1 0 001 1h12a1 1 0 001-1V7z" /><path d="M14 2v5h5M8 13h8M8 17h6" /></>,
} satisfies Record<string, ReactNode>

function Icon({ name }: { name: keyof typeof ICONS }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[name]}</svg>
}
