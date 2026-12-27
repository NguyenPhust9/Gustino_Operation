import { useEffect, useRef, useState, type FormEvent } from 'react'
import { changeOwnPassword, MIN_PASSWORD_LENGTH, newPasswordError } from '../lib/changePassword'
import type { AppUser } from '../types'

export function ChangePasswordDialog({ user, onClose }: { user: AppUser; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [visible, setVisible] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  useEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open) dialog.showModal()
  }, [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    const invalid = newPasswordError(current, next, confirm)
    setError(invalid)
    if (invalid || busy) return
    setBusy(true)
    try {
      await changeOwnPassword(user, current, next)
      setDone(true)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Không thể đổi mật khẩu.')
    } finally {
      setBusy(false)
    }
  }

  const type = visible ? 'text' : 'password'
  return (
    <dialog ref={dialogRef} className="change-password-dialog" aria-labelledby="change-password-title"
      onCancel={(event) => { if (busy) event.preventDefault() }} onClose={onClose}>
      <h2 id="change-password-title">Đổi mật khẩu</h2>
      {done ? (
        <>
          <p role="status">Đã đổi mật khẩu. Lần đăng nhập sau hãy dùng mật khẩu mới. Các thiết bị khác đã được đăng xuất.</p>
          <footer><button type="button" className="primary-button" autoFocus onClick={onClose}>Xong</button></footer>
        </>
      ) : (
        <form onSubmit={submit}>
          <p>Tài khoản: <strong>{user.name}</strong></p>
          <label>Mật khẩu hiện tại<input type={type} autoComplete="current-password" autoFocus required value={current} onChange={(event) => setCurrent(event.target.value)} /></label>
          <label>Mật khẩu mới (ít nhất {MIN_PASSWORD_LENGTH} ký tự)<input type={type} autoComplete="new-password" required value={next} onChange={(event) => setNext(event.target.value)} /></label>
          <label>Nhập lại mật khẩu mới<input type={type} autoComplete="new-password" required value={confirm} onChange={(event) => setConfirm(event.target.value)} /></label>
          <label className="change-password-visible"><input type="checkbox" checked={visible} onChange={(event) => setVisible(event.target.checked)} />Hiện mật khẩu</label>
          {error && <p className="change-password-error" role="alert">{error}</p>}
          <footer>
            <button type="button" className="secondary-button" disabled={busy} onClick={onClose}>Hủy</button>
            <button type="submit" className="primary-button" disabled={busy}>{busy ? 'Đang đổi…' : 'Đổi mật khẩu'}</button>
          </footer>
        </form>
      )}
    </dialog>
  )
}
