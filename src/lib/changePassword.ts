import { shouldUseLanApi, supabase } from './supabase'
import type { AppUser } from '../types'

export const MIN_PASSWORD_LENGTH = 6

export function newPasswordError(current: string, next: string, confirm: string) {
  if (!current) return 'Hãy nhập mật khẩu hiện tại.'
  if (next.length < MIN_PASSWORD_LENGTH) return `Mật khẩu mới cần ít nhất ${MIN_PASSWORD_LENGTH} ký tự.`
  // Màn đăng nhập tự cắt khoảng trắng hai đầu, nên mật khẩu như vậy sẽ không đăng nhập lại được.
  if (next !== next.trim()) return 'Mật khẩu mới không được bắt đầu hoặc kết thúc bằng khoảng trắng.'
  if (next === current) return 'Mật khẩu mới phải khác mật khẩu hiện tại.'
  if (next !== confirm) return 'Hai lần nhập mật khẩu mới chưa giống nhau.'
  return ''
}

/** Người dùng tự đổi mật khẩu của chính mình. Các thiết bị khác bị đăng xuất. */
export async function changeOwnPassword(user: AppUser, current: string, next: string): Promise<void> {
  if (shouldUseLanApi(user)) {
    const response = await fetch('/api/attendance/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${user.authToken || ''}` },
      body: JSON.stringify({ currentPassword: current, newPassword: next }),
    })
    if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || 'Không thể đổi mật khẩu.')
    return
  }
  const { data: { session } } = await supabase!.auth.getSession()
  const email = session?.user.email
  if (!email || session.user.id !== user.id) throw new Error('Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại rồi đổi mật khẩu.')
  // Đăng nhập lại để chứng minh biết mật khẩu cũ; sai thì phiên đang dùng vẫn giữ nguyên.
  const { error: signInError } = await supabase!.auth.signInWithPassword({ email, password: current.trim() })
  if (signInError) throw new Error(passwordErrorMessage(signInError))
  const { error } = await supabase!.auth.updateUser({ password: next })
  if (error) throw new Error(passwordErrorMessage(error))
  // Mật khẩu đã đổi xong; lỗi mạng ở bước này không được báo thành "đổi thất bại".
  await supabase!.auth.signOut({ scope: 'others' }).catch(() => undefined)
}

function passwordErrorMessage(error: { code?: string; message: string; status?: number }) {
  if (error.code === 'invalid_credentials' || /invalid login/i.test(error.message)) return 'Mật khẩu hiện tại không đúng.'
  if (error.code === 'same_password') return 'Mật khẩu mới phải khác mật khẩu hiện tại.'
  if (error.code === 'weak_password') return 'Mật khẩu mới quá dễ đoán. Hãy chọn mật khẩu dài hơn, có cả chữ và số.'
  if (error.status === 429) return 'Bạn thử quá nhiều lần. Hãy đợi vài phút rồi thử lại.'
  return 'Không thể đổi mật khẩu. Hãy kiểm tra mạng rồi thử lại.'
}
