import { useEffect, useMemo, useState } from 'react'
import { imageFileToDataUrl } from '../lib/browser'
import { localDateKey } from '../lib/dates'
import { getProcessInputProducts, getProcessingOutputOptions, productById } from '../lib/constants'
import { confirmBlockedMessage, confirmRisky } from '../lib/deviceReadiness'
import { formatQuantity, formatStockAmount } from '../lib/inventoryEntry'
import { isDeputyShiftLeader } from '../lib/operationalShiftAssignment'
import { fetchConfiguredProducts } from '../lib/products'
import { addMovements, calculateStock } from '../lib/store'
import { supabase } from '../lib/supabase'
import type { AppUser, StockMovement } from '../types'
import './OperationsLogbookPage.css'

type Section = 'opening' | 'batches' | 'handover' | 'inventory' | 'closing'
type Check = '' | 'ok' | 'issue'
const checkClass = (value: Check) => value === 'ok' ? 'logbook-status-ok' : value === 'issue' ? 'logbook-status-issue' : ''
type Batch = { id: string; qty: string; description: string; time: string; product: string; temperature: string; raw: string; roasted: string; signer: string; inputProductId?: string; outputProductId?: string; phase?: 'opening' | 'additional'; warehouseLinked?: boolean }
type StockRow = { id: string; item: string; unit: string; opening: string; imported: string; sold: string; waste: string; closing: string }
type LogbookData = {
  opening: { staff: string; checks: Record<string, Check>; notes: Record<string, string>; photos: string[] }
  batches: { rows: Batch[]; photos: string[]; phase: 'opening' | 'additional' }
  handover: { equipment: Check; note: string; giver: string; receiver: string; photos: string[] }
  inventory: { rows: StockRow[]; wasteReason: string; sampling: string; trialCustomers: string; reviewers: string; nutsSold: string; potatoesSold: string; photos: string[] }
  closing: { checks: Record<string, Check>; reporter: string; manager: string; photos: string[] }
}

const sections: { key: Section; title: string; hint: string }[] = [
  { key: 'opening', title: 'Đầu ca', hint: 'Kiểm tra quầy và thiết bị' },
  { key: 'batches', title: 'Mẻ rang', hint: 'Ghi phát sinh trong ca' },
  { key: 'handover', title: 'Giao ca', hint: 'Người giao và người nhận' },
  { key: 'inventory', title: 'Kết ca', hint: 'Cân đối hàng hóa' },
  { key: 'closing', title: 'Ra về', hint: 'An toàn cuối ngày' },
]
const openingChecks = [
  ['appearance', 'Đồng phục, tạp dề, thẻ tên, đầu tóc'],
  ['roaster', 'Máy rang và lò nướng sạch, cắm điện an toàn'],
  ['steamer', 'Tủ hấp sạch, khay không bám dầu, đủ nước'],
  ['hygiene', 'Sàn, kính và quầy sạch bụi'],
] as const
const closingChecks = [
  ['clean', 'Vệ sinh máy rang và khu vực làm việc'],
  ['unplug', 'Rút phích cắm máy rang, cân điện tử, máy ép miệng túi'],
  ['lock', 'Khóa cửa và kiểm tra lại ổ khóa'],
  ['reweigh', 'Cân lại hàng tồn cuối ngày'],
] as const
const stockItems = [
  ['Hạt tươi', 'kg'], ['Hạt chín', 'kg'], ['Hạt dẻ tuyết', 'kg'], ['Khoai tươi', 'kg'],
  ['Khoai chín', 'kg'], ['Tiểu long bao', 'phần'], ['Sủi cảo', 'phần'], ['Bao bì / hộp', 'cái'],
] as const

function blank(): LogbookData {
  return {
    opening: { staff: '', checks: {}, notes: {}, photos: [] },
    batches: { rows: [], photos: [], phase: 'opening' },
    handover: { equipment: '', note: '', giver: '', receiver: '', photos: [] },
    inventory: { rows: [], wasteReason: '', sampling: '', trialCustomers: '', reviewers: '', nutsSold: '', potatoesSold: '', photos: [] },
    closing: { checks: {}, reporter: '', manager: '', photos: [] },
  }
}
function newBatch(phase: 'opening' | 'additional'): Batch {
  const inputProductId = getProcessInputProducts()[0]?.id || ''
  const outputProductId = getProcessingOutputOptions(inputProductId)[0]?.id || ''
  return { id: crypto.randomUUID(), qty: '', description: '', time: '', product: '', temperature: '', raw: '', roasted: '', signer: '', inputProductId, outputProductId, phase, warehouseLinked: true }
}
function newStock(item: string, unit: string): StockRow {
  return { id: crypto.randomUUID(), item, unit, opening: '', imported: '', sold: '', waste: '', closing: '' }
}
function numeric(value: string) {
  if (!value.trim()) return null
  const parsed = Number(value.replace(',', '.'))
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : NaN
}
function loss(raw: string, roasted: string) {
  const a = numeric(raw)
  const b = numeric(roasted)
  if (a === null || b === null || !Number.isFinite(a) || !Number.isFinite(b) || a <= 0) return '—'
  return `${(((a - b) / a) * 100).toFixed(1)}%`
}
function batchInputId(row: Batch) {
  return row.inputProductId || (row.product === 'Khoai' ? 'potato-honey' : row.product === 'Hạt' ? 'chestnut-roasted-bulk' : '')
}
function batchOutputId(row: Batch) {
  return row.outputProductId || (batchInputId(row) ? getProcessingOutputOptions(batchInputId(row))[0]?.id : '') || ''
}
function batchAmount(raw: string, roasted: string) {
  const input = numeric(raw)
  const output = numeric(roasted)
  if (input === null || output === null || !Number.isFinite(input) || !Number.isFinite(output)) return '—'
  return Math.max(0, input - output).toLocaleString('vi-VN')
}
function batchMovementId(batchId: string, suffix: '0' | '1' | '2') {
  return `${batchId.slice(0, -1)}${suffix}`
}
function batchMovements(row: Batch, branchId: string, businessDate: string, userId: string): StockMovement[] {
  const raw = numeric(row.raw)
  const cooked = numeric(row.roasted)
  const inputId = batchInputId(row)
  const outputId = batchOutputId(row)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(row.id)
    || !inputId || !outputId || raw === null || cooked === null
    || !Number.isFinite(raw) || !Number.isFinite(cooked)
    || raw <= 0 || cooked <= 0 || cooked > raw
    || Math.round(raw * 1000) !== raw * 1000 || Math.round(cooked * 1000) !== cooked * 1000) {
    throw new Error('Mỗi mẻ ghi kho cần nguyên liệu, thành phẩm và số lượng hợp lệ (lớn hơn 0, tối đa 3 chữ số thập phân; thành phẩm không vượt nguyên liệu).')
  }
  const phase = row.phase === 'additional' ? 'Phát sinh' : 'Đầu ca'
  const note = `[${phase}] ${row.description?.trim() || 'Mẻ rang'}${row.temperature ? ` · ${row.temperature}°C` : ''}`
  const createdAt = new Date().toISOString()
  const common = { branchId, shiftDate: businessDate, documentId: row.id, createdBy: userId, createdAt }
  const rows: StockMovement[] = [
    { ...common, id: batchMovementId(row.id, '0'), productId: inputId, type: 'processing_out', quantity: raw, note },
    { ...common, id: batchMovementId(row.id, '1'), productId: outputId, type: 'processing_in', quantity: cooked,
      note: `[${phase}] Thành phẩm sau rang/chế biến`, sourceProductId: inputId, sourceQuantity: raw,
      measuredWeightKg: productById(outputId)?.unit === 'kg' ? cooked : undefined },
  ]
  if (raw > cooked) rows.push({ ...common, id: batchMovementId(row.id, '2'), productId: inputId,
    type: 'waste', quantity: Number((raw - cooked).toFixed(3)), note: `[${phase}] Hao hụt chế biến ${((raw - cooked) / raw * 100).toFixed(1)}%`,
    sourceProductId: inputId, sourceQuantity: raw })
  return rows
}
function balance(row: StockRow) {
  const values = [row.opening, row.imported, row.sold, row.waste].map(numeric)
  if (values.some((value) => value === null || !Number.isFinite(value))) return null
  return (values[0] || 0) + (values[1] || 0) - (values[2] || 0) - (values[3] || 0)
}

export function OperationsLogbookPage({ user, movements, movementsStatus, onChanged }: {
  user: AppUser
  movements: StockMovement[]
  movementsStatus: 'loading' | 'ready' | 'error'
  onChanged: () => Promise<void>
}) {
  const [date, setDate] = useState(() => localDateKey())
  const [shift, setShift] = useState<1 | 2>(1)
  const [section, setSection] = useState<Section>('opening')
  const [data, setData] = useState<LogbookData>(blank)
  const [saved, setSaved] = useState<Section[]>([])
  const [photoUrls, setPhotoUrls] = useState<Partial<Record<Section, string[]>>>({})
  const [postedBatchIds, setPostedBatchIds] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [productTick, setProductTick] = useState(0)
  const stock = useMemo(() => calculateStock(movements), [movements, productTick])

  useEffect(() => {
    let live = true
    void fetchConfiguredProducts(user).then(() => { if (live) setProductTick((tick) => tick + 1) }).catch(() => {})
    return () => { live = false }
  }, [user.id, user.branchId])

  useEffect(() => {
    if (user.role !== 'shift_leader' || isDeputyShiftLeader(user) || !supabase) return
    let live = true
    setLoading(true)
    setMessage('')
    setData(blank())
    setSaved([])
    setPhotoUrls({})
    setPostedBatchIds([])
    void (async () => {
      const { data: rows, error } = await supabase.from('store_operations_logbook')
        .select('section,content').eq('branch_id', user.branchId).eq('business_date', date).eq('shift_no', shift)
      if (!live) return
      if (error) { setMessage(`Không tải được sổ: ${error.message}`); setLoading(false); return }
      const next = blank()
      const savedSections: Section[] = []
      for (const row of rows || []) {
        const key = row.section as Section
        if (!(key in next) || !row.content || typeof row.content !== 'object') continue
        Object.assign(next[key], row.content)
        savedSections.push(key)
      }
      setData(next)
      setSaved(savedSections)
      const linkedIds = next.batches.rows.filter((batch) => batch.warehouseLinked).map((batch) => batch.id)
      if (linkedIds.length) {
        const { data: movements, error: movementError } = await supabase!.from('stock_movements')
          .select('document_id').eq('branch_id', user.branchId).in('document_id', linkedIds)
        if (!live) return
        if (movementError) setMessage(`Chưa kiểm tra được phiếu kho: ${movementError.message}`)
        else setPostedBatchIds([...new Set((movements || []).map((movement) => movement.document_id as string))])
      }
      setLoading(false)
      for (const key of savedSections) {
        const paths = next[key].photos || []
        if (!paths.length) continue
        const urls = await Promise.all(paths.map(async (path) => {
          const { data: signed } = await supabase!.storage.from('operations-logbook').createSignedUrl(path, 3600)
          return signed?.signedUrl || ''
        }))
        if (live) setPhotoUrls((current) => ({ ...current, [key]: urls.filter(Boolean) }))
      }
    })()
    return () => { live = false }
  }, [user.id, user.role, user.positionTitle, user.branchId, date, shift])

  if (user.role !== 'shift_leader' || isDeputyShiftLeader(user)) return null
  if (!supabase) return <main className="logbook"><p>Sổ vận hành cần kết nối Supabase để lưu và bảo vệ dữ liệu.</p></main>

  function patch<K extends Section>(key: K, value: Partial<LogbookData[K]>) {
    setData((current) => ({ ...current, [key]: { ...current[key], ...value } }))
  }
  function updateBatch(id: string, field: keyof Batch, value: string) {
    patch('batches', { rows: data.batches.rows.map((row) => row.id === id ? { ...row, [field]: value } : row) })
  }
  function updateBatchInput(id: string, inputProductId: string) {
    patch('batches', { rows: data.batches.rows.map((row) => row.id === id
      ? { ...row, inputProductId, outputProductId: getProcessingOutputOptions(inputProductId)[0]?.id || '' }
      : row) })
  }
  function updateStock(id: string, field: keyof StockRow, value: string) {
    patch('inventory', { rows: data.inventory.rows.map((row) => row.id === id ? { ...row, [field]: value } : row) })
  }
  async function save(key = section, next = data[key]) {
    if (!supabase) return false
    const numbers = key === 'batches'
      ? data.batches.rows.flatMap((row) => [row.qty, row.temperature, row.raw, row.roasted])
      : key === 'inventory'
        ? [...data.inventory.rows.flatMap((row) => [row.opening, row.imported, row.sold, row.waste, row.closing]), data.inventory.sampling, data.inventory.trialCustomers, data.inventory.reviewers, data.inventory.nutsSold, data.inventory.potatoesSold]
        : []
    if (numbers.some((value) => Number.isNaN(numeric(value)))) {
      setMessage('Số liệu phải là số không âm; ô không dùng có thể để trống.')
      return false
    }
    setBusy(true)
    setMessage('')
    const { error } = await supabase.from('store_operations_logbook').upsert({
      branch_id: user.branchId, business_date: date, shift_no: shift, section: key,
      content: next, updated_by: user.id, updated_at: new Date().toISOString(),
    }, { onConflict: 'branch_id,business_date,shift_no,section' })
    setBusy(false)
    if (error) { setMessage(`Chưa lưu được: ${error.message}`); return false }
    setSaved((current) => current.includes(key) ? current : [...current, key])
    setMessage('Đã lưu phần này vào sổ vận hành.')
    return true
  }
  async function readBatchStock(batchId: string) {
    const { data: rows, error } = await supabase!.from('stock_movements')
      .select('id,product_id,movement_type,quantity,shift_date,source_product_id,source_quantity,measured_weight_kg')
      .eq('branch_id', user.branchId).eq('document_id', batchId)
    if (error) throw error
    return rows || []
  }
  function assertBatchStockMatches(row: Batch, expected: StockMovement[], actual: Awaited<ReturnType<typeof readBatchStock>>) {
    const matches = actual.length === expected.length && expected.every((item) => actual.some((savedRow) =>
      savedRow.id === item.id && savedRow.product_id === item.productId
      && savedRow.movement_type === item.type && savedRow.shift_date === item.shiftDate
      && Math.abs(Number(savedRow.quantity) - item.quantity) < 0.0005
      && (savedRow.source_product_id || '') === (item.sourceProductId || '')
      && (savedRow.source_quantity === null ? null : Number(savedRow.source_quantity)) === (item.sourceQuantity ?? null)
      && (savedRow.measured_weight_kg === null ? null : Number(savedRow.measured_weight_kg)) === (item.measuredWeightKg ?? null)))
    if (!matches) throw new Error(`Mẻ ${data.batches.rows.indexOf(row) + 1} đã có phiếu Kho khác dữ liệu đang nhập. Kiểm tra phiếu ở Kho → Chế biến trước khi lưu lại.`)
  }
  async function saveBatches() {
    if (busy || !supabase) return
    if (movementsStatus !== 'ready' && data.batches.rows.some((row) => row.warehouseLinked && !postedBatchIds.includes(row.id))) {
      setMessage('Chưa tải được tồn kho thực tế. Hãy tải lại tồn kho trước khi lưu mẻ vào Kho.')
      return
    }
    setBusy(true)
    setMessage('')
    try {
      const linked = data.batches.rows.filter((row) => row.warehouseLinked)
      const plans = linked.map((row) => ({ row, movements: batchMovements(row, user.branchId, date, user.id) }))
      const alreadyPosted = new Set<string>()
      for (const { row, movements } of plans) {
        const actual = await readBatchStock(row.id)
        if (!actual.length) continue
        assertBatchStockMatches(row, movements, actual)
        alreadyPosted.add(row.id)
      }
      const journalSaved = await save('batches', data.batches)
      if (!journalSaved) return
      setBusy(true)
      for (const { row, movements } of plans) {
        const current = await readBatchStock(row.id)
        if (current.length) {
          assertBatchStockMatches(row, movements, current)
        } else {
          try {
            await addMovements(movements, user)
          } catch (error) {
            const afterError = await readBatchStock(row.id)
            if (afterError.length) assertBatchStockMatches(row, movements, afterError)
            else if (String(error instanceof Error ? error.message : error).includes('Không đủ tồn')) {
              const answer = confirmRisky(`Tồn kho chưa đủ cho mẻ ${data.batches.rows.indexOf(row) + 1}. Vẫn tiếp tục ghi nhận mẻ chế biến?`)
              if (answer !== 'accepted') throw new Error(`${confirmBlockedMessage(answer, 'Ghi mẻ vào Kho')} Nhật ký đã lưu.`)
              await addMovements(movements, user, { allowInsufficientStock: true })
            } else throw error
          }
          assertBatchStockMatches(row, movements, await readBatchStock(row.id))
        }
        alreadyPosted.add(row.id)
        setPostedBatchIds([...alreadyPosted])
      }
      setPostedBatchIds([...alreadyPosted])
      let refreshed = true
      if (linked.length) {
        try { await onChanged() } catch { refreshed = false }
      }
      setMessage(linked.length
        ? refreshed ? `Đã lưu nhật ký và ghi ${linked.length} mẻ vào Kho. Tồn kho đã tải lại.` : `Đã ghi ${linked.length} mẻ vào Kho nhưng chưa tải lại được số tồn. Hãy bấm tải lại tồn kho.`
        : 'Đã lưu nhật ký; các mẻ cũ chưa được chọn ghi vào Kho.')
    } catch (error) {
      setMessage(`Chưa hoàn tất ghi Kho: ${error instanceof Error ? error.message : 'Lỗi không xác định'}. Các mẻ đã ghi sẽ không bị ghi trùng khi thử lại.`)
    } finally { setBusy(false) }
  }
  async function uploadPhoto(file?: File) {
    if (!file || !supabase) return
    setBusy(true)
    setMessage('')
    try {
      const dataUrl = await imageFileToDataUrl(file)
      const blob = await fetch(dataUrl).then((response) => response.blob())
      if (!blob.size || blob.size > 10 * 1024 * 1024) throw new Error('Ảnh không hợp lệ hoặc vượt quá 10 MB.')
      const path = `${user.branchId}/${date}/${shift}/${section}-${crypto.randomUUID()}.jpg`
      const { error } = await supabase.storage.from('operations-logbook').upload(path, blob, { contentType: 'image/jpeg', upsert: false })
      if (error) throw error
      const next = { ...data[section], photos: [...(data[section].photos || []), path] }
      const ok = await save(section, next)
      if (!ok) { await supabase.storage.from('operations-logbook').remove([path]); return }
      patch(section, { photos: next.photos })
      const { data: signed } = await supabase.storage.from('operations-logbook').createSignedUrl(path, 3600)
      if (signed?.signedUrl) setPhotoUrls((current) => ({ ...current, [section]: [...(current[section] || []), signed.signedUrl] }))
    } catch (error) {
      setMessage(`Chưa lưu được ảnh: ${error instanceof Error ? error.message : 'Lỗi không xác định'}`)
    } finally { setBusy(false) }
  }

  return <main className="logbook">
    <header className="logbook-header">
      <div><span className="logbook-eyebrow">SỔ NHẬT KÝ VẬN HÀNH</span><h1>Ghi việc theo ca</h1><p>Nhập những mục đã thực hiện. Ô bỏ trống vẫn là chưa ghi.</p></div>
      <div className="logbook-context"><label>Ngày<input type="date" disabled={busy} value={date} onChange={(event) => setDate(event.target.value)} /></label><label>Ca<select disabled={busy} value={shift} onChange={(event) => setShift(Number(event.target.value) as 1 | 2)}><option value={1}>Ca sáng</option><option value={2}>Ca chiều</option></select></label></div>
    </header>
    <nav className="logbook-tabs" aria-label="Các phần của sổ">{sections.map((item) => <button key={item.key} type="button" disabled={busy} className={section === item.key ? 'active' : ''} onClick={() => { setSection(item.key); setMessage('') }}><strong>{item.title}</strong><small>{saved.includes(item.key) ? 'Đã lưu' : item.hint}</small></button>)}</nav>
    {message && <p className="logbook-message" role="status">{message}</p>}
    {loading ? <p className="logbook-loading">Đang tải sổ…</p> : <section className="logbook-card">
      <div className="logbook-section-heading"><div><span>PHẦN {section === 'opening' ? 'A' : section === 'batches' ? 'B' : section === 'handover' ? 'C' : section === 'inventory' ? 'D' : 'E'}</span><h2>{sections.find((item) => item.key === section)?.title}</h2></div><span>{saved.includes(section) ? 'Đã có dữ liệu' : 'Chưa lưu'}</span></div>
      {section === 'opening' && <div className="logbook-fields">
        <label>Người trực ca<input value={data.opening.staff} onChange={(event) => patch('opening', { staff: event.target.value })} placeholder="Họ và tên" /></label>
        {openingChecks.map(([key, title]) => <div className="logbook-check" key={key}><span>{title}</span><select className={checkClass(data.opening.checks[key] || '')} value={data.opening.checks[key] || ''} onChange={(event) => patch('opening', { checks: { ...data.opening.checks, [key]: event.target.value as Check } })}><option value="">Chưa ghi</option><option value="ok">Đạt</option><option value="issue">Có lỗi</option></select>{data.opening.checks[key] === 'issue' && <input value={data.opening.notes[key] || ''} onChange={(event) => patch('opening', { notes: { ...data.opening.notes, [key]: event.target.value } })} placeholder="Mô tả lỗi" />}</div>)}
      </div>}
      {section === 'batches' && <div className="logbook-batches">
        <div className="logbook-batch-title"><strong>Rang / chế biến</strong><span>{data.batches.rows.length} mẻ</span></div>
        {movementsStatus !== 'ready' && <div className="logbook-stock-loading" role="status">
          {movementsStatus === 'loading' ? 'Đang tải tồn kho thực tế…' : 'Chưa tải được tồn kho thực tế. Không dùng số 0 để ghi mẻ.'}
          {movementsStatus === 'error' && <button type="button" onClick={() => void onChanged().catch(() => setMessage('Vẫn chưa tải được tồn kho. Hãy kiểm tra kết nối rồi thử lại.'))}>Tải lại tồn kho</button>}
        </div>}
        <div className="logbook-batch-toolbar">
          <select aria-label="Loại mẻ" disabled={busy} value={data.batches.phase || 'opening'} onChange={(event) => patch('batches', { phase: event.target.value as 'opening' | 'additional' })}>
            <option value="opening">Mẻ đầu ca</option><option value="additional">Mẻ phát sinh</option>
          </select>
          <button type="button" disabled={busy} onClick={() => patch('batches', { rows: [...data.batches.rows, newBatch(data.batches.phase || 'opening')] })}>+ Thêm mẻ</button>
        </div>
        {data.batches.rows.map((row, index) => {
          const inputId = batchInputId(row)
          const outputId = batchOutputId(row)
          const inputProducts = getProcessInputProducts()
          const outputProducts = getProcessingOutputOptions(inputId)
          const inputProduct = inputProducts.find((product) => product.id === inputId) || productById(inputId)
          const outputProduct = outputProducts.find((product) => product.id === outputId) || productById(outputId)
          const posted = postedBatchIds.includes(row.id)
          const available = stock.find((line) => line.product.id === inputId)?.expected || 0
          const requested = data.batches.rows.filter((item) => item.warehouseLinked && !postedBatchIds.includes(item.id) && batchInputId(item) === inputId)
            .reduce((sum, item) => sum + (numeric(item.raw) || 0), 0)
          return <article className="logbook-batch" key={row.id}>
            <div className="logbook-batch-head"><strong>Mẻ {index + 1}</strong><button type="button" disabled={busy || posted} onClick={() => patch('batches', { rows: data.batches.rows.filter((item) => item.id !== row.id) })} aria-label={`Xóa mẻ ${index + 1}`}>×</button></div>
            <small className="logbook-batch-phase">{row.phase === 'additional' ? 'Mẻ phát sinh' : 'Mẻ đầu ca'}</small>
            <small className={posted ? 'logbook-batch-stock posted' : 'logbook-batch-stock'}>{posted ? 'Có phiếu trong Kho · Muốn sửa phiếu, vào Kho → Chế biến' : row.warehouseLinked ? 'Sẽ cập nhật Kho khi lưu mẻ' : 'Mẻ cũ: chưa cập nhật Kho'}</small>
            {!posted && !row.warehouseLinked && <button className="logbook-batch-link" type="button" disabled={busy} onClick={() => patch('batches', { rows: data.batches.rows.map((item) => item.id === row.id ? { ...item, warehouseLinked: true } : item) })}>Ghi mẻ này vào Kho</button>}
            <div className="logbook-batch-row">
              <label>Lấy ra<select disabled={busy || posted} value={inputId} onChange={(event) => updateBatchInput(row.id, event.target.value)}>
                {!inputProducts.some((product) => product.id === inputId) && <option value={inputId}>{inputProduct?.name || inputId || 'Chưa chọn nguyên liệu'}</option>}
                {inputProducts.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
              </select></label>
              <span className="logbook-batch-quantity"><input inputMode="decimal" disabled={busy || posted} value={row.raw || ''} onChange={(event) => updateBatch(row.id, 'raw', event.target.value)} placeholder="0" aria-label={`Số lượng nguyên liệu mẻ ${index + 1}`} /><b>{inputProduct?.unit || 'kg'}</b></span>
            </div>
            {movementsStatus === 'ready' && <small className={requested > available ? 'logbook-batch-stock-hint insufficient' : 'logbook-batch-stock-hint'}>Tồn {formatStockAmount(available, inputProduct?.unit || 'kg')} · mẻ chưa lưu dùng {formatQuantity(requested)} {inputProduct?.unit || 'kg'}</small>}
            <div className="logbook-batch-row">
              <label>Thành phẩm<select disabled={busy || posted} value={outputId} onChange={(event) => updateBatch(row.id, 'outputProductId', event.target.value)}>
                {!outputProducts.some((product) => product.id === outputId) && <option value={outputId}>{outputProduct?.name || outputId || 'Chưa có thành phẩm'}</option>}
                {outputProducts.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}
              </select></label>
              <span className="logbook-batch-quantity"><input inputMode="decimal" disabled={busy || posted} value={row.roasted || ''} onChange={(event) => updateBatch(row.id, 'roasted', event.target.value)} placeholder="0" aria-label={`Số lượng thành phẩm mẻ ${index + 1}`} /><b>{outputProduct?.unit || 'kg'}</b></span>
            </div>
            <small className="logbook-batch-loss">Hao hụt {batchAmount(row.raw, row.roasted)} {inputProduct?.unit || 'kg'} · {loss(row.raw, row.roasted)}</small>
            <label className="logbook-batch-temperature">Nhiệt độ<input inputMode="decimal" disabled={busy || posted} value={row.temperature || ''} onChange={(event) => updateBatch(row.id, 'temperature', event.target.value)} placeholder="Nhập nhiệt độ (°C)" /><span>°C</span></label>
            <input className="logbook-batch-note" disabled={busy || posted} value={row.description || ''} onChange={(event) => updateBatch(row.id, 'description', event.target.value)} placeholder="Ghi chú mẻ (không bắt buộc)" aria-label={`Ghi chú mẻ ${index + 1}`} />
            {(row.time || row.signer || row.qty) && <small className="logbook-batch-legacy">Thông tin đã ghi: {row.time && `giờ ${row.time}`} {row.qty && `· QTY ${row.qty}`} {row.signer && `· ${row.signer}`}</small>}
          </article>
        })}
        <p className="logbook-batch-summary">Vào {data.batches.rows.reduce((sum, row) => sum + (numeric(row.raw) || 0), 0).toLocaleString('vi-VN')} · ra {data.batches.rows.reduce((sum, row) => sum + (numeric(row.roasted) || 0), 0).toLocaleString('vi-VN')} · hao {loss(String(data.batches.rows.reduce((sum, row) => sum + (numeric(row.raw) || 0), 0)), String(data.batches.rows.reduce((sum, row) => sum + (numeric(row.roasted) || 0), 0)))}</p>
      </div>}
      {section === 'handover' && <div className="logbook-fields"><label>Tình trạng thiết bị<select className={checkClass(data.handover.equipment)} value={data.handover.equipment} onChange={(event) => patch('handover', { equipment: event.target.value as Check })}><option value="">Chưa ghi</option><option value="ok">Tốt</option><option value="issue">Có lỗi</option></select></label><label>Ghi chú bàn giao<textarea value={data.handover.note} onChange={(event) => patch('handover', { note: event.target.value })} /></label><div className="logbook-grid"><label>Người giao<input value={data.handover.giver} onChange={(event) => patch('handover', { giver: event.target.value })} /></label><label>Người nhận<input value={data.handover.receiver} onChange={(event) => patch('handover', { receiver: event.target.value })} /></label></div><small>Họ tên được ghi theo lời khai trong sổ; đây chưa phải chữ ký điện tử của người nhận.</small></div>}
      {section === 'inventory' && <div className="logbook-fields"><p>Chọn mặt hàng có ghi nhận. Để trống ô không sử dụng; số 0 chỉ nhập khi đã kiểm tra và xác nhận bằng 0.</p>
        <div className="logbook-add-row"><select id="logbook-stock-item" defaultValue=""><option value="">Chọn mặt hàng</option>{stockItems.filter(([name]) => !data.inventory.rows.some((row) => row.item === name)).map(([name, unit]) => <option key={name} value={`${name}|${unit}`}>{name}</option>)}</select><button type="button" onClick={() => { const input = document.getElementById('logbook-stock-item') as HTMLSelectElement; const [name, unit] = input.value.split('|'); if (name && unit) { patch('inventory', { rows: [...data.inventory.rows, newStock(name, unit)] }); input.value = '' } }}>+ Thêm hàng</button></div>
        {data.inventory.rows.map((row) => <article className="logbook-entry" key={row.id}><div className="logbook-entry-head"><strong>{row.item} <small>({row.unit})</small></strong><button type="button" onClick={() => patch('inventory', { rows: data.inventory.rows.filter((item) => item.id !== row.id) })}>Xóa dòng</button></div><div className="logbook-grid">{(['opening', 'imported', 'sold', 'waste', 'closing'] as const).map((field) => <label key={field}>{({ opening: 'Tồn đầu', imported: 'Nhập', sold: 'Bán', waste: 'Hủy / dùng thử', closing: 'Tồn cuối' })[field]}<input inputMode="decimal" value={row[field]} onChange={(event) => updateStock(row.id, field, event.target.value)} placeholder="Để trống nếu không ghi" /></label>)}</div>{balance(row) !== null && <p className="logbook-calculation">Tồn cuối theo công thức: <strong>{balance(row)?.toLocaleString('vi-VN')} {row.unit}</strong>{numeric(row.closing) !== null && Number.isFinite(numeric(row.closing)) && <span> · Chênh lệch: {((numeric(row.closing) || 0) - (balance(row) || 0)).toLocaleString('vi-VN')} {row.unit}</span>}</p>}</article>)}
        <div className="logbook-grid">{([['wasteReason', 'Lý do hủy / bỏ'], ['sampling', 'Khối lượng dùng thử (kg)'], ['trialCustomers', 'Số khách dùng thử'], ['reviewers', 'Số người đánh giá'], ['nutsSold', 'Tổng hạt bán ra (kg)'], ['potatoesSold', 'Tổng khoai bán ra (kg)']] as const).map(([field, label]) => <label key={field}>{label}<input value={data.inventory[field]} onChange={(event) => patch('inventory', { [field]: event.target.value })} /></label>)}</div>
      </div>}
      {section === 'closing' && <div className="logbook-fields">{closingChecks.map(([key, title]) => <div className="logbook-check" key={key}><span>{title}</span><select className={checkClass(data.closing.checks[key] || '')} value={data.closing.checks[key] || ''} onChange={(event) => patch('closing', { checks: { ...data.closing.checks, [key]: event.target.value as Check } })}><option value="">Chưa ghi</option><option value="ok">Đã làm</option><option value="issue">Có vấn đề</option></select></div>)}<div className="logbook-grid"><label>Người báo cáo<input value={data.closing.reporter} onChange={(event) => patch('closing', { reporter: event.target.value })} /></label><label>Người xác nhận<input value={data.closing.manager} onChange={(event) => patch('closing', { manager: event.target.value })} /></label></div></div>}
      <div className="logbook-photo"><div><strong>Ảnh minh chứng</strong><small>Có thể tải nhiều ảnh Time Mark, ví dụ cân trước và sau rang.</small></div>{(photoUrls[section] || []).map((url, index) => <a key={url} href={url} target="_blank" rel="noreferrer"><img src={url} alt={`Ảnh ${index + 1} phần ${section}`} /></a>)}<label className="logbook-upload">+ Tải ảnh<input type="file" accept="image/*" disabled={busy} onChange={(event) => { void uploadPhoto(event.target.files?.[0]); event.target.value = '' }} /></label></div>
      <footer className="logbook-actions"><span>Chỉ lưu phần đang mở · {saved.length}/5 phần đã có dữ liệu</span><button type="button" disabled={busy} onClick={() => void (section === 'batches' ? saveBatches() : save())}>{busy ? 'Đang lưu…' : section === 'batches' ? '✓ Lưu mẻ' : 'Lưu phần này'}</button></footer>
    </section>}
  </main>
}
