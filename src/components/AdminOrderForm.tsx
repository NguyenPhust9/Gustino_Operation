import { useEffect, useMemo, useState } from 'react'
import { getProducts } from '../lib/constants'
import { localDateKey } from '../lib/dates'
import { fetchConfiguredProducts } from '../lib/products'
import { createBranchSupplyOrders, type SupplyDeliveryPeriod } from '../lib/supplyRequests'
import type { AppUser, Branch } from '../types'

interface Props {
  user: AppUser
  branches: Pick<Branch, 'id' | 'name'>[]
  initialBranchId?: string
  onSent: (message: string) => void
  onReset: () => void
}

interface DraftLine { id: string; productName: string; quantity: string; unit: string; note: string; hint: string }
interface Draft { date: string; period: SupplyDeliveryPeriod; lines: DraftLine[] }

const UNITS = ['kg', 'túi', 'thùng', 'hộp', 'cái', 'chai', 'phần', 'lít']
const lineId = () => `${Date.now()}-${Math.random().toString(36).slice(2)}`
const emptyLine = (): DraftLine => ({ id: lineId(), productName: '', quantity: '', unit: 'kg', note: '', hint: '' })
const emptyDraft = (): Draft => ({ date: localDateKey(), period: 'morning', lines: [emptyLine()] })
const filledLines = (draft?: Draft) => (draft?.lines || []).filter((line) => line.productName.trim() || line.quantity)

/** Admin lập đơn riêng cho từng chi nhánh rồi gửi tất cả trong một lần. */
export function AdminOrderForm({ user, branches, initialBranchId = '', onSent, onReset }: Props) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [activeId, setActiveId] = useState(initialBranchId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [productTick, setProductTick] = useState(0)
  const [blankDraft] = useState(emptyDraft)
  const products = useMemo(() => getProducts().filter((product) => product.active !== false), [productTick])
  const active = branches.find((branch) => branch.id === activeId) || branches[0]
  const draft = (active && drafts[active.id]) || blankDraft
  const filled = branches.filter((branch) => filledLines(drafts[branch.id]).length > 0)

  useEffect(() => {
    void fetchConfiguredProducts(user).then(() => setProductTick((tick) => tick + 1)).catch(() => {})
  }, [user.id, user.authToken])

  if (!active) return <p className="empty-copy">Chưa có chi nhánh đang hoạt động để đặt hàng.</p>

  function updateDraft(patch: Partial<Draft>) {
    setError('')
    setDrafts((items) => ({ ...items, [active.id]: { ...(items[active.id] || blankDraft), ...patch } }))
  }

  function updateLine(id: string, patch: Partial<DraftLine>) {
    updateDraft({ lines: draft.lines.map((line) => line.id === id ? { ...line, ...patch } : line) })
  }

  function updateProduct(id: string, value: string) {
    const product = products.find((item) => item.name === value || item.sku === value)
    updateLine(id, product
      ? { productName: product.name, unit: product.inboundUnit || product.unit || 'kg', hint: product.orderSpecificationHint || '' }
      : { productName: value, hint: '' })
  }

  function copyTo(target: string) {
    const lines = filledLines(draft)
    if (!lines.length) return setError('Hãy nhập món cho chi nhánh này trước khi chép.')
    const targets = branches.filter((branch) => branch.id !== active.id && (target === 'all' || branch.id === target))
    const replaced = targets.filter((branch) => filledLines(drafts[branch.id]).length > 0)
    if (replaced.length && !window.confirm(`${replaced.map((branch) => branch.name).join(', ')} đã có món. Thay bằng đơn của ${active.name}?`)) return
    setError('')
    setDrafts((items) => ({
      ...items,
      ...Object.fromEntries(targets.map((branch) => [branch.id, { ...draft, lines: lines.map((line) => ({ ...line, id: lineId() })) }])),
    }))
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy) return
    setError('')
    if (!filled.length) return setError('Hãy nhập món cho ít nhất một chi nhánh.')
    for (const branch of filled) {
      const current = drafts[branch.id]
      const problem = filledLines(current).some((line) => !line.productName.trim() || !(Number(line.quantity) > 0))
        ? 'mỗi món cần có tên và số lượng lớn hơn 0.'
        : !current.date || current.date < localDateKey() ? 'ngày nhận hàng không thể trước hôm nay.' : ''
      if (problem) {
        setActiveId(branch.id)
        return setError(`${branch.name}: ${problem}`)
      }
    }
    if (filled.length > 1 && !window.confirm(`Gửi ${filled.length} đơn?\n${filled.map((branch) => `• ${branch.name}: ${filledLines(drafts[branch.id]).length} món`).join('\n')}`)) return
    setBusy(true)
    try {
      await createBranchSupplyOrders(user, filled.map((branch) => ({
        branchId: branch.id,
        requestedDeliveryDate: drafts[branch.id].date,
        requestedDeliveryPeriod: drafts[branch.id].period,
        lines: filledLines(drafts[branch.id]).map((line) => ({
          productName: line.productName.trim(), quantity: Number(line.quantity), unit: line.unit, note: line.note.trim(),
        })),
      })))
      onSent(filled.length === 1 ? `Đã gửi đơn cho ${filled[0].name}.` : `Đã gửi ${filled.length} đơn cho ${filled.length} chi nhánh.`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Không thể gửi đơn đặt hàng.')
      setBusy(false)
    }
  }

  function reset() {
    if (filled.length && !window.confirm('Xóa hết các đơn đang nhập để làm lại?')) return
    onReset()
  }

  return (
    <section className="orders-form-card admin-order-form" aria-label="Tạo đơn đặt hàng">
      <form onSubmit={submit}>
        <div className="admin-order-branches" role="group" aria-label="Chọn chi nhánh để nhập đơn">
          {branches.map((branch) => {
            const count = filledLines(drafts[branch.id]).length
            return (
              <button type="button" key={branch.id} className={count ? 'filled' : ''} aria-pressed={branch.id === active.id} disabled={busy} onClick={() => { setError(''); setActiveId(branch.id) }}>
                {branch.name}{count > 0 && <b>{count} món</b>}
              </button>
            )
          })}
        </div>
        <div className="admin-order-current">
          <h3>Đơn của {active.name}</h3>
          {branches.length > 1 && (
            <select aria-label="Chép đơn này sang chi nhánh khác" value="" disabled={busy} onChange={(event) => copyTo(event.target.value)}>
              <option value="" disabled>Chép đơn này sang…</option>
              <option value="all">Tất cả chi nhánh</option>
              {branches.filter((branch) => branch.id !== active.id).map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
            </select>
          )}
        </div>
        <div className="order-delivery-fields">
          <label><span>Ngày nhận mong muốn</span>
            <input type="date" min={localDateKey()} value={draft.date} onChange={(event) => updateDraft({ date: event.target.value })} />
          </label>
          <label><span>Buổi nhận</span>
            <select value={draft.period} onChange={(event) => updateDraft({ period: event.target.value as SupplyDeliveryPeriod })}>
              <option value="morning">Sáng</option>
              <option value="noon">Trưa</option>
              <option value="afternoon">Chiều</option>
            </select>
          </label>
          <p>Món và lịch nhận ở đây chỉ của {active.name}.</p>
        </div>
        <div className="order-entry-table page-order-lines">
          <div className="order-entry-head" aria-hidden="true">
            <span>#</span><span>Hàng cần đặt</span><span>Gợi ý quy cách</span><span>Số lượng</span><span>Đơn vị</span><span>Ghi chú</span><span></span>
          </div>
          {draft.lines.map((line, index) => (
            <div className="order-entry-row" key={line.id}>
              <strong className="order-entry-index">{index + 1}</strong>
              <label className="order-entry-product"><span>Hàng cần đặt</span>
                <input list="admin-order-products" value={line.productName} onChange={(event) => updateProduct(line.id, event.target.value)} placeholder="Chọn từ danh sách SKU..." />
              </label>
              <div className="order-entry-specification" title={line.hint || undefined}><span>Gợi ý quy cách</span>{line.hint || '—'}</div>
              <label className="order-entry-quantity"><span>Số lượng</span>
                <input type="number" min="0.1" step="0.1" value={line.quantity} onChange={(event) => updateLine(line.id, { quantity: event.target.value })} placeholder="10" />
              </label>
              <label className="order-entry-unit"><span>Đơn vị</span>
                <select value={line.unit} onChange={(event) => updateLine(line.id, { unit: event.target.value })}>
                  {(UNITS.includes(line.unit) ? UNITS : [line.unit, ...UNITS]).map((unit) => <option key={unit} value={unit}>{unit}</option>)}
                </select>
              </label>
              <label className="order-entry-note"><span>Ghi chú</span>
                <input value={line.note} onChange={(event) => updateLine(line.id, { note: event.target.value })} placeholder="Ghi chú cho bếp" />
              </label>
              <div className="order-entry-remove">
                {(draft.lines.length > 1 || filledLines(draft).length > 0) && <button type="button" onClick={() => updateDraft({ lines: draft.lines.length > 1 ? draft.lines.filter((item) => item.id !== line.id) : [emptyLine()] })} aria-label={`Xóa món ${index + 1}`}>×</button>}
              </div>
            </div>
          ))}
        </div>
        <datalist id="admin-order-products">
          {products.map((product) => <option key={product.id} value={product.name} label={`${product.sku} · ${product.name}`} />)}
        </datalist>
        {error && <p className="admin-order-error" role="alert">{error}</p>}
        <div className="supply-modal-actions orders-actions">
          <button type="button" className="secondary-button" disabled={busy} onClick={() => updateDraft({ lines: [...draft.lines, emptyLine()] })}>+ Thêm món</button>
          <button type="button" className="secondary-button" disabled={busy} onClick={reset}>Làm lại</button>
          <button type="submit" className="primary-button" disabled={busy}>{busy ? 'Đang gửi…' : filled.length > 1 ? `Gửi ${filled.length} đơn` : 'Gửi đơn'}</button>
        </div>
      </form>
    </section>
  )
}
