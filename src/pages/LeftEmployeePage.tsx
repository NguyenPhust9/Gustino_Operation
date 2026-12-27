import { MyPayslipsPage } from './MyPayslipsPage'
import type { AppUser } from '../types'

/** Người đã nghỉ việc: chỉ có phiếu lương, không menu, không tải dữ liệu vận hành. */
export function LeftEmployeePage({ user, onLogout }: { user: AppUser; onLogout: () => void }) {
  return (
    <main className="left-employee-page">
      <header>
        <div>
          <strong>{user.name}</strong>
          <p>Bạn đã nghỉ việc. Bạn xem và xác nhận được phiếu lương đến hết ngày {user.payslipOnlyUntil?.split('-').reverse().join('/')}.</p>
        </div>
        <button type="button" className="secondary-button" onClick={onLogout}>Đăng xuất</button>
      </header>
      <MyPayslipsPage user={user} />
    </main>
  )
}
