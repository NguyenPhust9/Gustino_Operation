import { ImageResponse } from '@vercel/og'
import { timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createElement, type ReactNode } from 'react'

// Ảnh thẻ đơn đặt bếp cho n8n gửi Zalo. Body là đúng JSON mà app gửi sang webhook "đơn mới"
// (supabase/migrations/20261229000200_supply_order_n8n_webhook.sql).

const WIDTH = 1080
const MAX_ITEMS = 60
const NAME_CHARS_PER_LINE = 34
const NOTE_CHARS_PER_LINE = 52
const TONES = [
  ['#257a2b', '#e6f3e2'], ['#1d62b0', '#e3eefb'], ['#b3580f', '#fdeedd'],
  ['#7a3fa0', '#f2e8f8'], ['#0f7378', '#def2f2'], ['#a8326a', '#fbe6ef'],
]

interface OrderItem { name: string; quantity: number; unit: string; note: string }
interface Order { code: string; branchId: string; branch: string; orderedBy: string; orderedAt: string; deliveryDate: string; deliveryPeriod: string; items: OrderItem[] }

let fontPromise: Promise<{ regular: Buffer; bold: Buffer }> | undefined

function loadFonts() {
  fontPromise ||= Promise.all([
    readFile(new URL('../assets/fonts/BeVietnamPro-Regular.ttf', import.meta.url)),
    readFile(new URL('../assets/fonts/BeVietnamPro-Bold.ttf', import.meta.url)),
  ]).then(([regular, bold]) => ({ regular, bold }))
  return fontPromise
}

function safeTokenEqual(provided: unknown, expected: string | undefined): boolean {
  const value = Array.isArray(provided) ? provided[0] : provided
  if (typeof value !== 'string' || !value || !expected) return false
  const actual = Buffer.from(value)
  const target = Buffer.from(expected)
  return actual.length === target.length && timingSafeEqual(actual, target)
}

function isAuthorized(headers: Record<string, unknown>): boolean {
  // Cùng khóa với webhook "đơn mới", nên n8n chỉ cần một credential cho cả hai node.
  return safeTokenEqual(headers['x-gustino-order-token'], process.env.N8N_ORDER_WEBHOOK_TOKEN)
    || safeTokenEqual(headers['x-api-key'], process.env.N8N_API_SECRET)
    || safeTokenEqual(headers['x-gustino-token'], process.env.N8N_REPORT_WEBHOOK_TOKEN)
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

function readOrder(value: unknown): { error?: string; order?: Order } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'Body phải là một JSON object.' }
  const input = value as Record<string, unknown>
  const code = text(input.code, 40)
  const branch = text(input.branch, 80)
  if (!code || !branch) return { error: 'Thiếu code hoặc branch. Trong n8n, body phải là {{ $json.body }} của node Webhook.' }
  if (!Array.isArray(input.items) || !input.items.length || input.items.length > MAX_ITEMS) return { error: `items phải có từ 1 đến ${MAX_ITEMS} món.` }
  const items: OrderItem[] = []
  for (const raw of input.items as Array<Record<string, unknown> | null>) {
    const item = { name: text(raw?.name, 120), quantity: Number(raw?.quantity), unit: text(raw?.unit, 20), note: text(raw?.note, 200) }
    if (!item.name || !Number.isFinite(item.quantity)) return { error: 'Mỗi món cần có name và quantity.' }
    items.push(item)
  }
  const deliveryDate = text(input.deliveryDate, 10)
  return { order: {
    code, branch, items,
    branchId: text(input.branchId, 80) || branch,
    orderedBy: text(input.orderedBy, 60),
    orderedAt: text(input.orderedAt, 40),
    deliveryDate: /^\d{4}-\d{2}-\d{2}$/.test(deliveryDate) ? deliveryDate : '',
    deliveryPeriod: text(input.deliveryPeriod, 20),
  } }
}

function h(type: string, style: Record<string, unknown>, ...children: ReactNode[]) {
  return createElement(type, { style: { display: 'flex', ...style } }, ...children)
}

const formatDay = (value: string) => value.split('-').reverse().join('/')
const todayInVietnam = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' })

function orderedAtLabel(value: string) {
  const date = new Date(value)
  if (!value || Number.isNaN(date.getTime())) return ''
  const options = { timeZone: 'Asia/Ho_Chi_Minh' } as const
  const time = date.toLocaleTimeString('en-GB', { ...options, hour: '2-digit', minute: '2-digit' })
  return `đặt ${time} ${formatDay(date.toLocaleDateString('en-CA', options))}`
}

const lineCount = (value: string, perLine: number) => Math.max(1, Math.ceil(value.length / perLine))

function rowHeight(item: OrderItem) {
  return 48 + lineCount(item.name, NAME_CHARS_PER_LINE) * 48 + (item.note ? 36 + lineCount(item.note, NOTE_CHARS_PER_LINE) * 38 : 0)
}

function itemRow(item: OrderItem, first: boolean) {
  return h('div', { flexDirection: 'column', justifyContent: 'center', height: rowHeight(item), flexShrink: 0, borderTop: first ? '0px solid #dde3da' : '2px solid #dde3da' },
    h('div', { alignItems: 'center', justifyContent: 'space-between' },
      h('div', { flex: 1, minWidth: 0, color: '#172b42', fontSize: 36, lineHeight: 1.3 }, item.name),
      h('div', { alignItems: 'baseline', flexShrink: 0, marginLeft: 28 },
        h('div', { color: '#172b42', fontSize: 42, fontWeight: 700 }, item.quantity.toLocaleString('vi-VN', { maximumFractionDigits: 3 })),
        h('div', { color: '#57677a', fontSize: 32, marginLeft: 12 }, item.unit),
      ),
    ),
    item.note ? h('div', { marginTop: 10, padding: '10px 20px', borderRadius: 12, backgroundColor: '#fff6dc', color: '#6b4c08', fontSize: 28, lineHeight: 1.3 }, `Ghi chú: ${item.note}`) : null,
  )
}

function orderCard(order: Order) {
  let hash = 0
  for (const char of order.branchId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  const [tone, tint] = TONES[hash % TONES.length]
  const branchLines = lineCount(order.branch, 32)
  const headerHeight = 240 + branchLines * 62
  const listHeight = order.items.reduce((sum, item) => sum + rowHeight(item), 0) + 24
  const height = 48 + 8 + headerHeight + 36 + listHeight + 36
  const delivery = order.deliveryDate ? `Giao ${formatDay(order.deliveryDate)}${order.deliveryPeriod ? ` · Buổi ${order.deliveryPeriod.toLowerCase()}` : ''}` : 'Chưa chọn ngày giao'
  const element = h('div', { width: WIDTH, height, padding: 24, backgroundColor: '#ffffff', fontFamily: 'Be Vietnam Pro' },
    h('div', { flexDirection: 'column', width: '100%', height: '100%', overflow: 'hidden', border: `4px solid ${tone}`, borderRadius: 28, backgroundColor: '#ffffff' },
      h('div', { flexDirection: 'column', justifyContent: 'center', height: headerHeight, flexShrink: 0, padding: '0 36px', backgroundColor: tint },
        h('div', { alignItems: 'flex-start', justifyContent: 'space-between' },
          h('div', { flex: 1, minWidth: 0, color: tone, fontSize: 46, fontWeight: 700, lineHeight: 1.3 }, order.branch),
          h('div', { flexShrink: 0, marginLeft: 24, marginTop: 10, color: tone, fontSize: 32, fontWeight: 700 }, `${order.items.length} món`),
        ),
        h('div', { marginTop: 8, color: '#172b42', fontSize: 36, fontWeight: 700 }, `Mã đơn ${order.code}`),
        h('div', { marginTop: 8, color: '#46566a', fontSize: 30 }, [order.orderedBy, orderedAtLabel(order.orderedAt)].filter(Boolean).join(' · ') || ' '),
        h('div', { alignItems: 'center', marginTop: 8 },
          h('div', { color: '#172b42', fontSize: 34, fontWeight: 700 }, delivery),
          order.deliveryDate === todayInVietnam() ? h('div', { marginLeft: 20, padding: '4px 18px', borderRadius: 12, backgroundColor: '#dcefd4', color: '#1f6b25', fontSize: 28, fontWeight: 700 }, 'Hôm nay') : null,
        ),
      ),
      h('div', { flexDirection: 'column', margin: '36px 36px 0', padding: '12px 32px', borderRadius: 24, backgroundColor: '#f4f6f3' },
        ...order.items.map((item, index) => itemRow(item, index === 0)),
      ),
    ),
  )
  return { element, height }
}

export default async function handler(request: any, response: any) {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST')
    return response.status(405).json({ error: 'Chỉ hỗ trợ POST.' })
  }
  if (!isAuthorized(request.headers || {})) return response.status(401).json({ error: 'Unauthorized' })

  let input: unknown
  try {
    input = typeof request.body === 'string' ? JSON.parse(request.body) : request.body
  } catch {
    return response.status(400).json({ error: 'Body không phải JSON hợp lệ.' })
  }
  const { order, error } = readOrder(input)
  if (!order) return response.status(400).json({ error })

  try {
    const fonts = await loadFonts()
    const { element, height } = orderCard(order)
    const image = new ImageResponse(element, {
      width: WIDTH,
      height,
      fonts: [
        { name: 'Be Vietnam Pro', data: fonts.regular, weight: 400, style: 'normal' },
        { name: 'Be Vietnam Pro', data: fonts.bold, weight: 700, style: 'normal' },
      ],
    })
    const png = Buffer.from(await image.arrayBuffer())
    response.setHeader('Content-Type', 'image/png')
    response.setHeader('Content-Disposition', `inline; filename="don-${order.code.replace(/[^\w-]/g, '') || 'moi'}.png"`)
    response.setHeader('Cache-Control', 'no-store')
    return response.status(200).send(png)
  } catch (reason) {
    console.error('[order-image] render failed:', reason instanceof Error ? reason.message : 'Unknown error')
    return response.status(500).json({ error: 'Không dựng được ảnh đơn.' })
  }
}
