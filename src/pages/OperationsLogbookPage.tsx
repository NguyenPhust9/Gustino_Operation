import { useEffect, useState } from 'react'
import { imageFileToDataUrl } from '../lib/browser'
import { localDateKey } from '../lib/dates'
import { isDeputyShiftLeader } from '../lib/operationalShiftAssignment'
import { supabase } from '../lib/supabase'
import type { AppUser } from '../types'
import './OperationsLogbookPage.css'

type Section = 'opening' | 'batches' | 'handover' | 'inventory' | 'closing'
type Check = '' | 'ok' | 'issue'
const checkClass = (value: Check) => value === 'ok' ? 'logbook-status-ok' : value === 'issue' ? 'logbook-status-issue' : ''
type Batch = { id: string; qty: string; description: string; time: string; product: string; temperature: string; raw: string; roasted: string; signer: string }
type StockRow = { id: string; item: string; unit: string; opening: string; imported: string; sold: string; waste: string; closing: string }
type LogbookData = {
  opening: { staff: string; checks: Record<string, Check>; notes: Record<string, string>; photos: string[] }
  batches: { rows: Batch[]; photos: string[] }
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
    batches: { rows: [], photos: [] },
    handover: { equipment: '', note: '', giver: '', receiver: '', photos: [] },
    inventory: { rows: [], wasteReason: '', sampling: '', trialCustomers: '', reviewers: '', nutsSold: '', potatoesSold: '', photos: [] },
    closing: { checks: {}, reporter: '', manager: '', photos: [] },
  }
}
function newBatch(): Batch {
  return { id: crypto.randomUUID(), qty: '', description: '', time: '', product: '', temperature: '', raw: '', roasted: '', signer: '' }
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
function balance(row: StockRow) {
  const values = [row.opening, row.imported, row.sold, row.waste].map(numeric)
  if (values.some((value) => value === null || !Number.isFinite(value))) return null
  return (values[0] || 0) + (values[1] || 0) - (values[2] || 0) - (values[3] || 0)
}

export function OperationsLogbookPage({ user }: { user: AppUser }) {
  const [date, setDate] = useState(() => localDateKey())
  const [shift, setShift] = useState<1 | 2>(1)
  const [section, setSection] = useState<Section>('opening')
  const [data, setData] = useState<LogbookData>(blank)
  const [saved, setSaved] = useState<Section[]>([])
  const [photoUrls, setPhotoUrls] = useState<Partial<Record<Section, string[]>>>({})
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    if (user.role !== 'shift_leader' || isDeputyShiftLeader(user) || !supabase) return
    let live = true
    setLoading(true)
    setMessage('')
    setData(blank())
    setSaved([])
    setPhotoUrls({})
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
      <div className="logbook-context"><label>Ngày<input type="date" value={date} onChange={(event) => setDate(event.target.value)} /></label><label>Ca<select value={shift} onChange={(event) => setShift(Number(event.target.value) as 1 | 2)}><option value={1}>Ca sáng</option><option value={2}>Ca chiều</option></select></label></div>
    </header>
    <nav className="logbook-tabs" aria-label="Các phần của sổ">{sections.map((item) => <button key={item.key} type="button" className={section === item.key ? 'active' : ''} onClick={() => { setSection(item.key); setMessage('') }}><strong>{item.title}</strong><small>{saved.includes(item.key) ? 'Đã lưu' : item.hint}</small></button>)}</nav>
    {message && <p className="logbook-message" role="status">{message}</p>}
    {loading ? <p className="logbook-loading">Đang tải sổ…</p> : <section className="logbook-card">
      <div className="logbook-section-heading"><div><span>PHẦN {section === 'opening' ? 'A' : section === 'batches' ? 'B' : section === 'handover' ? 'C' : section === 'inventory' ? 'D' : 'E'}</span><h2>{sections.find((item) => item.key === section)?.title}</h2></div><span>{saved.includes(section) ? 'Đã có dữ liệu' : 'Chưa lưu'}</span></div>
      {section === 'opening' && <div className="logbook-fields">
        <label>Người trực ca<input value={data.opening.staff} onChange={(event) => patch('opening', { staff: event.target.value })} placeholder="Họ và tên" /></label>
        {openingChecks.map(([key, title]) => <div className="logbook-check" key={key}><span>{title}</span><select className={checkClass(data.opening.checks[key] || '')} value={data.opening.checks[key] || ''} onChange={(event) => patch('opening', { checks: { ...data.opening.checks, [key]: event.target.value as Check } })}><option value="">Chưa ghi</option><option value="ok">Đạt</option><option value="issue">Có lỗi</option></select>{data.opening.checks[key] === 'issue' && <input value={data.opening.notes[key] || ''} onChange={(event) => patch('opening', { notes: { ...data.opening.notes, [key]: event.target.value } })} placeholder="Mô tả lỗi" />}</div>)}
      </div>}
      {section === 'batches' && <div className="logbook-fields">
        {data.batches.rows.map((row, index) => <article className="logbook-entry" key={row.id}><div className="logbook-entry-head"><strong>Mẻ {index + 1}</strong><button type="button" onClick={() => patch('batches', { rows: data.batches.rows.filter((item) => item.id !== row.id) })}>Xóa mẻ</button></div><div className="logbook-grid">
          <label>Mô tả<input value={row.description} onChange={(event) => updateBatch(row.id, 'description', event.target.value)} placeholder="Ví dụ: rang hạt" /></label><label>Giờ làm<input type="time" value={row.time} onChange={(event) => updateBatch(row.id, 'time', event.target.value)} /></label><label>Sản phẩm<select value={row.product} onChange={(event) => updateBatch(row.id, 'product', event.target.value)}><option value="">Chưa chọn</option><option value="Hạt">Hạt</option><option value="Khoai">Khoai</option></select></label><label>QTY<input inputMode="decimal" value={row.qty} onChange={(event) => updateBatch(row.id, 'qty', event.target.value)} /></label><label>Nhiệt độ (°C)<input inputMode="decimal" value={row.temperature} onChange={(event) => updateBatch(row.id, 'temperature', event.target.value)} /></label><label>Cân tươi (kg)<input inputMode="decimal" value={row.raw} onChange={(event) => updateBatch(row.id, 'raw', event.target.value)} /></label><label>Cân chín (kg)<input inputMode="decimal" value={row.roasted} onChange={(event) => updateBatch(row.id, 'roasted', event.target.value)} /></label><label>Người ghi<input value={row.signer} onChange={(event) => updateBatch(row.id, 'signer', event.target.value)} /></label></div><p className="logbook-calculation">Hao hụt: <strong>{loss(row.raw, row.roasted)}</strong></p></article>)}
        <button className="logbook-add" type="button" onClick={() => patch('batches', { rows: [...data.batches.rows, newBatch()] })}>+ Thêm mẻ</button>
      </div>}
      {section === 'handover' && <div className="logbook-fields"><label>Tình trạng thiết bị<select className={checkClass(data.handover.equipment)} value={data.handover.equipment} onChange={(event) => patch('handover', { equipment: event.target.value as Check })}><option value="">Chưa ghi</option><option value="ok">Tốt</option><option value="issue">Có lỗi</option></select></label><label>Ghi chú bàn giao<textarea value={data.handover.note} onChange={(event) => patch('handover', { note: event.target.value })} /></label><div className="logbook-grid"><label>Người giao<input value={data.handover.giver} onChange={(event) => patch('handover', { giver: event.target.value })} /></label><label>Người nhận<input value={data.handover.receiver} onChange={(event) => patch('handover', { receiver: event.target.value })} /></label></div><small>Họ tên được ghi theo lời khai trong sổ; đây chưa phải chữ ký điện tử của người nhận.</small></div>}
      {section === 'inventory' && <div className="logbook-fields"><p>Chọn mặt hàng có ghi nhận. Để trống ô không sử dụng; số 0 chỉ nhập khi đã kiểm tra và xác nhận bằng 0.</p>
        <div className="logbook-add-row"><select id="logbook-stock-item" defaultValue=""><option value="">Chọn mặt hàng</option>{stockItems.filter(([name]) => !data.inventory.rows.some((row) => row.item === name)).map(([name, unit]) => <option key={name} value={`${name}|${unit}`}>{name}</option>)}</select><button type="button" onClick={() => { const input = document.getElementById('logbook-stock-item') as HTMLSelectElement; const [name, unit] = input.value.split('|'); if (name && unit) { patch('inventory', { rows: [...data.inventory.rows, newStock(name, unit)] }); input.value = '' } }}>+ Thêm hàng</button></div>
        {data.inventory.rows.map((row) => <article className="logbook-entry" key={row.id}><div className="logbook-entry-head"><strong>{row.item} <small>({row.unit})</small></strong><button type="button" onClick={() => patch('inventory', { rows: data.inventory.rows.filter((item) => item.id !== row.id) })}>Xóa dòng</button></div><div className="logbook-grid">{(['opening', 'imported', 'sold', 'waste', 'closing'] as const).map((field) => <label key={field}>{({ opening: 'Tồn đầu', imported: 'Nhập', sold: 'Bán', waste: 'Hủy / dùng thử', closing: 'Tồn cuối' })[field]}<input inputMode="decimal" value={row[field]} onChange={(event) => updateStock(row.id, field, event.target.value)} placeholder="Để trống nếu không ghi" /></label>)}</div>{balance(row) !== null && <p className="logbook-calculation">Tồn cuối theo công thức: <strong>{balance(row)?.toLocaleString('vi-VN')} {row.unit}</strong>{numeric(row.closing) !== null && Number.isFinite(numeric(row.closing)) && <span> · Chênh lệch: {((numeric(row.closing) || 0) - (balance(row) || 0)).toLocaleString('vi-VN')} {row.unit}</span>}</p>}</article>)}
        <div className="logbook-grid">{([['wasteReason', 'Lý do hủy / bỏ'], ['sampling', 'Khối lượng dùng thử (kg)'], ['trialCustomers', 'Số khách dùng thử'], ['reviewers', 'Số người đánh giá'], ['nutsSold', 'Tổng hạt bán ra (kg)'], ['potatoesSold', 'Tổng khoai bán ra (kg)']] as const).map(([field, label]) => <label key={field}>{label}<input value={data.inventory[field]} onChange={(event) => patch('inventory', { [field]: event.target.value })} /></label>)}</div>
      </div>}
      {section === 'closing' && <div className="logbook-fields">{closingChecks.map(([key, title]) => <div className="logbook-check" key={key}><span>{title}</span><select className={checkClass(data.closing.checks[key] || '')} value={data.closing.checks[key] || ''} onChange={(event) => patch('closing', { checks: { ...data.closing.checks, [key]: event.target.value as Check } })}><option value="">Chưa ghi</option><option value="ok">Đã làm</option><option value="issue">Có vấn đề</option></select></div>)}<div className="logbook-grid"><label>Người báo cáo<input value={data.closing.reporter} onChange={(event) => patch('closing', { reporter: event.target.value })} /></label><label>Người xác nhận<input value={data.closing.manager} onChange={(event) => patch('closing', { manager: event.target.value })} /></label></div></div>}
      <div className="logbook-photo"><div><strong>Ảnh minh chứng</strong><small>Có thể tải nhiều ảnh Time Mark, ví dụ cân trước và sau rang.</small></div>{(photoUrls[section] || []).map((url, index) => <a key={url} href={url} target="_blank" rel="noreferrer"><img src={url} alt={`Ảnh ${index + 1} phần ${section}`} /></a>)}<label className="logbook-upload">+ Tải ảnh<input type="file" accept="image/*" disabled={busy} onChange={(event) => { void uploadPhoto(event.target.files?.[0]); event.target.value = '' }} /></label></div>
      <footer className="logbook-actions"><span>Chỉ lưu phần đang mở · {saved.length}/5 phần đã có dữ liệu</span><button type="button" disabled={busy} onClick={() => void save()}>{busy ? 'Đang lưu…' : 'Lưu phần này'}</button></footer>
    </section>}
  </main>
}
