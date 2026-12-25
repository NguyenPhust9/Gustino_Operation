import type { SalesReceipt, SalesReceiptLine } from './salesReceipts'

export type ReceiptDiscountType = 'percent' | 'amount'

/** Percent discounts round to the nearest đồng; fixed discounts use whole đồng. */
export function calculateReceiptDiscount(subtotal: number, type: ReceiptDiscountType | null, value: number) {
  if (!Number.isFinite(subtotal) || subtotal < 0) throw new Error('Tạm tính không hợp lệ.')
  if (type !== null && type !== 'percent' && type !== 'amount') throw new Error('Kiểu giảm hóa đơn không hợp lệ.')
  if (!Number.isFinite(value) || value < 0) throw new Error('Mức giảm phải là số không âm.')
  if (type === null && value !== 0) throw new Error('Vui lòng chọn kiểu giảm hóa đơn.')
  if (type === 'percent' && (value > 100 || Math.abs(value * 100 - Math.round(value * 100)) > 0.000001)) {
    throw new Error('Nhập từ 0 đến 100%, tối đa 2 chữ số thập phân.')
  }
  if (type === 'amount' && !Number.isSafeInteger(value)) throw new Error('Nhập số tiền giảm theo đồng, không có phần lẻ.')
  if (type === 'amount' && value > subtotal) throw new Error('Tiền giảm không được lớn hơn tạm tính.')
  const subtotalAmount = Math.round(subtotal * 100) / 100
  const discountAmount = Math.min(subtotalAmount, type === 'percent' ? Math.round(subtotalAmount * value / 100) : value)
  return {
    subtotalAmount,
    discountType: value > 0 ? type : null,
    discountValue: value,
    discountAmount,
    totalAmount: Math.round((subtotalAmount - discountAmount) * 100) / 100,
  }
}

/** Allocate the net receipt amount to product revenue, preserving quantities and gross prices. */
export function receiptRevenueLines(receipt: Pick<SalesReceipt, 'lines' | 'totalAmount' | 'discountAmount'>): SalesReceiptLine[] {
  if (!(receipt.discountAmount && receipt.discountAmount > 0)) return receipt.lines
  const gross = receipt.lines.reduce((sum, line) => sum + line.total, 0)
  if (gross <= 0) return receipt.lines
  let cumulativeGross = 0
  let allocated = 0
  return receipt.lines.map((line) => {
    cumulativeGross += line.total
    const cumulativeNet = Math.round(cumulativeGross / gross * receipt.totalAmount * 100)
    const total = (cumulativeNet - allocated) / 100
    allocated = cumulativeNet
    return { ...line, total }
  })
}
