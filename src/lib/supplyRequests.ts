import { shouldUseLanApi, supabase } from './supabase'
import type { AppUser } from '../types'

export type SupplyRequestStatus = 'pending' | 'acknowledged' | 'fulfilled' | 'cancelled'
export type SupplyDeliveryPeriod = 'morning' | 'noon' | 'afternoon'

export interface SupplyRequestDelivery {
  requestedDeliveryDate: string
  requestedDeliveryPeriod: SupplyDeliveryPeriod
}

export interface SupplyRequest {
  id: string
  /** DDMMYYYY-NNN, máy chủ cấp; các món đặt cùng lần dùng chung. */
  orderCode?: string
  branchId: string
  productName: string
  quantity: number
  unit: string
  note: string
  requestedDeliveryDate?: string
  requestedDeliveryPeriod?: SupplyDeliveryPeriod
  requestedBy?: string
  requestedByName: string
  status: SupplyRequestStatus
  createdAt: string
  updatedAt?: string
}

function authHeaders(user: AppUser) {
  return {
    'Content-Type': 'application/json',
    ...(user.authToken ? { Authorization: `Bearer ${user.authToken}` } : {}),
    'X-User-Id': user.id,
    'X-User-Role': user.role,
    'X-User-Branch': user.branchId,
    'X-User-Branches': (user.branchIds || [user.branchId]).join(','),
  }
}

async function supplyApi<T>(user: AppUser, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/supply-requests${path}`, {
    ...init,
    headers: { ...authHeaders(user), ...(init?.headers || {}) },
  })
  const contentType = response.headers.get('content-type') || ''
  if (!contentType.includes('application/json')) {
    throw new Error('May chu dat bep chua hoat dong. Hay khoi dong lai ung dung.')
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new Error(payload?.error || 'Không thể xử lý yêu cầu đặt bếp.')
  }
  return response.json() as Promise<T>
}

function mapSupplyRequest(row: any): SupplyRequest {
  return {
    id: row.id,
    orderCode: row.order_code ?? row.orderCode ?? undefined,
    branchId: row.branch_id ?? row.branchId,
    productName: row.product_name ?? row.productName,
    quantity: Number(row.quantity),
    unit: row.unit,
    note: row.note || '',
    requestedDeliveryDate: row.requested_delivery_date ?? row.requestedDeliveryDate ?? undefined,
    requestedDeliveryPeriod: row.requested_delivery_period ?? row.requestedDeliveryPeriod ?? undefined,
    requestedBy: row.requested_by ?? row.requestedBy,
    requestedByName: row.requested_by_name ?? row.requestedByName,
    status: row.status,
    createdAt: row.created_at ?? row.createdAt,
    updatedAt: row.updated_at ?? row.updatedAt,
  }
}

const SUPPLY_REQUEST_PAGE_SIZE = 500

async function fetchAllSupplyRequestRows(
  loadPage: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: any }>,
): Promise<any[]> {
  const rows: any[] = []
  for (let from = 0; ; from += SUPPLY_REQUEST_PAGE_SIZE) {
    const { data, error } = await loadPage(from, from + SUPPLY_REQUEST_PAGE_SIZE - 1)
    if (error) throw new Error(error.message)
    const page = data || []
    rows.push(...page)
    if (page.length < SUPPLY_REQUEST_PAGE_SIZE) return rows
  }
}

export async function createSupplyRequest(
  user: AppUser,
  data: { productName: string; quantity: number; unit: string; note: string } & SupplyRequestDelivery,
) {
  if (shouldUseLanApi(user)) {
    await supplyApi<SupplyRequest>(user, '', {
      method: 'POST',
      body: JSON.stringify({
        branchId: user.branchId,
        productName: data.productName,
        quantity: data.quantity,
        unit: data.unit,
        note: data.note,
        requestedDeliveryDate: data.requestedDeliveryDate,
        requestedDeliveryPeriod: data.requestedDeliveryPeriod,
        requestedByName: user.name,
      }),
    })
    return
  }
  const { error } = await supabase!.from('supply_requests').insert({
    branch_id: user.branchId,
    product_name: data.productName,
    quantity: data.quantity,
    unit: data.unit,
    note: data.note,
    requested_delivery_date: data.requestedDeliveryDate,
    requested_delivery_period: data.requestedDeliveryPeriod,
    requested_by: user.id,
    requested_by_name: user.name,
    status: 'pending',
  })
  if (error) throw new Error(error.message)
}
export interface BranchSupplyOrder extends SupplyRequestDelivery {
  branchId: string
  lines: Array<{ productName: string; quantity: number; unit: string; note: string }>
}

export async function createSupplyRequests(
  user: AppUser,
  lines: BranchSupplyOrder['lines'],
  delivery: SupplyRequestDelivery,
) {
  await createBranchSupplyOrders(user, [{ ...delivery, branchId: user.branchId, lines }])
}

/** Gửi đơn của một hoặc nhiều chi nhánh, mỗi chi nhánh có món và lịch nhận riêng. */
export async function createBranchSupplyOrders(user: AppUser, orders: BranchSupplyOrder[]) {
  const validOrders = orders
    .map((order) => ({ ...order, lines: order.lines.filter((line) => line.productName.trim() && Number(line.quantity) > 0) }))
    .filter((order) => order.lines.length)
  if (!validOrders.length) throw new Error('Chưa có món hợp lệ để gửi bếp.')
  if (shouldUseLanApi(user)) {
    for (const order of validOrders) {
      await supplyApi<SupplyRequest[]>(user, '', {
        method: 'POST',
        body: JSON.stringify({
          branchId: order.branchId,
          requestedByName: user.name,
          requestedDeliveryDate: order.requestedDeliveryDate,
          requestedDeliveryPeriod: order.requestedDeliveryPeriod,
          items: order.lines,
        }),
      })
    }
    return
  }
  // Một lệnh ghi duy nhất cho mọi chi nhánh: hoặc gửi được hết, hoặc không gửi đơn nào.
  const { error } = await supabase!.from('supply_requests').insert(validOrders.flatMap(({ branchId, lines, ...delivery }) => lines.map((line) => ({
    branch_id: branchId,
    product_name: line.productName,
    quantity: line.quantity,
    unit: line.unit,
    note: line.note,
    requested_delivery_date: delivery.requestedDeliveryDate,
    requested_delivery_period: delivery.requestedDeliveryPeriod,
    requested_by: user.id,
    requested_by_name: user.name,
    status: 'pending',
  }))))
  if (error) throw new Error(error.message)
}
/** `'all'`: mọi chi nhánh mà quyền trên máy chủ cho phép (trang bếp). */
export async function fetchSupplyRequests(user: AppUser, branchIds: string[] | 'all', options: { activeOnly?: boolean } = {}): Promise<SupplyRequest[]> {
  const authorizedBranchIds = branchIds === 'all' ? null : Array.from(new Set(branchIds.filter(Boolean)))
  if (authorizedBranchIds && !authorizedBranchIds.length) return []
  if (shouldUseLanApi(user)) {
    const params = new URLSearchParams()
    params.set('branchIds', authorizedBranchIds ? authorizedBranchIds.join(',') : 'all')
    const rows = await supplyApi<SupplyRequest[]>(user, `?${params.toString()}`)
    return options.activeOnly ? rows.filter((row) => row.status === 'pending' || row.status === 'acknowledged') : rows
  }
  const rows = await fetchAllSupplyRequestRows((from, to) => {
    let query = supabase!
    .from('supply_requests')
    .select('*')
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .range(from, to)
    if (authorizedBranchIds) query = query.in('branch_id', authorizedBranchIds)
    if (options.activeOnly) query = query.in('status', ['pending', 'acknowledged'])
    return query
  })
  return rows.map(mapSupplyRequest)
}

export async function updateSupplyRequestStatus(
  user: AppUser,
  requestId: string,
  status: SupplyRequestStatus,
): Promise<void> {
  if (shouldUseLanApi(user)) {
    await supplyApi<SupplyRequest>(user, `/${requestId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    })
    return
  }
  const { error } = await supabase!
    .from('supply_requests')
    .update({ status, updated_at: new Date().toISOString() })
    .eq('id', requestId)
  if (error) throw new Error(error.message)
}

/** Đổi trạng thái cả phiếu đặt: một lệnh duy nhất nên không có chuyện nửa phiếu được, nửa phiếu lỗi. */
export async function updateSupplyRequestsStatus(
  user: AppUser,
  requestIds: string[],
  status: SupplyRequestStatus,
): Promise<void> {
  if (!requestIds.length) return
  if (requestIds.length === 1 || shouldUseLanApi(user)) {
    for (const id of requestIds) await updateSupplyRequestStatus(user, id, status)
    return
  }
  const { error } = await supabase!
    .from('supply_requests')
    .update({ status, updated_at: new Date().toISOString() })
    .in('id', requestIds)
  if (error) throw new Error(error.message)
}

export function canCancelSupplyRequest(request: Pick<SupplyRequest, 'status'>) {
  return request.status === 'pending' || request.status === 'acknowledged'
}

/** Hủy các món bếp chưa gửi. Trả về số món hủy được: món bếp vừa gửi xong thì giữ nguyên. */
export async function cancelSupplyRequests(user: AppUser, requestIds: string[]): Promise<number> {
  if (!requestIds.length) return 0
  if (shouldUseLanApi(user)) {
    for (const id of requestIds) await updateSupplyRequestStatus(user, id, 'cancelled')
    return requestIds.length
  }
  const { data, error } = await supabase!
    .from('supply_requests')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .in('id', requestIds)
    .in('status', ['pending', 'acknowledged'])
    .select('id')
  if (error) throw new Error(error.message)
  return (data || []).length
}

export function supplyRequestCode(request: Pick<SupplyRequest, 'id' | 'orderCode'>) {
  return request.orderCode || `ĐH-${request.id.replace(/-/g, '').slice(0, 6).toUpperCase()}`
}

export interface SupplyOrder {
  key: string
  code: string
  branchId: string
  requestedByName: string
  createdAt: string
  requestedDeliveryDate?: string
  requestedDeliveryPeriod?: SupplyDeliveryPeriod
  items: SupplyRequest[]
}

/**
 * Gộp các món của CÙNG MỘT LẦN ĐẶT thành một phiếu. Mỗi món là một dòng riêng trong
 * `supply_requests`, nhưng các món gửi cùng lúc được ghi bằng một lệnh nên trùng tuyệt
 * đối `createdAt`. Món bị ca trưởng dời lịch nhận thì tách phiếu.
 */
export function groupSupplyOrders(requests: SupplyRequest[]): SupplyOrder[] {
  const orders = new Map<string, SupplyOrder>()
  requests.forEach((request) => {
    const key = [
      request.branchId, request.requestedBy || request.requestedByName, request.createdAt,
      request.requestedDeliveryDate || '', request.requestedDeliveryPeriod || '',
    ].join('|')
    const order = orders.get(key)
    if (order) order.items.push(request)
    else orders.set(key, {
      key,
      code: supplyRequestCode(request),
      branchId: request.branchId,
      requestedByName: request.requestedByName,
      createdAt: request.createdAt,
      requestedDeliveryDate: request.requestedDeliveryDate,
      requestedDeliveryPeriod: request.requestedDeliveryPeriod,
      items: [request],
    })
  })
  return Array.from(orders.values())
}

const DELIVERY_PERIOD_ORDER: Record<SupplyDeliveryPeriod, number> = { morning: 0, noon: 1, afternoon: 2 }

/** Cần giao sớm nhất lên trước; cùng lịch thì ai đặt trước làm trước; chưa hẹn ngày xuống cuối. */
export function compareSupplyOrdersByDelivery(a: SupplyOrder, b: SupplyOrder) {
  return (a.requestedDeliveryDate || '9999').localeCompare(b.requestedDeliveryDate || '9999')
    || (a.requestedDeliveryPeriod ? DELIVERY_PERIOD_ORDER[a.requestedDeliveryPeriod] : 3)
      - (b.requestedDeliveryPeriod ? DELIVERY_PERIOD_ORDER[b.requestedDeliveryPeriod] : 3)
    || a.createdAt.localeCompare(b.createdAt)
}

export async function acknowledgeSupplyRequest(user: AppUser, requestId: string): Promise<void> {
  await updateSupplyRequestStatus(user, requestId, 'acknowledged')
}

export async function updateSupplyRequest(
  user: AppUser,
  requestId: string,
  patch: Partial<Pick<SupplyRequest, 'productName' | 'quantity' | 'unit' | 'note' | 'requestedDeliveryDate' | 'requestedDeliveryPeriod' | 'status'>>,
): Promise<void> {
  if (shouldUseLanApi(user)) {
    await supplyApi<SupplyRequest>(user, `/${requestId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    })
    return
  }
  const row: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (patch.productName !== undefined) row.product_name = patch.productName
  if (patch.quantity !== undefined) row.quantity = patch.quantity
  if (patch.unit !== undefined) row.unit = patch.unit
  if (patch.note !== undefined) row.note = patch.note
  if (patch.requestedDeliveryDate !== undefined) row.requested_delivery_date = patch.requestedDeliveryDate || null
  if (patch.requestedDeliveryPeriod !== undefined) row.requested_delivery_period = patch.requestedDeliveryPeriod || null
  if (patch.status !== undefined) row.status = patch.status
  const { error } = await supabase!
    .from('supply_requests')
    .update(row)
    .eq('id', requestId)
  if (error) throw new Error(error.message)
}

export function supplyDeliveryPeriodLabel(period?: SupplyDeliveryPeriod) {
  return period === 'morning' ? 'Buổi sáng'
    : period === 'noon' ? 'Buổi trưa'
      : period === 'afternoon' ? 'Buổi chiều'
        : 'Chưa chọn buổi'
}

export function formatSupplyRequestDelivery(request: Pick<SupplyRequest, 'requestedDeliveryDate' | 'requestedDeliveryPeriod'>) {
  if (!request.requestedDeliveryDate) return 'Chưa chọn ngày nhận'
  const [year, month, day] = request.requestedDeliveryDate.split('-')
  const dateLabel = day ? `${day}/${month}/${year}` : request.requestedDeliveryDate
  return `${dateLabel} · ${supplyDeliveryPeriodLabel(request.requestedDeliveryPeriod)}`
}

export async function deleteSupplyRequest(user: AppUser, requestId: string): Promise<void> {
  if (shouldUseLanApi(user)) {
    await supplyApi<{ ok: true }>(user, `/${requestId}`, { method: 'DELETE' })
    return
  }
  const { error } = await supabase!
    .from('supply_requests')
    .delete()
    .eq('id', requestId)
  if (error) throw new Error(error.message)
}
