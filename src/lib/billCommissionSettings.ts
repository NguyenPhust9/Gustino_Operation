import { apiJson } from './core'
import { shouldUseLanApi, supabase } from './supabase'
import { setBillPolicies, validateBillPolicy, summarizeBillCommissions, type BillCommission, type BillPolicy } from './billCommission'
import { kpiSettingsScope } from './kpiSettings'
import type { AppUser } from '../types'

export const BILL_SETUP_MESSAGE = 'Chưa bật chính sách hoa hồng bill trên máy chủ. Chưa thể tính hoa hồng; hãy liên hệ quản trị để cập nhật hệ thống.'
let state = { scope: '', loaded: false, available: false, error: '', revision: 0 }
let rows: BillPolicy[] = []
let generation = 0
let lastRead = 0
let pending: Promise<void> | null = null
const listeners = new Set<() => void>()
export const getBillSettingsSnapshot = () => state
export const subscribeBillSettings = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn) } }
function publish(patch: Partial<typeof state>) { state = { ...state, ...patch }; listeners.forEach((fn) => fn()) }
export function clearBillSettings() {
  generation++; pending = null; lastRead = 0; rows = []; setBillPolicies([])
  publish({ scope: '', loaded: false, available: false, error: '', revision: state.revision + 1 })
}
function apply(next: BillPolicy[]) {
  next.forEach(validateBillPolicy)
  const keys = next.map((row) => `${row.branchId}|${row.month}`)
  if (new Set(keys).size !== keys.length) throw new Error('Chính sách hoa hồng bị trùng tháng và chi nhánh.')
  next.sort((a, b) => `${a.branchId}|${a.month}`.localeCompare(`${b.branchId}|${b.month}`))
  const changed = JSON.stringify(rows) !== JSON.stringify(next)
  rows = next; setBillPolicies(rows)
  publish({ loaded: true, available: true, error: '', revision: state.revision + Number(changed) })
}
const fromRow = (row: Record<string, unknown>): BillPolicy => ({ branchId: String(row.branch_id), month: String(row.month), dailyTarget: Number(row.daily_target) })
export async function refreshBillSettings(user: AppUser, force = false): Promise<void> {
  const scope = kpiSettingsScope(user)
  if (state.scope !== scope) { clearBillSettings(); publish({ scope }) }
  if (pending) return pending
  if (!force && state.loaded && Date.now() - lastRead < 60000) return
  const version = generation
  const request = (async () => {
    try {
      let next: BillPolicy[]
      if (shouldUseLanApi(user)) next = await apiJson<BillPolicy[]>('/branch-bill-policies', { signal: AbortSignal.timeout(12000) }, { user })
      else {
        const { data, error } = await supabase!.from('branch_bill_policies').select('branch_id,month,daily_target').abortSignal(AbortSignal.timeout(12000))
        if (version !== generation) return
        if (error?.code === '42P01' || error?.code === 'PGRST205') {
          rows = []; setBillPolicies([])
          publish({ loaded: true, available: false, error: BILL_SETUP_MESSAGE, revision: state.revision + 1 })
          lastRead = Date.now(); return
        }
        if (error) throw new Error(error.message)
        next = (data || []).map(fromRow)
      }
      if (version !== generation) return
      if (!Array.isArray(next)) throw new Error('Dữ liệu chính sách hoa hồng không hợp lệ.')
      apply(next); lastRead = Date.now()
    } catch (error) {
      if (version === generation) publish({ error: error instanceof Error ? error.message : 'Không thể tải chính sách hoa hồng.' })
    }
  })()
  pending = request
  try { await request } finally { if (pending === request) pending = null }
}
export async function saveBillPolicy(user: AppUser, policy: BillPolicy) {
  if (user.role !== 'admin') throw new Error('Chỉ Admin được cài đặt hoa hồng bill.')
  validateBillPolicy(policy)
  if (state.scope !== kpiSettingsScope(user) || !state.loaded || !state.available) throw new Error(BILL_SETUP_MESSAGE)
  const scope = state.scope
  let saved: BillPolicy
  if (shouldUseLanApi(user)) saved = await apiJson('/branch-bill-policies', { method: 'PUT', body: JSON.stringify(policy) }, { user })
  else {
    const { data, error } = await supabase!.rpc('save_branch_bill_policy', { p_branch_id: policy.branchId, p_month: policy.month, p_daily_target: policy.dailyTarget })
    if (error) throw new Error(error.code === 'PGRST202' ? BILL_SETUP_MESSAGE : error.message)
    if (!data?.[0]) throw new Error('Máy chủ chưa xác nhận lưu chính sách.')
    saved = fromRow(data[0])
  }
  validateBillPolicy(saved)
  if (saved.branchId !== policy.branchId || saved.month !== policy.month) throw new Error('Chính sách trả về không khớp.')
  if (scope === state.scope) {
    generation++; pending = null
    apply([...rows.filter((row) => row.branchId !== saved.branchId || row.month !== saved.month), saved]); lastRead = 0
  }
  return saved
}
export async function fetchMyBillReward(user: AppUser, from: string, to: string) {
  let bills: BillCommission[]
  if (shouldUseLanApi(user)) bills = await apiJson('/my-bill-commissions?' + new URLSearchParams({ from, to }), {}, { user })
  else {
    const { data, error } = await supabase!.rpc('my_bill_commissions', { p_from: from, p_to: to })
    if (error) throw new Error(error.code === 'PGRST202' ? BILL_SETUP_MESSAGE : error.message)
    bills = (data || []).map((row: Record<string, unknown>) => ({ id: String(row.id), branchId: String(row.branch_id),
      businessDate: String(row.business_date), totalAmount: Number(row.total_amount), commission: Number(row.commission),
      qualified: row.qualified === true, target: 0, branchRevenue: 0 }))
  }
  return { ...summarizeBillCommissions(bills), bills }
}
