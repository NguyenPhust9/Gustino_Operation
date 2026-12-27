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
