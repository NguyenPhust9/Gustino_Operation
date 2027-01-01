/** Pays per chestnut bag sold, after the entire branch day qualifies on discounted POS totals. */
export interface BillPolicy { branchId: string; month: string; dailyTarget: number }
export interface CommissionLine { productId: string; productName?: string; quantity: number; unitPrice?: number }
export interface CommissionBill {
  id: string; branchId: string; businessDate: string; sellerId?: string; sellerName?: string
  totalAmount: number; totalQuantity?: number; lines?: CommissionLine[]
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
/** The month's own target, otherwise the latest earlier month's. Keep in sync with public.my_bill_commissions (migration 20270101000100). */
export function effectiveBillPolicy(branchId: string, date: string, settings = policies) {
  const month = date.slice(0, 7)
  return settings.filter((row) => row.branchId === branchId && row.month <= month)
    .reduce<BillPolicy | undefined>((latest, row) => !latest || row.month > latest.month ? row : latest, undefined)
}
export function branchBillTarget(branchId: string, date: string, settings = policies) {
  return effectiveBillPolicy(branchId, date, settings)?.dailyTarget || 0
}
// Keep in sync with public.chestnut_bag_commission (migration 20261226000100).
const BAG_COMMISSION_BY_SIZE: Record<string, number> = { '110': 2000, '330': 5000, '500': 0, '1kg': 10000 }
const BAG_COMMISSION_BY_PRICE: Record<number, number> = { 33000: 2000, 95000: 5000, 330000: 10000 }
/** Uses the bag sold and its list price, so invoice discounts never change the reward. */
export function chestnutBagCommission(line: CommissionLine) {
  const size = /^(?:chestnut|snow|grilled)-(110|330|500|1kg)$/.exec(line.productId)?.[1]
  if (size) return BAG_COMMISSION_BY_SIZE[size]
  // Bags added on the POS under a new id (e.g. 300g). Cakes named "Bánh hạt dẻ" do not match.
  return /^\s*hạt dẻ (rang|nướng|tuyết)/i.test((line.productName || '').normalize('NFC'))
    ? BAG_COMMISSION_BY_PRICE[Number(line.unitPrice)] || 0 : 0
}
export function billBagCommission(lines: CommissionLine[] = []) {
  return lines.reduce((sum, line) => {
    const quantity = Math.floor(Number(line.quantity))
    return quantity > 0 && Number.isFinite(quantity) ? sum + quantity * chestnutBagCommission(line) : sum
  }, 0)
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
      commission: qualified && bill.sellerId ? billBagCommission(bill.lines) : 0 }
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
