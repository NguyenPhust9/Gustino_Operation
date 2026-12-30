import type { Borders, Cell } from 'exceljs'
import { localDateKeyWeekday } from './dates'
import type { DayPlan, DayResult, WageGroup } from './workSchedule'

export interface WorkbookPerson { name: string; position: string; group: WageGroup | null; startDate?: string; plans: Array<DayPlan | undefined>; results: DayResult[] }

const round = (value: number) => Math.round(value * 100) / 100
const WEEKDAYS = ['CN', 'Thứ 2', 'Thứ 3', 'Thứ 4', 'Thứ 5', 'Thứ 6', 'Thứ 7']
const COLORS = { morning: 'FFFFFF00', afternoon: 'FF3D85C6', off: 'FFFF0000', head: 'FFE4F2DC', weekend: 'FFFFF2CC' }
const LINE: Partial<Borders> = Object.fromEntries(['top', 'left', 'bottom', 'right'].map((side) => [side, { style: 'thin', color: { argb: 'FFBFC7BD' } }]))

export function planText(plan: DayPlan | undefined, homeBranchId: string, branchName: (id: string) => string) {
  if (!plan) return ''
  if (plan.status !== 'work') return plan.status
  return plan.segments.map((segment) => `${segment.branchId === homeBranchId ? '' : `${branchName(segment.branchId)}\n`}${segment.start} - ${segment.end}`).join('\n')
}

/** Đúng bố cục sheet "XẾP LỊCH LÀM": bảng giờ ca ở trên, bảng công ở dưới. Cố ý KHÔNG có cột tiền lương. */
export async function buildWorkScheduleWorkbook(input: { branchId: string; branchName: (id: string) => string; period: string; dates: string[]; people: WorkbookPerson[] }) {
  const ExcelJS = await import('exceljs')
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('XẾP LỊCH LÀM', { views: [{ state: 'frozen', xSplit: 4, ySplit: 3 }], pageSetup: { orientation: 'landscape', paperSize: 8 as never, fitToPage: true, fitToWidth: 1, fitToHeight: 0 } })
  const totalColumn = 5 + input.dates.length
  const fill = (cell: Cell, argb: string) => { cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb } } }
  const excelDate = (key: string) => new Date(`${key}T00:00:00Z`)
  sheet.columns = [{ width: 6 }, { width: 28 }, { width: 14 }, { width: 13 }, ...input.dates.map(() => ({ width: 14 })), { width: 10 }]

  const title = sheet.getCell(1, 1)
  title.value = `LỊCH LÀM ${input.branchName(input.branchId)} - THÁNG ${input.period.slice(5)}/${input.period.slice(0, 4)}`
  title.font = { bold: true, size: 14 }

  const header = (row: number) => {
    sheet.getRow(row + 1).values = ['STT', 'Họ tên', 'Chức danh', 'Ngày vào làm', ...input.dates.map(excelDate), 'TOTAL']
    input.dates.forEach((date, index) => { sheet.getCell(row, 5 + index).value = WEEKDAYS[localDateKeyWeekday(date)] })
    for (const line of [row, row + 1]) for (let column = 1; column <= totalColumn; column++) {
      const cell = sheet.getCell(line, column)
      const weekday = column > 4 && column < totalColumn ? localDateKeyWeekday(input.dates[column - 5]) : -1
      fill(cell, weekday === 0 || weekday === 6 ? COLORS.weekend : COLORS.head)
      cell.font = { bold: true }; cell.border = LINE
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }
      if (line === row + 1 && column > 4 && column < totalColumn) cell.numFmt = 'dd/mm'
    }
  }
  const finish = (row: number, bold = false) => {
    for (let column = 1; column <= totalColumn; column++) {
      const cell = sheet.getCell(row, column)
      cell.border = LINE
      cell.alignment = { horizontal: column === 2 ? 'left' : 'center', vertical: 'middle', wrapText: true }
      if (bold || column === totalColumn || column === 2) cell.font = { ...cell.font, bold: true }
    }
  }
  const info = (row: number, person: WorkbookPerson, index: number) => {
    sheet.getCell(row, 1).value = index + 1
    sheet.getCell(row, 2).value = person.name
    sheet.getCell(row, 3).value = person.position
    if (person.startDate) { sheet.getCell(row, 4).value = excelDate(person.startDate); sheet.getCell(row, 4).numFmt = 'dd/mm/yyyy' }
  }
  const sum = (person: WorkbookPerson, key: 'days' | 'hours' | 'overtime') => round(person.results.reduce((total, result) => total + result[key], 0))

  header(2)
  let row = 4
  input.people.forEach((person, index) => {
    info(row, person, index)
    let lines = 1
    person.plans.forEach((plan, day) => {
      const cell = sheet.getCell(row, 5 + day)
      cell.value = planText(plan, input.branchId, input.branchName)
      if (plan?.note) cell.note = plan.note
      lines = Math.max(lines, String(cell.value).split('\n').length)
      const tone = planTone(plan)
      if (tone) fill(cell, COLORS[tone])
      if (tone === 'off' || tone === 'afternoon') cell.font = { color: { argb: 'FFFFFFFF' } }
    })
    sheet.getCell(row, totalColumn).value = person.group === 'part_time' ? sum(person, 'hours') : sum(person, 'days')
    sheet.getRow(row).height = Math.max(20, lines * 15 + 4)
    finish(row); row += 1
  })
  sheet.getCell(row, 1).value = 'TOTAL GIỜ CÔNG'
  input.dates.forEach((_, day) => { sheet.getCell(row, 5 + day).value = input.people.reduce((total, person) => total + person.results[day].hours, 0) })
  sheet.getCell(row, totalColumn).value = input.people.reduce((total, person) => total + sum(person, 'hours'), 0)
  finish(row, true)

  row += 2
  header(row); row += 2
  input.people.forEach((person, index) => {
    info(row, person, index)
    person.plans.forEach((plan, day) => {
      const cell = sheet.getCell(row, 5 + day)
      cell.value = !plan ? '' : plan.status !== 'work' ? plan.status : person.group === 'part_time' ? person.results[day].hours : person.results[day].days < 1 ? round(person.results[day].days) : 'X'
    })
    sheet.getCell(row, totalColumn).value = person.group === 'part_time' ? sum(person, 'hours') : sum(person, 'days')
    finish(row); row += 1
    if (person.group === 'part_time') return
    sheet.getCell(row, 3).value = 'Giờ tăng ca'
    person.results.forEach((result, day) => {
      const cell = sheet.getCell(row, 5 + day)
      if (result.overtime) cell.value = result.overtime
      if (result.overtime && person.plans[day]?.note) cell.note = person.plans[day]!.note
    })
    sheet.getCell(row, totalColumn).value = sum(person, 'overtime')
    finish(row); row += 1
  })
  return workbook
}

/** Màu theo file mẫu: ca sáng vàng, ca chiều xanh, OFF đỏ. Ngày nhiều ca hoặc ca dài để trắng. */
export function planTone(plan: DayPlan | undefined): '' | 'morning' | 'afternoon' | 'off' {
  if (!plan) return ''
  if (plan.status !== 'work') return 'off'
  if (plan.segments.length !== 1) return ''
  const { start, end } = plan.segments[0]
  if (start >= '12:00') return 'afternoon'
  return end > start && end <= '17:00' ? 'morning' : ''
}
