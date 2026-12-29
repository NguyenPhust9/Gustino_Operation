import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { branchName as configuredBranchName, useConfiguredBranches } from '../lib/branches'
import { T, useLang } from '../lib/i18n'
import { supabase, uniqueChannelName } from '../lib/supabase'
import { burstGuard } from '../lib/browser'
import { localDateKey } from '../lib/dates'
import {
  compareSupplyOrdersByDelivery,
  fetchSupplyRequests,
  formatSupplyRequestDelivery as formatRequestedDelivery,
  groupSupplyOrders,
  supplyRequestCode,
  updateSupplyRequestsStatus,
  type SupplyOrder,
  type SupplyDeliveryPeriod,
  type SupplyRequest,
  type SupplyRequestStatus,
} from '../lib/supplyRequests'
import type { AppUser } from '../types'

interface Props {
  user: AppUser
}

const KITCHEN_RINGTONE_URL = '/audio/hachimi-mambo.mp3'
let kitchenAudio: HTMLAudioElement | null = null

export function KitchenPage({ user }: Props) {
  const lang = useLang()
  const tx = T[lang]
  const [requests, setRequests] = useState<SupplyRequest[]>([])
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyRequests, setHistoryRequests] = useState<SupplyRequest[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyRevision, setHistoryRevision] = useState(0)
  const [loading, setLoading] = useState(true)
  const [feedback, setFeedback] = useState('')
  const [busyIds, setBusyIds] = useState<string[]>([])
  const [cancelTarget, setCancelTarget] = useState<CancelTarget | null>(null)
  const [kitchenHistoryStatus, setKitchenHistoryStatus] = useState<'all' | SupplyRequestStatus>('all')
  const [kitchenHistoryDeliveryDate, setKitchenHistoryDeliveryDate] = useState('')
  const [kitchenHistoryDeliveryPeriod, setKitchenHistoryDeliveryPeriod] = useState<'all' | SupplyDeliveryPeriod>('all')
  const [kitchenHistorySearch, setKitchenHistorySearch] = useState('')
  const seenPendingIds = useRef<Set<string>>(new Set())
  const initialized = useRef(false)
  // Chỉ dùng cho tên/màu chi nhánh. Đơn thì tải tất cả, không lọc theo danh sách này:
  // danh sách lúc mới mở trang còn thiếu các chi nhánh thêm sau.
  const branches = useConfiguredBranches({ user })
  const branchIds = useMemo(() => branches.map((branch) => branch.id), [branches])

  const refresh = useCallback(async () => {
    const nextRequests = await fetchSupplyRequests(user, 'all', { activeOnly: true })
    const pendingIds = new Set(nextRequests.filter((item) => item.status === 'pending').map((item) => item.id))
    const newest = initialized.current
      ? nextRequests.find((item) => item.status === 'pending' && !seenPendingIds.current.has(item.id))
      : undefined
    setRequests(nextRequests)
    if (!pendingIds.size) stopKitchenBell()
    seenPendingIds.current = pendingIds
    initialized.current = true
    if (newest) notifyKitchen(newest, tx)
  }, [tx, user])

  useEffect(() => {
    let active = true
    setLoading(true)
    fetchSupplyRequests(user, 'all', { activeOnly: true })
      .then((items) => {
        if (!active) return
        setRequests(items)
        if (!items.some((item) => item.status === 'pending')) stopKitchenBell()
        seenPendingIds.current = new Set(items.filter((item) => item.status === 'pending').map((item) => item.id))
        initialized.current = true
      })
      .catch((reason) => setFeedback(reason instanceof Error ? reason.message : tx.kitchenLoadError))
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [tx.kitchenLoadError, user])

  useEffect(() => {
    if (!historyOpen) return
    let active = true
    setHistoryLoading(true)
    fetchSupplyRequests(user, 'all')
      .then((items) => { if (active) setHistoryRequests(items) })
      .catch((reason) => { if (active) setFeedback(reason instanceof Error ? reason.message : tx.kitchenLoadError) })
      .finally(() => { if (active) setHistoryLoading(false) })
    return () => { active = false }
  }, [historyOpen, historyRevision, user, tx.kitchenLoadError])

  useEffect(() => {
    const timer = window.setInterval(() => void refresh().catch(() => {}), 8000)
    return () => window.clearInterval(timer)
  }, [refresh])

  useEffect(() => {
    if (!supabase) return
    const client = supabase
    const reloadSoon = burstGuard(() => {
      void refresh().catch(() => {})
      if (historyOpen) setHistoryRevision((revision) => revision + 1)
    }, 400)
    const channel = client
      .channel(uniqueChannelName(`kitchen-orders-${user.id}`))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'supply_requests' }, () => {
        reloadSoon()
      })
      .subscribe()
    return () => {
      reloadSoon.cancel()
      void client.removeChannel(channel)
    }
  }, [refresh, user.id, historyOpen])

  useEffect(() => {
    const hasPending = requests.some((item) => item.status === 'pending')
    if (!hasPending) return
    const timer = window.setInterval(() => void playKitchenBell(), 60000)
    return () => window.clearInterval(timer)
  }, [requests])

  useEffect(() => {
    const unlock = () => {
      void primeKitchenBell()
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
      if ('Notification' in window && Notification.permission === 'default') {
        void Notification.requestPermission().catch(() => 'denied')
      }
    }
    window.addEventListener('pointerdown', unlock, { once: true })
    window.addEventListener('keydown', unlock, { once: true })
    return () => {
      window.removeEventListener('pointerdown', unlock)
      window.removeEventListener('keydown', unlock)
    }
  }, [])

  async function changeStatus(targets: SupplyRequest[], status: SupplyRequestStatus) {
    const ids = targets.map((item) => item.id)
    setBusyIds(ids)
    try {
      await updateSupplyRequestsStatus(user, ids, status)
      const updatedAt = new Date().toISOString()
      const applyStatus = (item: SupplyRequest) => ids.includes(item.id) ? { ...item, status, updatedAt } : item
      setRequests((items) => {
        const nextItems = items.map(applyStatus)
          .filter((item) => item.status === 'pending' || item.status === 'acknowledged')
        if (!nextItems.some((item) => item.status === 'pending')) stopKitchenBell()
        return nextItems
      })
      setHistoryRequests((items) => items.map(applyStatus))
      if (status === 'acknowledged' || status === 'cancelled' || status === 'fulfilled') stopKitchenBell()
      setFeedback(status === 'acknowledged'
        ? tx.kitchenAcceptedFeedback
        : status === 'cancelled'
          ? cancelFeedback
          : tx.kitchenFinishedFeedback)
    } catch (reason) {
      setFeedback(reason instanceof Error ? reason.message : tx.kitchenUpdateError)
      void refresh().catch(() => {})
    } finally {
      setBusyIds([])
    }
  }

  const isManager = user.role === 'manager' || user.role === 'admin'
  // Đơn mới: đặt sau nằm trên. Đơn đã xác nhận: cần giao sớm nằm trên.
  const pending = useMemo(() => groupSupplyOrders(requests.filter((item) => item.status === 'pending')).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [requests])
  const acknowledged = useMemo(() => groupSupplyOrders(requests.filter((item) => item.status === 'acknowledged')).sort(compareSupplyOrdersByDelivery), [requests])
  const fulfilled = useMemo(() => groupSupplyOrders(historyRequests.filter((item) => item.status === 'fulfilled')), [historyRequests])
  const cancelled = useMemo(() => groupSupplyOrders(historyRequests.filter((item) => item.status === 'cancelled')), [historyRequests])
  const cancelFeedback = lang === 'en' ? 'Kitchen order cancelled.' : 'Đã hủy đơn đặt bếp.'
  const cancelLabel = lang === 'en' ? 'Cancel order' : 'Hủy đơn'
  const cancelledTitle = lang === 'en' ? 'Cancelled' : 'Đã hủy'
  const cancelledEmpty = lang === 'en' ? 'No cancelled orders.' : 'Chưa có đơn bị hủy.'
  const alarmTitle = lang === 'en' ? `${pending.length} NEW KITCHEN ORDERS` : `CÓ ${pending.length} ĐƠN BẾP MỚI`
  const alarmHint = lang === 'en'
    ? 'Confirm quickly so the shift leader knows the order was received.'
    : 'Bếp xác nhận ngay để ca trưởng biết đơn đã được tiếp nhận.'
  const kitchenHistoryRequests = useMemo(() => {
    const keyword = kitchenHistorySearch.trim().toLowerCase()
    return historyRequests
      .filter((request) => {
        if (kitchenHistoryStatus !== 'all' && request.status !== kitchenHistoryStatus) return false
        if (kitchenHistoryDeliveryDate && request.requestedDeliveryDate !== kitchenHistoryDeliveryDate) return false
        if (kitchenHistoryDeliveryPeriod !== 'all' && request.requestedDeliveryPeriod !== kitchenHistoryDeliveryPeriod) return false
        if (keyword && !`${supplyRequestCode(request)} ${request.productName} ${request.note} ${request.requestedByName} ${branchName(request.branchId)}`.toLowerCase().includes(keyword)) return false
        return true
      })
      .slice()
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }, [kitchenHistoryDeliveryDate, kitchenHistoryDeliveryPeriod, kitchenHistorySearch, kitchenHistoryStatus, historyRequests])
  const successFeedbacks: string[] = [
    tx.kitchenBellFeedback,
    tx.kitchenAcceptedFeedback,
    tx.kitchenFinishedFeedback,
    cancelFeedback,
  ]
  const isSuccessFeedback = successFeedbacks.includes(feedback)

  return (
    <div className="page kitchen-page">
      <header className="kitchen-hero">
        <div>
          <span className="eyebrow dark">{isManager ? 'QUẢN LÝ ĐẶT BẾP' : tx.kitchenEyebrow}</span>
          <h1>{isManager ? 'Toàn bộ đơn đặt bếp' : tx.kitchenHeading}</h1>
          <p>{isManager
            ? `Theo dõi và xử lý đơn từ ${branchIds.length} chi nhánh. ${pending.length + acknowledged.length} đơn đang xử lý · ${pending.length} chờ xác nhận.`
            : tx.kitchenHint}</p>
        </div>
      </header>

      {feedback && <div className={`feedback-bar${isSuccessFeedback ? ' success' : ''}`}>{feedback}</div>}

      {pending.length > 0 && (
        <section className="kitchen-alarm-strip" role="status" aria-live="assertive">
          <strong>{alarmTitle}</strong>
          <span>{alarmHint}</span>
        </section>
      )}

      <section className="kitchen-stats">
        <article className={pending.length ? 'hot' : ''}><small>{tx.kitchenPending}</small><strong>{pending.length}</strong></article>
        <article><small>{tx.kitchenWorking}</small><strong>{acknowledged.length}</strong></article>
        {historyOpen && <article><small>{tx.kitchenDone}</small><strong>{fulfilled.length}</strong></article>}
      </section>

      <section className="kitchen-columns">
        <KitchenColumn
          title={tx.kitchenNewOrders}
          emptyText={loading ? tx.kitchenLoading : tx.kitchenNoNew}
          orders={pending}
          busyIds={busyIds}
          branchIds={branchIds}
          nextLabel={tx.kitchenAccept}
          savingLabel={tx.kitchenSaving}
          cancelLabel={cancelLabel}
          onNext={(request) => void changeStatus(request, 'acknowledged')}
          onCancel={(items, wholeOrder) => setCancelTarget({ items, wholeOrder })}
        />
        <KitchenColumn
          title={tx.kitchenInProgress}
          emptyText={tx.kitchenNoWorking}
          orders={acknowledged}
          byDelivery
          busyIds={busyIds}
          branchIds={branchIds}
          nextLabel={tx.kitchenFinish}
          savingLabel={tx.kitchenSaving}
          cancelLabel={cancelLabel}
          onNext={(request) => void changeStatus(request, 'fulfilled')}
          onCancel={(items, wholeOrder) => setCancelTarget({ items, wholeOrder })}
        />
        {historyOpen && <KitchenColumn
          title={tx.kitchenCompleted}
          emptyText={tx.kitchenNoDone}
          orders={fulfilled}
          busyIds={busyIds}
          branchIds={branchIds}
          savingLabel={tx.kitchenSaving}
        />}
        {historyOpen && <KitchenColumn
          title={cancelledTitle}
          emptyText={cancelledEmpty}
          orders={cancelled}
          busyIds={busyIds}
          branchIds={branchIds}
          savingLabel={tx.kitchenSaving}
        />}
      </section>

      {cancelTarget && <CancelDialog
        target={cancelTarget}
        onClose={() => setCancelTarget(null)}
        onConfirm={() => {
          setCancelTarget(null)
          void changeStatus(cancelTarget.items, 'cancelled')
        }}
      />}

      <section className="kitchen-history-section">
        <button type="button" className="mini-button ghost" aria-expanded={historyOpen}
          onClick={() => setHistoryOpen((open) => !open)}>
          {historyOpen ? 'Đóng lịch sử' : 'Mở lịch sử đơn đặt bếp'}
        </button>
        {historyOpen && <>
        <div className="kitchen-history-head">
          <div>
            <span className="eyebrow dark">TRA CỨU ĐƠN ĐẶT HÀNG</span>
            <h2>Danh sách đơn có phân loại</h2>
            <p>Coi lại ngày đặt, lịch nhận và trạng thái bếp của tất cả đơn trong phạm vi được phép.</p>
          </div>
          <strong>{kitchenHistoryRequests.length} đơn</strong>
        </div>
        <div className="kitchen-history-filters">
          <label>Trạng thái
            <select value={kitchenHistoryStatus} onChange={(event) => setKitchenHistoryStatus(event.target.value as 'all' | SupplyRequestStatus)}>
              <option value="all">Tất cả trạng thái</option>
              <option value="pending">Chờ bếp xác nhận</option>
              <option value="acknowledged">Bếp đã xác nhận</option>
              <option value="fulfilled">Bếp đã gửi</option>
              <option value="cancelled">Đã hủy</option>
            </select>
          </label>
          <label>Ngày nhận
            <input type="date" value={kitchenHistoryDeliveryDate} onChange={(event) => setKitchenHistoryDeliveryDate(event.target.value)} />
          </label>
          <label>Buổi nhận
            <select value={kitchenHistoryDeliveryPeriod} onChange={(event) => setKitchenHistoryDeliveryPeriod(event.target.value as 'all' | SupplyDeliveryPeriod)}>
              <option value="all">Tất cả các buổi</option>
              <option value="morning">Sáng</option>
              <option value="noon">Trưa</option>
              <option value="afternoon">Chiều</option>
            </select>
          </label>
          <label>Tìm đơn
            <input value={kitchenHistorySearch} onChange={(event) => setKitchenHistorySearch(event.target.value)} placeholder="Mã đơn, tên hàng, chi nhánh, người đặt..." />
          </label>
          {(kitchenHistoryStatus !== 'all' || kitchenHistoryDeliveryDate || kitchenHistoryDeliveryPeriod !== 'all' || kitchenHistorySearch) && (
            <button
              type="button"
              className="mini-button ghost"
              onClick={() => {
                setKitchenHistoryStatus('all')
                setKitchenHistoryDeliveryDate('')
                setKitchenHistoryDeliveryPeriod('all')
                setKitchenHistorySearch('')
              }}
            >Xóa lọc</button>
          )}
        </div>
        <div className="kitchen-history-list">
          {kitchenHistoryRequests.map((request) => (
            <article className="kitchen-history-row" key={request.id}>
              <div>
                <strong>{request.productName}</strong>
                <small>{supplyRequestCode(request)} · {branchName(request.branchId)} · {request.requestedByName}</small>
              </div>
              <b>{formatQuantity(request.quantity)} {request.unit}</b>
              <div>
                <small>Ngày đặt: {formatDateTime(request.createdAt)}</small>
                <strong>Nhận dự kiến: {formatRequestedDelivery(request)}</strong>
              </div>
              <span className={`kitchen-history-status ${request.status}`}>{kitchenStatusLabel(request.status)}</span>
            </article>
          ))}
          {!kitchenHistoryRequests.length && <p className="empty-copy">{historyLoading ? tx.kitchenLoading : 'Không có đơn phù hợp bộ lọc.'}</p>}
        </div>
        </>}
      </section>
    </div>
  )
}

interface CancelTarget {
  items: SupplyRequest[]
  wholeOrder: boolean
}

function CancelDialog({ target, onClose, onConfirm }: { target: CancelTarget; onClose: () => void; onConfirm: () => void }) {
  const en = useLang() === 'en'
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal() }, [])
  const { items, wholeOrder } = target
  return (
    <dialog ref={ref} className="kt-dialog" aria-labelledby="kt-dialog-title" onClose={onClose}
      onClick={(event) => { if (event.target === ref.current) onClose() }}>
      <div>
        <h2 id="kt-dialog-title">{wholeOrder ? (en ? 'Cancel this order?' : 'Hủy đơn này?') : (en ? 'Cancel this item?' : 'Hủy món này?')}</h2>
        <p><b>{branchName(items[0].branchId)}</b>{en ? 'Order' : 'Mã đơn'} {supplyRequestCode(items[0])}</p>
        <ul>
          {items.map((item) => <li key={item.id}><span>{item.productName}</span><b>{formatQuantity(item.quantity)} {item.unit}</b></li>)}
        </ul>
        <footer>
          <button type="button" autoFocus onClick={onClose}>{en ? 'Keep it' : 'Không hủy'}</button>
          <button type="button" className="danger" onClick={onConfirm}>{wholeOrder ? (en ? 'Cancel order' : 'Hủy đơn') : (en ? 'Cancel item' : 'Hủy món')}</button>
        </footer>
      </div>
    </dialog>
  )
}

function KitchenColumn({
  title,
  emptyText,
  orders,
  branchIds,
  busyIds,
  byDelivery,
  nextLabel,
  savingLabel,
  cancelLabel,
  onNext,
  onCancel,
}: {
  title: string
  emptyText: string
  orders: SupplyOrder[]
  branchIds: string[]
  busyIds: string[]
  /** Chèn tiêu đề theo lịch nhận (danh sách phải được sắp theo lịch nhận trước). */
  byDelivery?: boolean
  nextLabel?: string
  savingLabel: string
  cancelLabel?: string
  onNext?: (request: SupplyRequest[]) => void
  onCancel?: (request: SupplyRequest[], wholeOrder: boolean) => void
}) {
  const lang = useLang()
  const en = lang === 'en'
  const itemCount = orders.reduce((sum, order) => sum + order.items.length, 0)
  return (
    <div className="kitchen-column">
      <div className="kitchen-column-head">
        <h2>{title}</h2>
        <span className="kt-count">{orders.length} {en ? 'orders' : 'đơn'} · {itemCount} {en ? 'items' : 'món'}</span>
      </div>
      <div className="kt-orders">
        {orders.map((order, index) => {
          const delivery = formatRequestedDelivery(order)
          const showHeading = byDelivery && (index === 0 || formatRequestedDelivery(orders[index - 1]) !== delivery)
          const due = deliveryDue(order.requestedDeliveryDate, en)
          const busy = order.items.some((item) => busyIds.includes(item.id))
          const branchTone = Math.max(0, branchIds.indexOf(order.branchId)) % 6
          return (
            <Fragment key={order.key}>
              {showHeading && (
                <h3 className={`kt-delivery${due?.late ? ' late' : ''}`}>
                  {en ? 'Deliver' : 'Giao'} {delivery}{due && <b>{due.label}</b>}
                </h3>
              )}
              <article className={`kt-order tone-${branchTone}`}>
                <header>
                  <strong>{branchName(order.branchId)}</strong>
                  <span>{order.items.length} {en ? 'items' : 'món'}</span>
                  <small className="kt-code">{en ? 'Order' : 'Mã đơn'} {order.code}</small>
                  <small>{order.requestedByName} · {en ? 'ordered' : 'đặt'} {formatDateTime(order.createdAt)}</small>
                  {!byDelivery && <small className={onNext ? `kt-delivery${due?.late ? ' late' : ''}` : undefined}>{en ? 'Deliver' : 'Giao'} {delivery}{onNext && due && <b>{due.label}</b>}</small>}
                </header>
                <ul>
                  {order.items.map((item) => (
                    <li key={item.id}>
                      <span className="kt-name">{item.productName}</span>
                      <b>{formatQuantity(item.quantity)} <i>{item.unit}</i></b>
                      {item.note && <em>{en ? 'Note' : 'Ghi chú'}: {item.note}</em>}
                      {order.items.length > 1 && onNext && onCancel && (
                        <div className="kt-item-actions">
                          <button type="button" disabled={busy} aria-label={`${nextLabel}: ${item.productName}`} onClick={() => onNext([item])}>{item.status === 'pending' ? (en ? 'Confirm item' : 'Xác nhận món') : (en ? 'Item sent' : 'Đã gửi món')}</button>
                          <button type="button" className="cancel" disabled={busy} aria-label={`${cancelLabel}: ${item.productName}`} onClick={() => onCancel([item], false)}>{en ? 'Cancel item' : 'Hủy món'}</button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                {onNext && onCancel && (
                  <footer>
                    <button type="button" className="kt-next" disabled={busy} onClick={() => onNext(order.items)}>
                      {busy ? savingLabel : order.items.length > 1 ? `${nextLabel} (${order.items.length} ${en ? 'items' : 'món'})` : nextLabel}
                    </button>
                    <button type="button" className="kt-cancel" disabled={busy} onClick={() => onCancel(order.items, true)}>{cancelLabel}</button>
                  </footer>
                )}
              </article>
            </Fragment>
          )
        })}
        {!orders.length && <p className="empty-copy">{emptyText}</p>}
      </div>
    </div>
  )
}

function deliveryDue(date: string | undefined, en: boolean) {
  if (!date) return undefined
  const today = localDateKey()
  if (date < today) return { label: en ? 'Overdue' : 'Quá ngày', late: true }
  if (date === today) return { label: en ? 'Today' : 'Hôm nay', late: false }
  return undefined
}

function notifyKitchen(request: SupplyRequest | undefined, tx: typeof T[keyof typeof T]) {
  void playKitchenBell()
  if ('Notification' in window && Notification.permission === 'granted') {
    new Notification(tx.kitchenNotificationTitle, {
      body: request ? `${request.productName} - ${formatQuantity(request.quantity)} ${request.unit} · ${formatRequestedDelivery(request)}` : tx.kitchenNotificationFallback,
    })
  }
}

function getKitchenAudio() {
  if (!kitchenAudio) {
    kitchenAudio = new Audio(KITCHEN_RINGTONE_URL)
    kitchenAudio.preload = 'auto'
    kitchenAudio.volume = 1
  }
  return kitchenAudio
}

async function primeKitchenBell() {
  const audio = getKitchenAudio()
  const oldVolume = audio.volume
  const oldMuted = audio.muted
  // iOS/iPadOS cũ có thể khóa thuộc tính volume ở mức hệ thống. Dùng muted
  // trước play để lần mở khóa chuông luôn im lặng dù chưa có đơn bếp.
  audio.muted = true
  audio.volume = 0
  try {
    await audio.play()
    audio.pause()
    audio.currentTime = 0
  } catch {
    // Browser may still block sound until a later explicit interaction.
  } finally {
    audio.volume = oldVolume
    audio.muted = oldMuted
  }
}

async function playKitchenBell() {
  const audio = getKitchenAudio()
  if (!audio.paused && !audio.ended) return
  audio.volume = 1
  audio.currentTime = 0
  try {
    await audio.play()
    return
  } catch {
    playFallbackBell()
  }
}

function stopKitchenBell() {
  if (!kitchenAudio) return
  kitchenAudio.pause()
  kitchenAudio.currentTime = 0
}

function playFallbackBell() {
  const AudioContextCtor = window.AudioContext || (window as any).webkitAudioContext
  if (!AudioContextCtor) return
  const context = new AudioContextCtor()
  const now = context.currentTime
  ;[0, 0.12, 0.24, 0.52, 0.64, 0.76, 1.08, 1.2].forEach((offset, index) => {
    const oscillator = context.createOscillator()
    const gain = context.createGain()
    oscillator.type = index % 2 ? 'square' : 'sawtooth'
    oscillator.frequency.value = index % 2 ? 1180 : 880
    gain.gain.setValueAtTime(0.001, now + offset)
    gain.gain.exponentialRampToValueAtTime(0.78, now + offset + 0.018)
    gain.gain.exponentialRampToValueAtTime(0.001, now + offset + 0.16)
    oscillator.connect(gain)
    gain.connect(context.destination)
    oscillator.start(now + offset)
    oscillator.stop(now + offset + 0.17)
  })
  window.setTimeout(() => void context.close().catch(() => {}), 1800)
}

function branchName(branchId: string) {
  return configuredBranchName(branchId) || branchId
}

function formatDateTime(value: string) {
  return new Date(value).toLocaleString('vi-VN', {
    hour12: false,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function kitchenStatusLabel(status: SupplyRequestStatus) {
  return status === 'pending' ? 'Chờ bếp xác nhận'
    : status === 'acknowledged' ? 'Bếp đã xác nhận'
      : status === 'fulfilled' ? 'Bếp đã gửi'
        : 'Đã hủy'
}

function formatQuantity(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}
