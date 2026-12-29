import { useEffect, useRef } from 'react'
import { useLang } from '../lib/i18n'
import type { SupplyRequest } from '../lib/supplyRequests'

interface Props {
  branch: string
  code: string
  items: SupplyRequest[]
  /** Lời nhắc thêm, ví dụ khi bếp đã nhận đơn. */
  note?: string
  onClose: () => void
  onConfirm: () => void
}

/** Bảng hỏi trước khi hủy đơn, dùng chung cho bếp, admin và ca trưởng. Kiểu dáng: .kt-dialog trong KitchenPage.css. */
export function CancelOrderDialog({ branch, code, items, note, onClose, onConfirm }: Props) {
  const en = useLang() === 'en'
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { if (ref.current && !ref.current.open) ref.current.showModal() }, [])
  return (
    <dialog ref={ref} className="kt-dialog" aria-labelledby="kt-dialog-title" onClose={onClose}
      onClick={(event) => { if (event.target === ref.current) onClose() }}>
      <div>
        <h2 id="kt-dialog-title">{en ? 'Cancel this order?' : 'Hủy đơn này?'}</h2>
        <p><b>{branch}</b>{en ? 'Order' : 'Mã đơn'} {code}</p>
        <ul>
          {items.map((item) => <li key={item.id}><span>{item.productName}</span><b>{Number(item.quantity.toFixed(2)).toLocaleString('vi-VN')} {item.unit}</b></li>)}
        </ul>
        {note && <p className="kt-dialog-note">{note}</p>}
        <footer>
          <button type="button" autoFocus onClick={onClose}>{en ? 'Keep it' : 'Không hủy'}</button>
          <button type="button" className="danger" onClick={onConfirm}>{en ? 'Cancel order' : 'Hủy đơn'}</button>
        </footer>
      </div>
    </dialog>
  )
}
