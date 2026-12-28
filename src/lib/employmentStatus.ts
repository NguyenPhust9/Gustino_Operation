import { localDateKey } from './dates'
import type { EmployeeProfile } from '../types'

/**
 * Đã nghỉ việc tính tới hôm nay. Ngày nghỉ trong tương lai thì vẫn còn đi làm.
 * Chỉ dùng để ẩn khỏi danh sách CHỌN người (đăng ký ca, bổ sung công); không dùng
 * để lọc công, doanh số hay lương đã phát sinh. Khớp với RPC list_schedule_people.
 */
export function hasLeftCompany(
  employee: Pick<EmployeeProfile, 'employmentStatus' | 'employmentEndDate'>,
  today = localDateKey(),
) {
  return employee.employmentStatus === 'ended'
    && (!employee.employmentEndDate || employee.employmentEndDate <= today)
}

/** Đang làm việc: tài khoản còn dùng và chưa nghỉ. Dùng khi hiển thị, đếm nhân sự hiện tại. */
export function isCurrentStaff(employee: Pick<EmployeeProfile, 'active' | 'employmentStatus' | 'employmentEndDate'>) {
  return employee.active !== false && !hasLeftCompany(employee)
}

/** Số ngày còn xem được phiếu lương sau khi nghỉ. Khớp với migration 20261227000300. */
export const PAYSLIP_ACCESS_DAYS = 45

export function payslipAccessUntil(endDate: string) {
  const date = new Date(`${endDate}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + PAYSLIP_ACCESS_DAYS)
  return date.toISOString().slice(0, 10)
}
