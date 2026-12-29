import { useEffect, useMemo, useRef, useState } from 'react'
import { AdminOrders, type QuickRange } from '../components/AdminOrders'
import { branchName } from '../lib/branches'
import { canvasToBlob, shareOrDownloadBlob } from '../lib/browser'
import { addLocalDateKeyDays, localDateKey } from '../lib/dates'
import { supabase, uniqueChannelName } from '../lib/supabase'
import {
  fetchSupplyRequests,
  formatSupplyRequestDelivery as formatRequestedDelivery,
  type SupplyRequest,
} from '../lib/supplyRequests'
import type { AppUser, StockMovement } from '../types'

interface Props {
  user: AppUser
  movements: StockMovement[]
}

/** Tính lại mỗi lần vẽ để máy mở qua đêm vẫn thấy đơn của ngày mới. */
function rangeOf(kind: QuickRange | 'recent') {
  const today = localDateKey()
  if (kind === 'today') return { from: today, to: today }
  if (kind === 'recent') return { from: addLocalDateKeyDays(today, -30), to: today }
  const firstDay = `${today.slice(0, 7)}-01`
  if (kind === 'month') return { from: firstDay, to: today }
  const lastDay = addLocalDateKeyDays(firstDay, -1)
  return { from: `${lastDay.slice(0, 7)}-01`, to: lastDay }
}

/** Trang Đặt hàng của ca trưởng: cùng giao diện với admin nhưng chỉ đặt được cho chi nhánh của mình. */
export function OrdersPage({ user }: Props) {
  const [requests, setRequests] = useState<SupplyRequest[]>([])
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [range, setRange] = useState<QuickRange | 'recent' | { from: string; to: string }>('recent')
  const { from, to } = typeof range === 'string' ? rangeOf(range) : range
  const reportRef = useRef<HTMLDivElement>(null)
  const currentBranchName = branchName(user.branchId)
  const branchIds = useMemo(() => [user.branchId], [user.branchId])
  const pending = requests.filter((item) => item.status === 'pending')
  const activeRequests = requests.filter((item) => item.status !== 'fulfilled' && item.status !== 'cancelled')
  const doneRequests = requests.filter((item) => item.status === 'fulfilled' || item.status === 'cancelled')

  async function refresh() {
    try {
      setRequests(await fetchSupplyRequests(user, branchIds))
    } catch (reason) {
      setFeedback(reason instanceof Error ? reason.message : 'Không thể tải danh sách đặt hàng.')
    }
  }

  useEffect(() => { void refresh() }, [user.id, user.branchId])

  useEffect(() => {
    const refreshSilently = () => {
      if (document.visibilityState === 'hidden') return
      void refresh()
    }
    window.addEventListener('focus', refreshSilently)
    window.addEventListener('online', refreshSilently)
    // visibilitychange là sự kiện của document (trên window chỉ chạy nhờ bubbling).
    document.addEventListener('visibilitychange', refreshSilently)
    const timer = window.setInterval(refreshSilently, 30000)
    const client = supabase
    const channel = client
      ? client.channel(uniqueChannelName(`orders:${user.branchId}`))
        .on('postgres_changes', {
          event: '*',
          schema: 'public',
          table: 'supply_requests',
          filter: `branch_id=eq.${user.branchId}`,
        }, refreshSilently)
        .subscribe()
      : null
    return () => {
      window.removeEventListener('focus', refreshSilently)
      window.removeEventListener('online', refreshSilently)
      document.removeEventListener('visibilitychange', refreshSilently)
      window.clearInterval(timer)
      if (client && channel) void client.removeChannel(channel)
    }
  }, [user.id, user.branchId, user.authToken])

  async function exportOrderReportImage() {
    const target = reportRef.current
    if (!target) {
      setFeedback('Báo cáo chưa sẵn sàng để xuất ảnh. Hãy thử lại sau khi trang tải xong.')
      return
    }
    setBusy(true)
    try {
      target.classList.add('order-report-sheet-export')
      if (activeRequests.length > 14) target.classList.add('dense')
      await waitForPaint()
      const { default: html2canvas } = await import('html2canvas')
      const canvas = await html2canvas(target, {
        scale: 2,
        backgroundColor: '#fffdf4',
        useCORS: true,
        logging: false,
        width: 1080,
        height: 1350,
        windowWidth: 1080,
        windowHeight: 1350,
      })
      const fileName = `GUSTINO-dat-hang-${user.branchId}-${new Date().toISOString().slice(0, 10)}.png`
      const blob = await canvasToBlob(canvas, 'image/png')
      const result = await shareOrDownloadBlob(blob, fileName, { title: `Phiếu đặt hàng ${currentBranchName}` })
      setFeedback(result === 'shared' ? 'Đã mở chia sẻ phiếu đặt hàng.' : 'Đã tải ảnh phiếu đặt hàng.')
    } catch (reason) {
      setFeedback(reason instanceof Error ? reason.message : 'Không thể xuất ảnh báo cáo đặt hàng.')
    } finally {
      target.classList.remove('order-report-sheet-export', 'dense')
      setBusy(false)
    }
  }

  return (
    <div className="page orders-page">
      <div className="page-heading">
        <div>
          <span className="eyebrow dark">ĐẶT HÀNG</span>
          <h1>Đặt hàng cho bếp</h1>
          <p>{currentBranchName || user.branchId} · Gửi là bếp thấy ngay.</p>
        </div>
        <button type="button" className="secondary-button" disabled={busy} onClick={() => void exportOrderReportImage()}>{busy ? 'Đang xuất…' : 'Xuất báo cáo'}</button>
      </div>

      {feedback && <div className={`feedback-bar${feedback.startsWith('Đã') ? ' success' : ''}`}>{feedback}<button onClick={() => setFeedback('')}>×</button></div>}

      <AdminOrders
        key={user.branchId}
        user={user}
        lockedBranch={{ id: user.branchId, name: currentBranchName || user.branchId }}
        branches={[]}
        requests={requests}
        branchName={branchName}
        branchId={user.branchId}
        onBranchChange={() => {}}
        from={from}
        to={to}
        onFromChange={(value) => setRange({ from: value, to })}
        onToChange={(value) => setRange({ from, to: value })}
        quickRange={typeof range === 'string' && range !== 'recent' ? range : ''}
        onQuickRange={setRange}
        onChanged={() => void refresh()}
      />

      {/* Phiếu để xuất ảnh, nằm ngoài màn hình: tự điền từ đơn đang xử lý. */}
      <div className="orders-export" aria-hidden="true">
          <div className="order-report-sheet" ref={reportRef}>
            <div className="order-report-head">
              <div>
                <span>GUSTINO · PHIẾU ĐẶT HÀNG</span>
                <strong>{currentBranchName || user.branchId}</strong>
                <small>{formatDateTime(new Date().toISOString())} · Người lập: {user.name}</small>
              </div>
              <b>{pending.length} chờ nhận</b>
            </div>
            <div className="order-report-grid">
              <article>
                <span>Đơn đã gửi</span>
                <strong>{activeRequests.length}</strong>
                <small>đang xử lý</small>
              </article>
              <article>
                <span>Chờ nhận</span>
                <strong>{pending.length}</strong>
                <small>yêu cầu</small>
              </article>
              <article>
                <span>Đã xong / hủy</span>
                <strong>{doneRequests.length}</strong>
                <small>yêu cầu</small>
              </article>
            </div>
            <table className="order-report-table">
              <thead>
                <tr><th>#</th><th>Tên hàng</th><th>SL</th><th>Ngày đặt / nhận</th><th>Trạng thái</th><th>Người đặt</th></tr>
              </thead>
              <tbody>
                {activeRequests.length ? activeRequests.map((request, index) => (
                  <tr key={request.id}>
                    <td data-label="STT">{index + 1}</td>
                    <td data-label="Tên hàng">
                      <strong>{request.productName}</strong>
                      {request.note ? <small>{request.note}</small> : null}
                    </td>
                    <td className="num" data-label="Số lượng">{formatNumber(request.quantity)} {request.unit}</td>
                    <td data-label="Ngày đặt / nhận">
                      <small>Ngày đặt: {formatDateTime(request.createdAt)}</small>
                      <strong>{formatRequestedDelivery(request)}</strong>
                    </td>
                    <td data-label="Trạng thái"><span className={`order-report-status ${request.status}`}>{statusLabel(request.status)}</span></td>
                    <td data-label="Người đặt">{request.requestedByName}</td>
                  </tr>
                )) : (
                  <tr><td colSpan={6} className="order-report-empty">Chưa có đơn nào đang xử lý. Gửi yêu cầu đặt hàng để phiếu tự điền tên hàng.</td></tr>
                )}
              </tbody>
            </table>
            <footer className="order-report-footer">
              <span>Người lập: <strong>{user.name}</strong></span>
              <span>GUSTINO · PHIẾU ĐẶT HÀNG NỘI BỘ</span>
            </footer>
          </div>

      </div>
    </div>
  )
}

function statusLabel(status: SupplyRequest['status']) {
  return status === 'pending' ? 'Chờ bếp xác nhận'
    : status === 'acknowledged' ? 'Bếp đã xác nhận'
      : status === 'cancelled' ? 'Đã hủy'
        : 'Bếp đã gửi'
}

function formatDateTime(value: string) {
  return new Date(value).toLocaleString('vi-VN', { hour12: false, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function formatNumber(value: number) {
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

function waitForPaint() {
  return new Promise<void>((resolve) => {
    window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve()))
  })
}
