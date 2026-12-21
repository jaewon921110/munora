// 일정 화면의 순수 계산. 날짜는 'YYYY-MM-DD' 글자(업체 달력)이고, 계산은 UTC로 해 시간대의 영향을 받지 않는다.
import { UI } from '../messages'
import type { Consult } from '../stores/consults'

export type ScheduleKind = 'measure' | 'install'

export interface ScheduleDoor {
  label: string
  product: string
  widthMm: number | null
  heightMm: number | null
}

// 서버 함수 schedule_list의 원소 그대로
export interface Schedule {
  id: string
  consultId: string
  kind: ScheduleKind
  onDate: string
  atTime: string | null
  memo: string
  doneAt: string | null
  cancelledAt: string | null
  version: number
  customerName: string
  customerPhone: string
  siteAddress: string
  consultStatus: Consult['status']
  crew: { userId: string; name: string }[]
  doors: ScheduleDoor[]
  otherInstalls: number
  canEdit: boolean
  canAssign: boolean
  canDone: boolean
  canUndo: boolean
}

export interface ScheduleInput {
  consultId: string
  kind: ScheduleKind
  onDate: string
  atTime: string | null
  memo: string
  // null이면 담당자를 그대로 둔다
  crew: string[] | null
}

export interface Busy {
  atTime: string | null
  kind: ScheduleKind
}

const pad = (n: number) => String(n).padStart(2, '0')

function utc(date: string): Date {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d))
}

const iso = (d: Date) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`

// 기기의 달력 날짜
export function today(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

export function shiftDays(date: string, days: number): string {
  const d = utc(date)
  d.setUTCDate(d.getUTCDate() + days)
  return iso(d)
}

export function shiftMonth(m: { year: number; month: number }, by: number): { year: number; month: number } {
  const d = new Date(Date.UTC(m.year, m.month - 1 + by, 1))
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1 }
}

export const monthDay = (date: string) => `${utc(date).getUTCMonth() + 1}/${utc(date).getUTCDate()}`

export const dayHeading = (date: string) => `${monthDay(date)} (${UI.schedule.weekdays[utc(date).getUTCDay()]})`

// 일요일부터 시작하는 주의 모음. 앞뒤 달의 날짜로 7칸을 채운다.
export function monthGrid(year: number, month: number): string[][] {
  const first = `${year}-${pad(month)}-01`
  const last = iso(new Date(Date.UTC(year, month, 0)))
  const weeks: string[][] = []
  for (let start = shiftDays(first, -utc(first).getUTCDay()); start <= last; start = shiftDays(start, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => shiftDays(start, i)))
  }
  return weeks
}

export const busyText = (list: Busy[]) => list.map((b) => `${b.atTime ?? UI.schedule.noTime} ${UI.schedule.kinds[b.kind]}`).join(', ')

// 날짜, 그다음 시간순. 시간 미정은 뒤.
const order = (a: Schedule, b: Schedule) => a.onDate.localeCompare(b.onDate) || (a.atTime ?? '99:99').localeCompare(b.atTime ?? '99:99')

export function byDate(list: Schedule[]): { date: string; items: Schedule[] }[] {
  const groups: { date: string; items: Schedule[] }[] = []
  for (const s of list.filter((x) => x.cancelledAt === null).sort(order)) {
    const last = groups.at(-1)
    if (last !== undefined && last.date === s.onDate) last.items.push(s)
    else groups.push({ date: s.onDate, items: [s] })
  }
  return groups
}

const live = (s: Schedule) => s.doneAt === null && s.cancelledAt === null

export function overdue(list: Schedule[], now: string): Schedule[] {
  return list.filter((s) => live(s) && s.onDate < now).sort(order)
}

export function withMember(list: Schedule[], userId: string | null): Schedule[] {
  return userId === null ? list : list.filter((s) => s.crew.some((c) => c.userId === userId))
}

// 상담의 '시공 예정 M/D'. 서명 확정 상담의, 아직 지나지 않은 가장 이른 시공 일정.
export function installBadge(list: Schedule[], consultId: string, now: string): string | null {
  const next = list
    .filter((s) => s.consultId === consultId && s.kind === 'install' && s.consultStatus === 'signed' && live(s) && s.onDate >= now)
    .sort(order)[0]
  return next === undefined ? null : UI.schedule.planned(monthDay(next.onDate))
}
