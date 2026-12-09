import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { clearKpiSettings, getKpiSettingsSnapshot, kpiSettingsScope, refreshKpiSettings, subscribeKpiSettings } from '../lib/kpiSettings'
import type { AppUser } from '../types'
import { clearBillSettings, getBillSettingsSnapshot, refreshBillSettings, subscribeBillSettings } from '../lib/billCommissionSettings'

export function useKpiSettingsRevision() {
  const position = useSyncExternalStore(subscribeKpiSettings, getKpiSettingsSnapshot).revision
  const bill = useSyncExternalStore(subscribeBillSettings, getBillSettingsSnapshot).revision
  return `${position}:${bill}`
}

export function KpiConfigurationBoundary({ user, required, children }: { user: AppUser; required: boolean; children: ReactNode }) {
  const scope = kpiSettingsScope(user)
  useEffect(() => {
    const refresh = () => { if (!document.hidden) { void refreshKpiSettings(user); void refreshBillSettings(user) } }
    refresh()
    const timer = window.setInterval(refresh, 60000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', refresh)
      clearKpiSettings()
      clearBillSettings()
    }
  }, [scope])
  return required ? <KpiFeatureBoundary user={user}>{children}</KpiFeatureBoundary> : children
}

// Only calculations/exports that need KPI configuration should be unavailable.
// Keep synchronization in the app wrapper so switching tabs does not clear it.
export function KpiFeatureBoundary({ user, children }: { user: AppUser; children: ReactNode }) {
  const state = useSyncExternalStore(subscribeKpiSettings, getKpiSettingsSnapshot)
  const bill = useSyncExternalStore(subscribeBillSettings, getBillSettingsSnapshot)
  const scope = kpiSettingsScope(user)
  const retry = () => { void refreshKpiSettings(user, true); void refreshBillSettings(user, true) }
  const waiting = state.scope !== scope || !state.loaded || bill.scope !== scope || !bill.loaded || !bill.available
  if (waiting) return <section className="section-card" aria-live="polite">
    <p>{state.error || bill.error || 'Đang tải cấu hình KPI…'}</p>
    {(state.error || bill.error) && <button type="button" className="secondary-button" onClick={retry}>Thử lại</button>}
  </section>
  return <>
    {bill.error && <div role="alert" className="section-card"><p>{bill.error}</p>
      <button type="button" className="secondary-button" onClick={retry}>Thử lại</button></div>}
    {state.error && <div role="alert" className="section-card">
      <p>Chưa đồng bộ được KPI mới nhất. Số liệu đang dùng cấu hình đã tải trước đó.</p>
      <button type="button" className="secondary-button" onClick={() => void refreshKpiSettings(user, true)}>Thử lại</button>
    </div>}
    {children}
  </>
}
