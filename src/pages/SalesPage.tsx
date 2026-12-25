import { useEffect, useMemo, useRef, useState } from 'react'
import { getSaleProducts, productById } from '../lib/constants'
import { productSaleValues } from '../lib/commission'
import { calculateReceiptDiscount, type ReceiptDiscountType } from '../lib/receiptDiscount'
import { createAttendanceReadContext, fetchAttendanceRecords, fetchEmployees, fetchShiftRegistrations, findAttendanceRecordForRegistration } from '../lib/attendance'
import { burstGuard, canvasToBlob, createId, decodeImageForCanvas, shareOrDownloadBlob } from '../lib/browser'
import {
  deleteSalesReceipt,
  fetchSalesReceipts,
  saveSalesReceipt,
  type SalesReceipt,
  type SalesReceiptLine,
} from '../lib/salesReceipts'
import { supabase, uniqueChannelName } from '../lib/supabase'
import { localDateKey } from '../lib/dates'
import { fetchConfiguredProducts } from '../lib/products'
import { branchName } from '../lib/branches'
import type { Page } from '../components/AppShell'
import type { AppUser, AttendanceRecord, EmployeeProfile, ShiftRegistration } from '../types'

interface SellerOption {
  key: string
  employeeName: string
  employeeId?: string
}

type MobilePosView = 'menu' | 'bill' | 'history'
type ProductFilter = 'all' | 'cake' | 'grilled' | 'roasted' | 'other'

export function SalesPage({ user, onNavigate }: { user: AppUser; onNavigate?: (page: Page) => void }) {
  const [registrations, setRegistrations] = useState<ShiftRegistration[]>([])
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([])
  const [branchStaff, setBranchStaff] = useState<EmployeeProfile[]>([])
  const [cart, setCart] = useState<Record<string, number>>({})
  const [discountType, setDiscountType] = useState<ReceiptDiscountType | null>(null)
  const [discountInput, setDiscountInput] = useState('')
  const [mobileView, setMobileView] = useState<MobilePosView>('menu')
  const [productSearch, setProductSearch] = useState('')
  const [productFilter, setProductFilter] = useState<ProductFilter>('all')
  const [receiptSearch, setReceiptSearch] = useState('')
  const [selectedSellerKey, setSelectedSellerKey] = useState(user.id)
  const [productTick, setProductTick] = useState(0)
  const saleProducts = useMemo(() => getSaleProducts(), [productTick])
  const [receipts, setReceipts] = useState<SalesReceipt[]>([])
  const [lastReceipt, setLastReceipt] = useState<SalesReceipt | null>(null)
  const [sellerEvidenceUrls, setSellerEvidenceUrls] = useState<{ checkIn?: string; checkOut?: string }>({})
  const [evidenceAction, setEvidenceAction] = useState<'checkIn' | 'checkOut' | null>(null)
  const [evidenceMessage, setEvidenceMessage] = useState('')
  const [loading, setLoading] = useState(true)
  const [checkoutBusy, setCheckoutBusy] = useState(false)
  // Id hóa đơn được giữ ổn định cho MỘT lần bấm thanh toán (kể cả khi retry sau
  // lỗi mạng): server nhận trùng id sẽ trả lại hóa đơn cũ thay vì tạo đơn mới
  // và trừ kho lần hai. Chỉ đổi id khi đơn đã lưu thành công hoặc giỏ thay đổi.
  const pendingReceiptIdRef = useRef('')
  const [feedback, setFeedback] = useState('')
  const [feedbackType, setFeedbackType] = useState<'ok' | 'err'>('ok')
  const canManageSales = user.role === 'shift_leader' || user.role === 'manager' || user.role === 'admin'
  // `today` bám đồng hồ để POS mở qua nửa đêm không ghi hóa đơn vào ngày cũ.
  const [clockTick, setClockTick] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setClockTick(Date.now()), 30000)
    return () => window.clearInterval(timer)
  }, [])
  const today = localDateKey(new Date(clockTick))
  const [selectedDate, setSelectedDate] = useState(today)

  useEffect(() => {
    const update = () => setProductTick((tick) => tick + 1)
    window.addEventListener('gustino-products-updated', update)
    window.addEventListener('storage', update)
    void fetchConfiguredProducts(user).then(update).catch(() => {})
    return () => {
      window.removeEventListener('gustino-products-updated', update)
      window.removeEventListener('storage', update)
    }
  }, [user.id])

  const activeAttendanceShift = useMemo(() => {
    const now = new Date()
    const todayRegistrations = registrations
      .filter((registration) => registration.userId === user.id && registration.workDate === selectedDate && registration.status !== 'rejected')
      .sort((a, b) => a.startTime.localeCompare(b.startTime))
    return todayRegistrations.find((registration) => {
      const record = findAttendanceRecordForRegistration(attendanceRecords, registration)
      if (record && !record.checkOutTime) return true
      const startsAt = new Date(`${registration.workDate}T${registration.startTime}:00`)
      const endsAt = new Date(`${registration.workDate}T${registration.endTime}:00`)
      if (registration.endTime <= registration.startTime) endsAt.setDate(endsAt.getDate() + 1)
      return Boolean(record) && now >= startsAt && now <= endsAt
    }) || todayRegistrations.find((registration) => findAttendanceRecordForRegistration(attendanceRecords, registration))
  }, [attendanceRecords, registrations, selectedDate, user.id])

  const shiftPillLabel = activeAttendanceShift
    ? `Đã check-in ${activeAttendanceShift.startTime}-${activeAttendanceShift.endTime}`
    : 'Chưa có ca'
  const shiftPillOpen = Boolean(activeAttendanceShift)

  async function refresh(showLoading = false) {
    if (showLoading) setLoading(true)
    try {
      const readContext = createAttendanceReadContext()
      const [nextReceipts, nextRegistrations, nextAttendanceRecords, nextStaff] = await Promise.all([
        fetchSalesReceipts(user, { branchId: user.branchId, date: selectedDate }),
        fetchShiftRegistrations(user, { branchId: user.branchId, from: selectedDate, to: selectedDate, readContext }),
        fetchAttendanceRecords(user, { branchId: user.branchId, userId: canManageSales ? undefined : user.id, from: selectedDate, to: selectedDate, readContext }),
        canManageSales ? fetchEmployees(user, { readContext }) : Promise.resolve([] as EmployeeProfile[]),
      ])
      setReceipts(dedupeReceipts(nextReceipts))
      setRegistrations(nextRegistrations)
      setAttendanceRecords(nextAttendanceRecords)
      setBranchStaff(nextStaff)
      setFeedback('')
    } catch (error) {
      showFeedback(error instanceof Error ? error.message : 'Không thể tải sổ bán hàng.', 'err')
    } finally {
      if (showLoading) setLoading(false)
    }
  }

  useEffect(() => { void refresh(true) }, [user.id, user.branchId, selectedDate])

  useEffect(() => {
    const reload = () => void refresh()
    const reloadWhenVisible = () => {
      if (document.visibilityState === 'visible') reload()
    }
    // POS là màn doanh thu: mất mạng/máy ngủ xong PHẢI tự tải lại, không được
    // đứng im chờ realtime event không bao giờ tới.
    window.addEventListener('focus', reload)
    window.addEventListener('online', reload)
    document.addEventListener('visibilitychange', reloadWhenVisible)
    const removeWindowListeners = () => {
      window.removeEventListener('focus', reload)
      window.removeEventListener('online', reload)
      document.removeEventListener('visibilitychange', reloadWhenVisible)
    }
    const client = supabase
    if (!client) {
      const timer = window.setInterval(() => void refresh(), 5000)
      return () => {
        window.clearInterval(timer)
        removeWindowListeners()
      }
    }
    // Bán một hoá đơn là 1 event hoá đơn + n event dòng hàng; bảng dòng hàng
    // không có `branch_id` nên máy chi nhánh khác cũng nhận. Gộp lại một lượt.
    const reloadSoon = burstGuard(reload)
    const channel = client.channel(uniqueChannelName(`sales-pos:${user.branchId}`))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sales_receipts', filter: `branch_id=eq.${user.branchId}` }, reloadSoon)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'sales_receipt_items' }, reloadSoon)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shift_registrations', filter: `branch_id=eq.${user.branchId}` }, reloadSoon)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'attendance_records', filter: `branch_id=eq.${user.branchId}` }, reloadSoon)
      // SUBSCRIBED bắn cả khi rejoin sau rớt mạng → refetch bù event đã lỡ.
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') reload()
      })
    return () => {
      removeWindowListeners()
      reloadSoon.cancel()
      void client.removeChannel(channel)
    }
  }, [user.branchId, user.id, selectedDate])

  function showFeedback(msg: string, type: 'ok' | 'err' = 'ok') {
    setFeedback(msg)
    setFeedbackType(type)
  }

  const sellerOptions = useMemo(() => {
    const map = new Map<string, SellerOption>()
    const add = (option: SellerOption) => {
      if (!option.key || !option.employeeName.trim()) return
      if (!map.has(option.key)) map.set(option.key, option)
    }
    add({ key: user.id, employeeId: user.id, employeeName: user.name })
    if (canManageSales) {
      registrations
        .filter((registration) => registration.branchId === user.branchId && registration.workDate === selectedDate && registration.status !== 'rejected')
        .forEach((registration) => add({ key: registration.userId, employeeId: registration.userId, employeeName: registration.userName }))
      branchStaff
        .filter((person) => person.branchId === user.branchId && person.active !== false && (person.role === 'staff' || person.role === 'shift_leader'))
        .forEach((person) => add({ key: person.id, employeeId: person.id, employeeName: person.name }))
      receipts.forEach((receipt) => add({
        key: receipt.sellerId || receipt.sellerKey || normalizeName(receipt.sellerName),
        employeeId: receipt.sellerId,
        employeeName: receipt.sellerName,
      }))
    }
    return Array.from(map.values()).sort((a, b) => a.employeeName.localeCompare(b.employeeName, 'vi'))
  }, [branchStaff, canManageSales, receipts, registrations, selectedDate, user.branchId, user.id, user.name])

  useEffect(() => {
    if (!sellerOptions.length) return
    if (!selectedSellerKey || !sellerOptions.some((seller) => seller.key === selectedSellerKey)) {
      setSelectedSellerKey(canManageSales ? sellerOptions[0].key : user.id)
    }
  }, [sellerOptions, selectedSellerKey, canManageSales, user.id])

  const selectedSeller = sellerOptions.find((seller) => seller.key === selectedSellerKey) || sellerOptions[0] || {
    key: user.id,
    employeeId: user.id,
    employeeName: user.name,
  }
  const selectedSellerRecords = attendanceRecords
    .filter((record) => record.userId === selectedSeller.employeeId && record.branchId === user.branchId)
    .sort((a, b) => b.checkInTime.localeCompare(a.checkInTime))
  const selectedSellerRecord = selectedSellerRecords[0]

  useEffect(() => {
    let cancelled = false
    setSellerEvidenceUrls({})
    setEvidenceMessage('')
    if (!selectedSellerRecord) return () => { cancelled = true }
    void Promise.all([
      resolveSalesSelfieUrl(selectedSellerRecord.selfieUrl),
      resolveSalesSelfieUrl(selectedSellerRecord.checkOutSelfieUrl),
    ]).then(([checkIn, checkOut]) => {
      if (!cancelled) setSellerEvidenceUrls({ checkIn, checkOut })
    })
    return () => { cancelled = true }
  }, [selectedSellerRecord?.id, selectedSellerRecord?.selfieUrl, selectedSellerRecord?.checkOutSelfieUrl])

  async function evidenceBlob(url: string) {
    const response = await fetch(url)
    if (!response.ok) throw new Error('Không tải được ảnh chấm công.')
    const blob = await response.blob()
    if (!blob.size || !blob.type.startsWith('image/')) throw new Error('Ảnh chấm công không hợp lệ.')
    return blob
  }

  async function evidencePng(url: string) {
    const blob = await evidenceBlob(url)
    if (blob.type === 'image/png') return blob
    const decoded = await decodeImageForCanvas(blob)
    try {
      const canvas = document.createElement('canvas')
      canvas.width = decoded.width
      canvas.height = decoded.height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Không thể xử lý ảnh trên thiết bị này.')
      context.drawImage(decoded.source, 0, 0)
      return await canvasToBlob(canvas, 'image/png')
    } finally {
      decoded.close()
    }
  }

  function copyEvidence(key: 'checkIn' | 'checkOut', url: string) {
    if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
      setEvidenceMessage('Trình duyệt chưa hỗ trợ sao chép ảnh. Hãy dùng Tải ảnh.')
      return
    }
    setEvidenceAction(key)
    setEvidenceMessage('')
    // Gọi clipboard.write ngay trong thao tác bấm; Safari mất quyền clipboard nếu chờ fetch trước.
    void navigator.clipboard.write([new ClipboardItem({ 'image/png': evidencePng(url) })])
      .then(() => setEvidenceMessage(`Đã sao chép ảnh ${key === 'checkIn' ? 'đầu ca' : 'cuối ca'}.`))
      .catch(() => setEvidenceMessage('Không sao chép được ảnh. Hãy dùng Tải ảnh hoặc cấp quyền clipboard.'))
      .finally(() => setEvidenceAction(null))
  }

  async function downloadEvidence(key: 'checkIn' | 'checkOut', url: string) {
    setEvidenceAction(key)
    setEvidenceMessage('')
    try {
      const blob = await evidenceBlob(url)
      const extension = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg'
      const name = `anh-${key === 'checkIn' ? 'dau' : 'cuoi'}-ca-${selectedDate}-${selectedSeller.employeeId || 'nhan-vien'}.${extension}`
      const result = await shareOrDownloadBlob(blob, name, { title: 'Ảnh chấm công', text: 'Trên iPhone, chọn “Lưu hình ảnh” hoặc “Lưu vào Tệp”.' })
      setEvidenceMessage(result === 'shared' ? 'Đã mở bảng lưu ảnh.' : 'Đã bắt đầu tải ảnh.')
    } catch (error) {
      setEvidenceMessage(error instanceof Error ? error.message : 'Không tải được ảnh chấm công.')
    } finally {
      setEvidenceAction(null)
    }
  }
  const sellerMenuProducts = useMemo(() => saleProducts.map((product) => ({
    product,
    inCart: cart[product.id] || 0,
  })), [cart, saleProducts])
  const filteredSellerMenuProducts = useMemo(() => {
    const search = normalizeName(productSearch)
    return sellerMenuProducts.filter(({ product }) => {
      const matchesSearch = !search || normalizeName(`${product.name} ${product.sku}`).includes(search)
      const family = productFamily(product.name)
      return matchesSearch && (productFilter === 'all' || family === productFilter)
    })
  }, [productFilter, productSearch, sellerMenuProducts])
  const todayReceipts = receipts.filter((receipt) => receipt.branchId === user.branchId && receipt.businessDate === selectedDate)
  const sellerReceipts = todayReceipts.filter((receipt) =>
    (receipt.sellerId && receipt.sellerId === selectedSeller.employeeId)
    || receipt.sellerKey === selectedSeller.key
    || normalizeName(receipt.sellerName) === normalizeName(selectedSeller.employeeName),
  )
  const visibleReceipts = canManageSales ? todayReceipts : sellerReceipts
  const stats = visibleReceipts.reduce((sum, receipt) => ({
    sold: sum.sold + receipt.totalQuantity,
    revenue: sum.revenue + receipt.totalAmount,
    receipts: sum.receipts + 1,
  }), { sold: 0, revenue: 0, receipts: 0 })
  const cartLines = useMemo(() => buildCartLines(cart), [cart])
  const bill = cartLines.reduce((sum, line) => ({
    quantity: sum.quantity + line.quantity,
    amount: sum.amount + line.total,
  }), { quantity: 0, amount: 0 })
  const discountPreview = useMemo(() => {
    try {
      const text = discountInput.trim().replace(',', '.')
      if (text && !/^\d+(\.\d{1,2})?$/.test(text)) throw new Error('Vui lòng nhập mức giảm hợp lệ.')
      return { ...calculateReceiptDiscount(bill.amount, discountType, discountType && text ? Number(text) : 0), error: '' }
    } catch (error) {
      return { ...calculateReceiptDiscount(bill.amount, null, 0), error: error instanceof Error ? error.message : 'Mức giảm không hợp lệ.' }
    }
  }, [bill.amount, discountType, discountInput])
  const currentCartHasItems = cartLines.length > 0
  const filteredVisibleReceipts = useMemo(() => {
    const search = normalizeName(receiptSearch)
    if (!search) return visibleReceipts
    return visibleReceipts.filter((receipt) => normalizeName([
      receipt.code,
      receipt.sellerName,
      ...receipt.lines.map((line) => line.productName),
    ].join(' ')).includes(search))
  }, [receiptSearch, visibleReceipts])
  const receiptsByDate = Array.from(
    filteredVisibleReceipts.slice().sort((a, b) => b.createdAt.localeCompare(a.createdAt)).reduce((map, receipt) => {
      const key = receipt.businessDate || receipt.createdAt.slice(0, 10)
      map.set(key, [...(map.get(key) || []), receipt])
      return map
    }, new Map<string, SalesReceipt[]>()).entries(),
  ).sort((a, b) => b[0].localeCompare(a[0]))

  function addProductToCart(productId: string, quantity = 1) {
    // Giỏ đổi nội dung = ý định mua mới → id idempotency cũ không còn đại diện
    // cho giỏ này nữa, phải cấp id mới ở lần thanh toán kế tiếp.
    pendingReceiptIdRef.current = ''
    setCart((current) => ({
      ...current,
      [productId]: Math.max(0, (current[productId] || 0) + quantity),
    }))
  }

  function setLineQuantity(productId: string, quantity: number) {
    pendingReceiptIdRef.current = ''
    if (quantity <= 0 && cartLines.length === 1) { setDiscountInput(''); setDiscountType(null) }
    setCart((current) => {
      const next = { ...current }
      if (quantity <= 0) delete next[productId]
      else next[productId] = Math.max(1, quantity)
      return next
    })
  }

  function changeDiscountType(type: ReceiptDiscountType | null) {
    if (type === discountType) return
    setDiscountType(type)
    changeDiscountInput('')
  }

  // Số tiền chỉ giữ chữ số: "10.000" phải là mười nghìn, không phải 10 đồng.
  function changeDiscountInput(value: string, type = discountType) {
    setDiscountInput(type === 'amount' ? value.replace(/\D/g, '') : value)
    pendingReceiptIdRef.current = ''
  }

  function clearCart() {
    setCart({})
    setDiscountInput('')
    setDiscountType(null)
    pendingReceiptIdRef.current = ''
  }

  // NV xóa hóa đơn của mình trong ngày; ca trưởng/quản lý/admin xóa mọi hóa đơn.
  function canDeleteReceipt(receipt: SalesReceipt) {
    if (canManageSales) return true
    const isOwn = receipt.createdBy === user.id || receipt.sellerId === user.id
    return isOwn && receipt.businessDate === today
  }

  async function handleDeleteReceipt(receipt: SalesReceipt) {
    if (!canDeleteReceipt(receipt)) return
    if (!window.confirm(`Xóa hóa đơn ${receipt.code} (${formatMoney(receipt.totalAmount)})? Doanh thu sẽ được trừ tương ứng.`)) return
    try {
      await deleteSalesReceipt(user, receipt)
      setReceipts((items) => items.filter((item) => item.id !== receipt.id))
      if (lastReceipt?.id === receipt.id) setLastReceipt(null)
      showFeedback(`Đã xóa hóa đơn ${receipt.code}.`, 'ok')
      await refresh()
    } catch (error) {
      showFeedback(error instanceof Error ? error.message : 'Không thể xóa hóa đơn.', 'err')
    }
  }

  async function checkout() {
    if (checkoutBusy) return
    if (!selectedSeller || !cartLines.length) {
      showFeedback('Hóa đơn chưa có món.', 'err')
      return
    }
    if (selectedDate !== today) {
      showFeedback('Chỉ tạo hóa đơn cho ngày hôm nay. Ngày cũ dùng để xem lại dữ liệu đã lưu.', 'err')
      return
    }
    if (discountPreview.error) {
      showFeedback(discountPreview.error, 'err')
      return
    }
    setCheckoutBusy(true)
    try {
      // Nhân viên KHÔNG thu tiền: hóa đơn chỉ gồm món + số lượng. Thành tiền hiển
      // thị tính từ giá cấu hình; server tự tra lại giá trong database khi lưu
      // (không tin giá client) nên đây chỉ là số tham khảo cho nhân viên soát.
      if (!pendingReceiptIdRef.current) pendingReceiptIdRef.current = createId()
      const receipt: SalesReceipt = {
        id: pendingReceiptIdRef.current,
        code: buildReceiptCode(selectedDate, todayReceipts.length + 1),
        branchId: user.branchId,
        businessDate: selectedDate,
        sellerKey: selectedSeller.key,
        sellerId: selectedSeller.employeeId,
        sellerName: selectedSeller.employeeName,
        totalQuantity: bill.quantity,
        totalAmount: discountPreview.totalAmount,
        subtotalAmount: discountPreview.subtotalAmount,
        discountType: discountPreview.discountType,
        discountValue: discountPreview.discountValue,
        discountAmount: discountPreview.discountAmount,
        lines: cartLines,
        createdAt: new Date().toISOString(),
        createdBy: user.id,
        createdByName: user.name,
      }
      const savedReceipt = await saveSalesReceipt(user, receipt)
      pendingReceiptIdRef.current = ''
      setReceipts((items) => dedupeReceipts([savedReceipt, ...items]).slice(0, 200))
      setLastReceipt(savedReceipt)
      clearCart()
      setMobileView('history')
      showFeedback(`Đã ghi nhận bán hàng ${savedReceipt.code} - ${formatMoney(savedReceipt.totalAmount)}.`, 'ok')
      await refresh()
    } catch (error) {
      showFeedback(error instanceof Error ? error.message : 'Không thể tạo hóa đơn.', 'err')
    } finally {
      setCheckoutBusy(false)
    }
  }

  if (loading) {
    return (
      <div className="page sales-page-v2 pos-page">
        <div className="section-card" style={{ padding: 32, textAlign: 'center', color: 'var(--muted)' }}>Đang tải quầy bán hàng...</div>
      </div>
    )
  }

  return (
    <div className={`page sales-page-v2 pos-page mobile-pos-${mobileView}`}>
      <div className="pos-mobile-viewbar">
        {mobileView === 'menu' ? (
          <button
            type="button"
            className="pos-mobile-icon-button pos-mobile-menu-button"
            aria-label="Mở menu điều hướng"
            onClick={(event) => {
              event.stopPropagation()
              document.querySelector<HTMLButtonElement>('.pos-workspace .mh-menu-toggle')?.click()
            }}
          >☰</button>
        ) : (
          <button type="button" className="pos-mobile-icon-button" aria-label="Quay lại trang bán hàng" onClick={() => setMobileView('menu')}>‹</button>
        )}
        <div>
          <strong>{mobileView === 'menu' ? 'MENU BÁN NHANH' : mobileView === 'bill' ? 'Hóa đơn mới' : 'Lịch sử hóa đơn'}</strong>
          <small>{mobileView === 'menu' ? branchName(user.branchId) : mobileView === 'bill' ? selectedSeller.employeeName : `${filteredVisibleReceipts.length} hóa đơn`}</small>
        </div>
        {mobileView === 'menu' ? (
          <button type="button" className="pos-mobile-icon-button" aria-label="Mở lịch sử hóa đơn" onClick={() => setMobileView('history')}>▤</button>
        ) : mobileView === 'bill' ? (
          <button type="button" className="pos-mobile-icon-button danger" aria-label="Xóa hóa đơn đang nhập" disabled={!cartLines.length || checkoutBusy} onClick={clearCart}>⌫</button>
        ) : <span className="pos-mobile-viewbar-spacer" />}
      </div>

      <div className="pos-topbar">
        <div>
          <span className="eyebrow dark">BÁN HÀNG</span>
          <h1>POS bán hàng PG</h1>
          <p>Chọn món, nhập số lượng và tạo hóa đơn nội bộ. Nhân viên bán trực tiếp theo menu đang hiển thị.</p>
        </div>
        <div className="pos-topbar-actions">
          <label className="pos-date-filter">Ngày
            <input type="date" disabled={checkoutBusy} value={selectedDate} onChange={(event) => { setSelectedDate(event.target.value); clearCart() }} />
          </label>
          <span className={shiftPillOpen ? 'sales-shift-pill open' : 'sales-shift-pill no-shift'}><i />{shiftPillLabel}</span>
          {canManageSales && onNavigate && (
            <button type="button" className="secondary-button sales-next-button" onClick={() => onNavigate('handover')}>
              Chốt tồn ca
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div className={`feedback-bar${feedbackType === 'ok' ? ' success' : ''}`}>
          {feedback}
          <button onClick={() => setFeedback('')}>×</button>
        </div>
      )}

      <div className="pos-summary-strip">
        <article><span>Đã bán</span><strong>{stats.sold}</strong><small>{formatMoney(stats.revenue)}</small></article>
        <article><span>Hóa đơn</span><strong>{stats.receipts}</strong><small>{formatDate(selectedDate)}</small></article>
        <article><span>Menu</span><strong>{saleProducts.length}</strong><small>món đang hiển thị</small></article>
        <article><span>Ca</span><strong>{activeAttendanceShift ? 'OK' : '-'}</strong><small>{activeAttendanceShift ? 'đã check-in' : 'chưa mở'}</small></article>
      </div>

      <div className="pos-layout">
        <section className="pos-menu-panel">
          <div className="pos-mobile-greeting">
            <span>Xin chào,</span>
            <strong>{user.name}</strong>
            <b>{filteredSellerMenuProducts.length} món</b>
          </div>
          {canManageSales && sellerOptions.length > 0 && (
            <div className="seller-tabs" aria-label="Chọn nhân viên bán">
              {sellerOptions.map((seller) => {
                const sold = todayReceipts
                  .filter((receipt) => (receipt.sellerId && receipt.sellerId === seller.employeeId) || receipt.sellerKey === seller.key)
                  .reduce((sum, receipt) => sum + receipt.totalQuantity, 0)
                return (
                  <button
                    key={seller.key}
                    disabled={checkoutBusy}
                    className={seller.key === selectedSeller.key ? 'active' : ''}
                    onClick={() => {
                      if (currentCartHasItems && !window.confirm('Đổi nhân viên sẽ xóa hóa đơn đang nhập. Tiếp tục?')) return
                      setSelectedSellerKey(seller.key)
                      clearCart()
                    }}
                  >
                    <strong>{seller.employeeName}</strong>
                    <small>Đã bán {sold} sản phẩm</small>
                  </button>
                )
              })}
            </div>
          )}

          <div className="seller-attendance-evidence" aria-label="Ảnh chấm công của nhân viên bán">
            <div className="seller-attendance-evidence-head">
              <div><span className="eyebrow dark">BẰNG CHỨNG CA</span><strong>{selectedSeller.employeeName}</strong></div>
              <small>{selectedSellerRecord ? 'Hôm nay' : 'Chưa có lượt chấm công'}</small>
            </div>
            <div className="seller-attendance-evidence-grid">
              <figure>
                {sellerEvidenceUrls.checkIn
                  ? <img src={sellerEvidenceUrls.checkIn} alt={`Ảnh đầu ca của ${selectedSeller.employeeName}`} />
                  : <div className="seller-attendance-evidence-empty">Chưa có ảnh</div>}
                <figcaption>Ảnh đầu ca</figcaption>
                {sellerEvidenceUrls.checkIn && <div className="seller-attendance-evidence-actions">
                  <button type="button" disabled={evidenceAction !== null} onClick={() => copyEvidence('checkIn', sellerEvidenceUrls.checkIn!)}>Sao chép</button>
                  <button type="button" disabled={evidenceAction !== null} onClick={() => void downloadEvidence('checkIn', sellerEvidenceUrls.checkIn!)}>Tải ảnh</button>
                </div>}
              </figure>
              <figure>
                {sellerEvidenceUrls.checkOut
                  ? <img src={sellerEvidenceUrls.checkOut} alt={`Ảnh cuối ca của ${selectedSeller.employeeName}`} />
                  : <div className="seller-attendance-evidence-empty">Chưa check-out</div>}
                <figcaption>Ảnh cuối ca</figcaption>
                {sellerEvidenceUrls.checkOut && <div className="seller-attendance-evidence-actions">
                  <button type="button" disabled={evidenceAction !== null} onClick={() => copyEvidence('checkOut', sellerEvidenceUrls.checkOut!)}>Sao chép</button>
                  <button type="button" disabled={evidenceAction !== null} onClick={() => void downloadEvidence('checkOut', sellerEvidenceUrls.checkOut!)}>Tải ảnh</button>
                </div>}
              </figure>
            </div>
            {evidenceMessage && <p className="seller-attendance-evidence-message" role="status">{evidenceMessage}</p>}
          </div>

          <div className="pos-panel-head">
            <div>
              <span className="eyebrow dark">MENU BÁN NHANH</span>
              <h2>{selectedSeller.employeeName}</h2>
            </div>
            <span className="count-pill">{sellerMenuProducts.length} món</span>
          </div>

          <div className="pos-product-tools">
            <label className="pos-product-search">
              <span aria-hidden="true">⌕</span>
              <input value={productSearch} onChange={(event) => setProductSearch(event.target.value)} placeholder="Tìm sản phẩm…" aria-label="Tìm sản phẩm" />
            </label>
            <select value={productFilter} onChange={(event) => setProductFilter(event.target.value as ProductFilter)} aria-label="Lọc nhóm sản phẩm">
              <option value="all">Tất cả</option>
              <option value="cake">Bánh</option>
              <option value="grilled">Nướng</option>
              <option value="roasted">Rang</option>
              <option value="other">Khác</option>
            </select>
          </div>

          <div className="pos-product-category-tabs" aria-label="Nhóm sản phẩm">
            {([
              ['all', '▦', 'Tất cả'],
              ['cake', '♨', 'Bánh'],
              ['grilled', '♨', 'Nướng'],
              ['roasted', '◇', 'Rang'],
              ['other', '•••', 'Khác'],
            ] as Array<[ProductFilter, string, string]>).map(([value, icon, label]) => (
              <button type="button" key={value} className={productFilter === value ? 'active' : ''} onClick={() => setProductFilter(value)}>
                <span aria-hidden="true">{icon}</span>{label}
              </button>
            ))}
          </div>

          <div className="pos-product-grid">
            {filteredSellerMenuProducts
              .slice()
              .sort((a, b) => a.product.name.localeCompare(b.product.name, 'vi'))
              .map(({ product, inCart }) => {
                const values = productSaleValues(product.id, 1)
                return (
                  <article key={product.id}>
                    <button
                      className="pos-product-main"
                      disabled={checkoutBusy}
                      onClick={() => addProductToCart(product.id, 1)}
                    >
                      <span>{shortProductName(product.name)}</span>
                      <strong>{formatMoney(values.price)}</strong>
                      {inCart > 0 && <b>{inCart}</b>}
                    </button>
                    <div className="pos-product-card-stepper" aria-label={`Số lượng ${shortProductName(product.name)}`}>
                      <button type="button" aria-label={`Giảm ${shortProductName(product.name)}`} disabled={checkoutBusy || inCart <= 0} onClick={() => setLineQuantity(product.id, inCart - 1)}>−</button>
                      <strong>{inCart}</strong>
                      <button type="button" aria-label={`Tăng ${shortProductName(product.name)}`} disabled={checkoutBusy} onClick={() => addProductToCart(product.id, 1)}>+</button>
                    </div>
                  </article>
                )
              })}
            {!filteredSellerMenuProducts.length && <p className="pos-product-empty">Không tìm thấy món phù hợp.</p>}
          </div>
        </section>

        <aside className="pos-bill-panel">
          <div className="bill-head">
            <div>
              <span>Hóa đơn mới</span>
              <strong>{selectedSeller.employeeName}</strong>
            </div>
            <button disabled={!cartLines.length || checkoutBusy} onClick={clearCart}>Xóa</button>
          </div>

          <div className="pos-mobile-bill-context">
            <div><span>Ngày bán</span><strong>{formatDate(selectedDate)}</strong></div>
            <span className={shiftPillOpen ? 'sales-shift-pill open' : 'sales-shift-pill no-shift'}><i />{shiftPillLabel}</span>
          </div>

          <div className="pos-mobile-bill-stats">
            <article><span>Đã bán</span><strong>{stats.sold}</strong><small>{formatMoney(stats.revenue)}</small></article>
            <article><span>Hóa đơn</span><strong>{stats.receipts}</strong><small>{formatDate(selectedDate)}</small></article>
            <article><span>Menu</span><strong>{saleProducts.length}</strong><small>món</small></article>
            <article><span>Check-in</span><strong>{activeAttendanceShift ? 'OK' : '-'}</strong><small>Ca hiện tại</small></article>
          </div>

          <div className="pos-customer-card">
            <span>Khách hàng</span>
            <strong>Khách lẻ</strong>
          </div>

          <div className="bill-mobile-list-head"><strong>Sản phẩm</strong><span>{bill.quantity} sản phẩm</span></div>

          <div className="bill-lines">
            {cartLines.map((line, index) => (
              <article key={line.productId}>
                <span className="bill-line-index">{index + 1}</span>
                <div>
                  <strong>{shortProductName(line.productName)}</strong>
                  <small>{formatMoney(line.unitPrice)} / sản phẩm</small>
                </div>
                <div className="bill-qty">
                  <button aria-label={`Giảm số lượng ${line.productName}`} disabled={checkoutBusy} onClick={() => setLineQuantity(line.productId, line.quantity - 1)}>−</button>
                  <b>{line.quantity}</b>
                  <button aria-label={`Tăng số lượng ${line.productName}`} disabled={checkoutBusy} onClick={() => setLineQuantity(line.productId, line.quantity + 1)}>+</button>
                </div>
                <span>{formatMoney(line.total)}</span>
                <button type="button" className="bill-line-remove" aria-label={`Xóa ${shortProductName(line.productName)}`} disabled={checkoutBusy} onClick={() => setLineQuantity(line.productId, 0)}>×</button>
              </article>
            ))}
            {!cartLines.length && (
              <p className="bill-empty">Chọn món từ menu để thêm vào hóa đơn.</p>
            )}
          </div>

          <section className="bill-discount" aria-labelledby="bill-discount-title">
            <h3 id="bill-discount-title">Khuyến mãi</h3>
            <div className="bill-discount-tabs" role="group" aria-label="Kiểu khuyến mãi">
              {([[null, 'Không'], ['percent', 'Theo %'], ['amount', 'Số tiền']] as Array<[ReceiptDiscountType | null, string]>).map(([type, label]) => (
                <button key={label} type="button" aria-pressed={discountType === type} disabled={checkoutBusy || !cartLines.length}
                  onClick={() => changeDiscountType(type)}>{label}</button>
              ))}
            </div>
            {discountType && <>
              <div className="bill-discount-input">
                <input id="bill-discount-value" type="text" inputMode={discountType === 'percent' ? 'decimal' : 'numeric'}
                  autoComplete="off" placeholder={discountType === 'percent' ? 'Nhập % giảm' : 'Nhập số tiền giảm'}
                  aria-label={discountType === 'percent' ? 'Phần trăm giảm' : 'Số tiền giảm'}
                  value={discountType === 'amount' && discountInput ? Number(discountInput).toLocaleString('vi-VN') : discountInput}
                  disabled={checkoutBusy || !cartLines.length}
                  aria-invalid={Boolean(discountPreview.error)} aria-describedby="bill-discount-help"
                  onChange={(event) => changeDiscountInput(event.target.value)} />
                <span aria-hidden="true">{discountType === 'percent' ? '%' : 'đ'}</span>
              </div>
              <div className="bill-discount-presets" role="group" aria-label="Mức giảm nhanh">
                {(discountType === 'percent' ? [5, 10, 15, 20] : [5000, 10000, 20000, 50000]).map((value) => (
                  <button key={value} type="button" aria-pressed={Number(discountInput) === value}
                    disabled={checkoutBusy || (discountType === 'amount' && value > bill.amount)}
                    onClick={() => changeDiscountInput(String(value))}>
                    {discountType === 'percent' ? `${value}%` : `${value / 1000}k`}
                  </button>
                ))}
              </div>
              <p id="bill-discount-help" className={discountPreview.error ? 'bill-discount-error' : ''} role={discountPreview.error ? 'alert' : undefined}>
                {discountPreview.error || (discountType === 'percent' ? 'Tính trên tổng tiền món, tối đa 100%.' : `Tối đa ${formatMoney(bill.amount)}.`)}
              </p>
            </>}
          </section>

          <div className="bill-total" aria-live="polite" aria-atomic="true">
            {discountPreview.discountAmount > 0 && <>
              <div className="bill-summary-row"><span>Tạm tính</span><b>{formatMoney(bill.amount)}</b></div>
              <div className="bill-summary-row discount"><span>Khuyến mãi{discountPreview.discountType === 'percent' ? ` (${discountPreview.discountValue}%)` : ''}</span><b>−{formatMoney(discountPreview.discountAmount)}</b></div>
            </>}
            <div className="bill-summary-final"><span>Tổng cộng</span><strong>{formatMoney(discountPreview.totalAmount)}</strong></div>
            <small>{bill.quantity} sản phẩm</small>
          </div>

          {/* Nhân viên KHÔNG thu tiền: đã bỏ hẳn ô nhập tiền + chọn phương thức
              thanh toán. Chỉ xác nhận món + số lượng, hệ thống tự tính doanh thu
              theo giá cấu hình trong database. */}
          <button className="checkout-button" disabled={!cartLines.length || checkoutBusy || Boolean(discountPreview.error)} onClick={() => void checkout()}>
            {checkoutBusy ? 'Đang lưu...' : 'Xác nhận bán hàng'}
          </button>

          <div className="receipt-history">
            <div className="receipt-history-head">
              <strong>{canManageSales ? 'Hóa đơn đã bán (cả chi nhánh)' : 'Hóa đơn của bạn'}</strong>
              <span>{visibleReceipts.length}</span>
            </div>
            <label className="receipt-history-search">
              <span aria-hidden="true">⌕</span>
              <input value={receiptSearch} onChange={(event) => setReceiptSearch(event.target.value)} placeholder="Tìm mã HĐ, sản phẩm…" aria-label="Tìm hóa đơn" />
            </label>
            {receiptsByDate.length ? receiptsByDate.map(([date, dayReceipts], index) => (
              <details className="receipt-history-day" key={date} open={index === 0}>
                <summary>
                  <span><strong>{formatDate(date)}</strong><small>{dayReceipts.length} hóa đơn</small></span>
                  <b>{formatMoney(dayReceipts.reduce((sum, receipt) => sum + receipt.totalAmount, 0))}</b>
                </summary>
                {dayReceipts.map((receipt) => (
                  <div className="receipt-history-row" key={receipt.id}>
                    <button className="receipt-history-view" onClick={() => setLastReceipt(receipt)}>
                      <span><strong>{receipt.code}</strong><small>{new Date(receipt.createdAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })} - {receipt.totalQuantity} sản phẩm{canManageSales ? ` - ${receipt.sellerName}` : ''}</small></span>
                      <b>{formatMoney(receipt.totalAmount)}</b>
                    </button>
                    {canDeleteReceipt(receipt) && (
                      <button className="receipt-history-delete" title="Xóa hóa đơn bấm nhầm" aria-label={`Xóa hóa đơn ${receipt.code}`} onClick={() => void handleDeleteReceipt(receipt)}>Xóa</button>
                    )}
                  </div>
                ))}
              </details>
            )) : <small className="receipt-empty">{receiptSearch ? 'Không tìm thấy hóa đơn phù hợp.' : 'Chưa có hóa đơn nào.'}</small>}
          </div>
        </aside>
      </div>

      {mobileView === 'menu' && (
        <div className="pos-mobile-cart-bar">
          <span aria-hidden="true">🛒</span>
          <div><strong>{bill.quantity} sản phẩm</strong><small>{formatMoney(discountPreview.totalAmount)}</small></div>
          <button type="button" onClick={() => setMobileView('bill')}>Xem hóa đơn ({bill.quantity})</button>
        </div>
      )}

      {lastReceipt && (
        <div className="receipt-modal-backdrop" onClick={(event) => { if (event.currentTarget === event.target) setLastReceipt(null) }}>
          <div className="receipt-modal">
            <button className="receipt-close" onClick={() => setLastReceipt(null)}>×</button>
            <div className="receipt-paper">
              <header>
                <strong>GUSTINO</strong>
                <span>Hóa đơn bán hàng</span>
                <b>{lastReceipt.code}</b>
              </header>
              <dl>
                <div><dt>Thời gian</dt><dd>{new Date(lastReceipt.createdAt).toLocaleString('vi-VN', { hour12: false })}</dd></div>
                <div><dt>Nhân viên</dt><dd>{lastReceipt.sellerName}</dd></div>
                <div><dt>Chi nhánh</dt><dd>{branchName(lastReceipt.branchId)}</dd></div>
              </dl>
              <section>
                {lastReceipt.lines.map((line) => (
                  <div key={line.productId}>
                    <span>{shortProductName(line.productName)} x {line.quantity}</span>
                    <b>{formatMoney(line.total)}</b>
                  </div>
                ))}
              </section>
              {Boolean(lastReceipt.discountAmount) && <div className="receipt-discount-summary">
                <div><span>Tạm tính</span><b>{formatMoney(lastReceipt.subtotalAmount ?? lastReceipt.totalAmount + (lastReceipt.discountAmount || 0))}</b></div>
                <div><span>Khuyến mãi{lastReceipt.discountType === 'percent' ? ` (${lastReceipt.discountValue}%)` : ''}</span><b>−{formatMoney(lastReceipt.discountAmount || 0)}</b></div>
              </div>}
              <footer>
                <span>Tổng cộng</span>
                <strong>{formatMoney(lastReceipt.totalAmount)}</strong>
              </footer>
              <p>Cảm ơn quý khách!</p>
            </div>
            <button type="button" className="receipt-print-button" onClick={printPosReceipt}>In hóa đơn</button>
          </div>
        </div>
      )}
    </div>
  )
}

function buildCartLines(cart: Record<string, number>): SalesReceiptLine[] {
  return Object.entries(cart).flatMap(([productId, quantity]) => {
    if (quantity <= 0) return []
    const product = productById(productId)
    const values = productSaleValues(productId, quantity)
    return [{
      productId,
      productName: product?.name || productId,
      quantity,
      unitPrice: productSaleValues(productId, 1).price,
      total: values.revenue,
    }]
  })
}

function buildReceiptCode(businessDate: string, sequence: number) {
  const date = `${businessDate.slice(8, 10)}${businessDate.slice(5, 7)}`
  return `HD${date}-${String(sequence).padStart(3, '0')}`
}

function dedupeReceipts(receipts: SalesReceipt[]) {
  const map = new Map<string, SalesReceipt>()
  receipts.forEach((receipt) => map.set(receipt.id, receipt))
  return Array.from(map.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

function shortProductName(value: string) {
  return value.trim()
}

function productFamily(value: string): Exclude<ProductFilter, 'all'> {
  const normalized = normalizeName(value)
  if (normalized.includes('banh')) return 'cake'
  if (normalized.includes('nuong')) return 'grilled'
  if (normalized.includes('rang')) return 'roasted'
  return 'other'
}

function formatMoney(value: number) {
  return `${Math.round(value).toLocaleString('vi-VN')} đ`
}

function formatDate(value: string) {
  const [year, month, day] = value.split('-')
  return day && month && year ? `${day}/${month}/${year}` : value
}

function printPosReceipt() {
  document.body.classList.add('printing-pos-receipt')
  const cleanup = () => document.body.classList.remove('printing-pos-receipt')
  window.addEventListener('afterprint', cleanup, { once: true })
  window.print()
  window.setTimeout(cleanup, 1000)
}

function normalizeName(value: string) {
  return value.trim().toLocaleLowerCase('vi').normalize('NFD').replace(/\p{Diacritic}/gu, '')
}

async function resolveSalesSelfieUrl(value?: string) {
  if (!value) return ''
  if (/^https?:\/\//i.test(value) || value.startsWith('/')) return value
  if (!supabase) return value
  const marker = '/attendance-selfies/'
  let storagePath = value
  try {
    const parsed = new URL(value, window.location.origin)
    const markerIndex = parsed.pathname.indexOf(marker)
    if (markerIndex >= 0) storagePath = parsed.pathname.slice(markerIndex + marker.length)
  } catch {
    storagePath = value.replace(/^attendance-selfies\//, '')
  }
  const signed = await supabase.storage.from('attendance-selfies').createSignedUrl(storagePath, 60 * 60 * 24)
  return signed.data?.signedUrl || supabase.storage.from('attendance-selfies').getPublicUrl(storagePath).data.publicUrl || value
}
