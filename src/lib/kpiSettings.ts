import { apiJson } from './core'
import { shouldUseLanApi, supabase } from './supabase'
import { setConfiguredPositionKpis, type PositionKpiFormula } from './commission'
import type { AppUser } from '../types'

export const KPI_POSITIONS = ['pg_part_time', 'pg_full_time', 'shift_leader'] as const
export const KPI_SETUP_MESSAGE = 'Chưa bật lưu cấu hình KPI trên máy chủ. Vui lòng liên hệ người quản trị hệ thống.'
type Snapshot = { scope: string; loaded: boolean; available: boolean; error: string; revision: number }
let snapshot: Snapshot = { scope: '', loaded: false, available: false, error: '', revision: 0 }
let rows: PositionKpiFormula[] = []
let generation = 0
let lastRead = 0
let pending: Promise<void> | null = null
const listeners = new Set<() => void>()
export const getKpiSettingsSnapshot = () => snapshot
export const subscribeKpiSettings = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener) } }
export const kpiSettingsScope = (user: AppUser) => `${user.id}:${user.role}:${shouldUseLanApi(user) ? user.authToken || 'lan' : 'cloud'}`
const publish = (patch: Partial<Snapshot>) => {
  snapshot = { ...snapshot, ...patch }
  listeners.forEach((listener) => listener())
}

export function clearKpiSettings() {
  generation += 1
  pending = null
  lastRead = 0
  rows = []
  setConfiguredPositionKpis([])
  publish({ scope: '', loaded: false, available: false, error: '', revision: snapshot.revision + 1 })
}

function applyRows(next: PositionKpiFormula[]) {
  next.sort((a, b) => `${a.branchId}:${a.position}`.localeCompare(`${b.branchId}:${b.position}`))
  const changed = JSON.stringify(next) !== JSON.stringify(rows)
  rows = next
  setConfiguredPositionKpis(rows)
  publish({ loaded: true, available: true, error: '', revision: snapshot.revision + (changed ? 1 : 0) })
}

export function validatePositionKpis(branchId: string, targets: PositionKpiFormula[]) {
  if (!branchId || targets.length !== 3 || new Set(targets.map((row) => row.position)).size !== 3) {
    throw new Error('Cần đủ ba vị trí KPI cho chi nhánh.')
  }
  for (const row of targets) {
    if (row.branchId !== branchId || !KPI_POSITIONS.includes(row.position)) throw new Error('Vị trí hoặc chi nhánh không hợp lệ.')
    for (const amount of [row.weekdayTarget, row.weekendTarget, row.monthlyTarget]) {
      if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Chỉ tiêu KPI phải là số nguyên dương (VNĐ).')
    }
  }
}

function fromRow(row: Record<string, unknown>): PositionKpiFormula {
  return { branchId: String(row.branch_id), position: row.position_key as PositionKpiFormula['position'],
    weekdayTarget: Number(row.weekday_target), weekendTarget: Number(row.weekend_target), monthlyTarget: Number(row.monthly_target) }
}

export async function refreshKpiSettings(user: AppUser, force = false): Promise<void> {
  const scope = kpiSettingsScope(user)
  if (snapshot.scope !== scope) {
    generation += 1
    pending = null
    lastRead = 0
    rows = []
    setConfiguredPositionKpis([])
    publish({ scope, loaded: false, available: false, error: '', revision: snapshot.revision + 1 })
  }
  if (pending) return pending
  if (!force && snapshot.loaded && Date.now() - lastRead < 60000) return
  const version = generation
  const request = (async () => {
    try {
      let next: PositionKpiFormula[]
      if (shouldUseLanApi(user)) {
        next = await apiJson<PositionKpiFormula[]>('/position-kpi-targets', { signal: AbortSignal.timeout(12000) }, { user })
      } else {
        const { data, error } = await supabase!.from('position_kpi_targets').select('branch_id,position_key,weekday_target,weekend_target,monthly_target').abortSignal(AbortSignal.timeout(12000))
        if (version !== generation) return
        // Only an absent table means this feature has not been deployed yet.
        if (error?.code === '42P01' || error?.code === 'PGRST205') {
          rows = []
          setConfiguredPositionKpis([])
          publish({ loaded: true, available: false, error: '', revision: snapshot.revision + (snapshot.available ? 1 : 0) })
          lastRead = Date.now()
          return
        }
        if (error) throw error
        next = (data || []).map(fromRow)
      }
      if (version !== generation) return
      // Reject malformed server data rather than using invalid values in payroll.
      if (!Array.isArray(next)) throw new Error('Dữ liệu KPI không hợp lệ.')
      const branches = new Set(next.map((row) => row.branchId))
      for (const branchId of branches) validatePositionKpis(branchId, next.filter((row) => row.branchId === branchId))
      applyRows(next)
      lastRead = Date.now()
    } catch (error) {
      if (version === generation) publish({ error: error instanceof Error ? error.message : 'Không thể tải cấu hình KPI. Vui lòng thử lại.' })
    }
  })()
  pending = request
  try { await request } finally { if (pending === request) pending = null }
}

export async function savePositionKpis(user: AppUser, branchId: string, targets: PositionKpiFormula[]) {
  if (user.role !== 'admin') throw new Error('Chỉ Admin được cài đặt KPI.')
  validatePositionKpis(branchId, targets)
  if (snapshot.scope !== kpiSettingsScope(user) || !snapshot.loaded || !snapshot.available) throw new Error(KPI_SETUP_MESSAGE)
  const scope = snapshot.scope
  let saved: PositionKpiFormula[]
  if (shouldUseLanApi(user)) {
    saved = await apiJson<PositionKpiFormula[]>('/position-kpi-targets', { method: 'PUT', body: JSON.stringify({ branchId, targets }) }, { user })
  } else {
    const { data, error } = await supabase!.rpc('save_position_kpi_targets', { p_branch_id: branchId, p_targets: targets })
    if (error) throw new Error(error.code === 'PGRST202' ? KPI_SETUP_MESSAGE : error.message)
    saved = (data || []).map(fromRow)
  }
  validatePositionKpis(branchId, saved)
  if (snapshot.scope === scope) {
    generation += 1 // Discard reads started before this write.
    pending = null
    applyRows([...rows.filter((row) => row.branchId !== branchId), ...saved])
    lastRead = 0
  }
  return saved
}
