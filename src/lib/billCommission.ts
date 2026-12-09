/** Bill commission uses POS totals, once per receipt, after the entire branch day qualifies. */
export interface BillPolicy { branchId: string; month: string; dailyTarget: number }
export interface CommissionBill {
  id: string; branchId: string; businessDate: string; sellerId?: string; sellerName?: string
  totalAmount: number; totalQuantity?: number
}
export const BILL_COMMISSION_START = '2026-12-01'
export const DECEMBER_BILL_POLICIES: BillPolicy[] = [
  { branchId: 'lotte-2310', month: '2026-12', dailyTarget: 2000000 },
  { branchId: 'gold-coast', month: '2026-12', dailyTarget: 3000000 },
  { branchId: 'lotte-vt', month: '2026-12', dailyTarget: 3000000 },
]
let policies: BillPolicy[] = []
export function setBillPolicies(next: BillPolicy[]) { policies = next.map((row) => ({ ...row })) }
export function validateBillPolicy(row: BillPolicy) {
  if (!row || typeof row.branchId !== 'string' || !row.branchId.trim()
    || typeof row.month !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(row.month) || row.month < '2026-12'
    || !Number.isSafeInteger(row.dailyTarget) || row.dailyTarget <= 0) {
    throw new Error('Chi nhánh, tháng và chỉ tiêu doanh thu phải hợp lệ. Nhập chỉ tiêu bằng số nguyên dương (VNĐ).')
  }
}
export function usesBillCommission(branchId: string, date: string, settings = policies) {
  return date >= BILL_COMMISSION_START && (DECEMBER_BILL_POLICIES.some((row) => row.branchId === branchId)
    || settings.some((row) => row.branchId === branchId && row.month <= date.slice(0, 7)))
}
export function branchBillTarget(branchId: string, date: string, settings = policies) {
  return settings.find((row) => row.branchId === branchId && row.month === date.slice(0, 7))?.dailyTarget || 0
}
export function billCommissionTier(total: number) {
  if (!Number.isFinite(total)) return 0
  return total >= 330000 ? 10000 : total >= 95000 ? 5000 : total >= 33000 ? 2000 : 0
}
export function calculateBillCommissions(receipts: CommissionBill[], settings = policies) {
  const bills = [...new Map(receipts.map((row) => [row.id, row])).values()]
    .filter((row) => row.id && Number.isFinite(row.totalAmount) && row.totalAmount >= 0)
  const totals = new Map<string, number>()
  for (const bill of bills) {
    const key = `${bill.branchId}|${bill.businessDate}`
    totals.set(key, (totals.get(key) || 0) + bill.totalAmount)
  }
  return bills.filter((bill) => usesBillCommission(bill.branchId, bill.businessDate, settings)).map((bill) => {
    const branchRevenue = totals.get(`${bill.branchId}|${bill.businessDate}`) || 0
    const target = branchBillTarget(bill.branchId, bill.businessDate, settings)
    const qualified = target > 0 && branchRevenue >= target
    return { ...bill, target, branchRevenue, qualified,
      commission: qualified && bill.sellerId ? billCommissionTier(bill.totalAmount) : 0 }
  })
}
export type BillCommission = ReturnType<typeof calculateBillCommissions>[number]
export function summarizeBillCommissions(bills: BillCommission[]) {
  return {
    revenue: bills.reduce((sum, bill) => sum + bill.totalAmount, 0),
    dailyBonus: 0, weeklyBonus: 0,
    reward: bills.reduce((sum, bill) => sum + bill.commission, 0),
    achievedDays: new Set(bills.filter((bill) => bill.qualified).map((bill) => `${bill.branchId}|${bill.businessDate}`)).size,
  }
}
