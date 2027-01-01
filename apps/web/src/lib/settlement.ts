// 월 정산의 타입과 화면 계산. 집계는 서버가 하고, 여기서는 손익·달 목록·안내 문구·CSV만 만든다.
import { ROLES, type Role } from '@munora/schema'
import { ROLE_LABELS, UI } from '../messages'
import { shiftMonth, today } from './schedule'

// 사람마다: 상담 담당 건수·매출, 시공 건수, 작업비. role은 지금의 역할
export interface Performance {
  name: string
  role: Role | null
  count: number
  total: number
  jobs: number
  fee: number
}

export type Team = Omit<Performance, 'name'>

// 팀 = 역할. 시공 건수는 사람별 건수의 합이다(함께 한 시공은 사람마다 1건).
export function teams(people: Performance[]): Team[] {
  return [...ROLES, null].flatMap((role) => {
    const mine = people.filter((p) => p.role === role)
    if (mine.length === 0) return []
    const sum = (key: 'count' | 'total' | 'jobs' | 'fee') => mine.reduce((a, p) => a + p[key], 0)
    return [{ role, count: sum('count'), total: sum('total'), jobs: sum('jobs'), fee: sum('fee') }]
  })
}

export const teamName = (role: Role | null): string => (role === null ? UI.settlement.noTeam : ROLE_LABELS[role])

// 서버 함수 settlement_get의 data 그대로. 금액은 부가세를 포함한 원(supply만 공급가)
export interface SettlementData {
  month: string
  sales: { count: number; supply: number; total: number }
  ledger: { purchase: number; payment: number; sale: number; receipt: number }
  // name이 ''이면 담당 없음
  byAssignee: { name: string; count: number; total: number }[]
  byCrew: { name: string; count: number }[]
  // 개인별 실적(0050). 그 전에 마감한 달의 저장값에는 없다
  people?: Performance[]
  jobs: { date: string; customerName: string; assigneeName: string; crewNames: string[]; total: number }[]
}

export interface Settlement {
  month: string
  // 업체 시간대의 오늘
  today: string
  data: SettlementData
  version?: string
  closed: { at: string; byName: string; note: string } | null
  closedMonths: string[]
}

// 마감할 때 보내는, 화면이 보던 값
export interface Seen {
  count: number
  total: number
  purchase: number
  payment: number
  sale: number
  receipt: number
  // 그 달 작업비의 버전. 본 뒤에 작업비가 바뀌면 마감하지 않는다
  version?: string
}

export function profit(d: SettlementData): number {
  return d.sales.total + d.ledger.sale - d.ledger.purchase
}

export const seenOf = (d: SettlementData, version?: string): Seen =>
  ({ count: d.sales.count, total: d.sales.total, ...d.ledger, ...(version !== undefined && { version }) })

function shift(month: string, by: number): string {
  const [year = 0, m = 1] = month.split('-').map(Number)
  const to = shiftMonth({ year, month: m }, by)
  return `${to.year}-${String(to.month).padStart(2, '0')}`
}

export const prevMonth = (month: string): string => shift(month, -1)

export const monthName = (month: string): string => `${Number(month.slice(5, 7))}월`

export function monthTitle(month: string): string {
  return UI.schedule.monthTitle(Number(month.slice(0, 4)), Number(month.slice(5, 7)))
}

// 이번 달부터 지난 24개월과, 그보다 오래됐어도 extra에 있는 달(마감한 달·보고 있는 달). 서버는 2020-01부터 받는다.
export function monthOptions(todayDate: string, extra: string[]): string[] {
  if (todayDate === '') return []
  const now = todayDate.slice(0, 7)
  const months = new Set([...Array.from({ length: 25 }, (_, i) => shift(now, -i)), ...extra])
  return [...months].filter((m) => m >= '2020-01').sort().reverse()
}

export function banner(s: Settlement): string {
  const t = UI.settlement
  if (s.closed !== null) {
    return [t.closedBanner, s.closed.byName, today(new Date(s.closed.at)), s.closed.note].filter(Boolean).join(' · ')
  }
  const now = s.today.slice(0, 7)
  if (s.month >= now) return t.ongoing
  if (s.month === prevMonth(now) && Number(s.today.slice(8, 10)) <= 7) return t.period(monthName(s.month))
  return t.notClosed
}

export const personName = (name: string): string => name || UI.settlement.noOne

// 글자 칸이 엑셀에서 수식으로 실행되지 않게 한다. 숫자는 그대로.
function cell(value: string | number): string {
  if (typeof value === 'number') return String(value)
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

export function toCsv(d: SettlementData): string {
  const t = UI.settlement
  const rows: (string | number)[][] = [
    [t.csvMonth, d.month],
    [t.jobCount, d.sales.count],
    [t.salesTotal, d.sales.total],
    [t.supply, d.sales.supply],
    [t.sale, d.ledger.sale],
    [t.purchase, d.ledger.purchase],
    [t.payment, d.ledger.payment],
    [t.receipt, d.ledger.receipt],
    [t.profit, profit(d)],
    [],
    [t.assignee, t.count, t.revenue],
    ...d.byAssignee.map((a) => [personName(a.name), a.count, a.total]),
    [],
    [t.crew, t.count],
    ...d.byCrew.map((c) => [personName(c.name), c.count]),
    ...(d.people
      ? [
          [],
          [t.team, t.consultCount, t.revenue, t.installCount, t.fee],
          ...teams(d.people).map((x) => [teamName(x.role), x.count, x.total, x.jobs, x.fee]),
          [],
          [t.name, t.team, t.consultCount, t.revenue, t.installCount, t.fee],
          ...d.people.map((x) => [personName(x.name), teamName(x.role), x.count, x.total, x.jobs, x.fee]),
        ]
      : []),
    [],
    [t.doneOn, t.customer, t.assignee, t.crew, t.amount],
    ...d.jobs.map((j) => [
      j.date,
      j.customerName,
      personName(j.assigneeName),
      j.crewNames.length > 0 ? j.crewNames.join('·') : t.noOne,
      j.total,
    ]),
  ]
  // BOM이 있어야 엑셀이 한글을 UTF-8로 읽는다
  return '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n')
}
