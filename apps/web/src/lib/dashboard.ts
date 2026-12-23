// 대시보드의 순수 계산. 날짜는 'YYYY-MM-DD' 글자(업체 달력)다.
import { UI } from '../messages'
import { byDate, monthDay, shiftMonth, today, type Schedule } from './schedule'

// 서버 함수 dashboard_todo의 결과 그대로
export interface DashboardTodo {
  today: string | null
  overdue: { scheduleId: string; consultId: string; customerName: string; onDate: string }[]
  unscheduled: { consultId: string; customerName: string }[]
  revisions: { quoteId: string; customerName: string }[]
  expiring: { quoteId: string; customerName: string; expiresAt: string }[]
  fresh: { consultId: string; customerName: string; createdOn: string }[]
  schedules: Schedule[]
}

// 서버 함수 dashboard_sales의 결과 그대로. 원가를 볼 권한이 없으면 cost·costMissing이 null이다.
export interface SalesDay {
  date: string
  count: number
  supply: number
  cost: number | null
  costMissing: number | null
}

export interface Sales {
  today: string
  days: SalesDay[]
}

export type SalesView = 'day' | 'month' | 'year'

export interface Period {
  year: number
  month: number
}

export interface Totals {
  count: number
  supply: number
  profit: number | null
  costMissing: number
}

export interface Bucket extends Totals {
  key: string
  label: string
}

const pad = (n: number) => String(n).padStart(2, '0')

export function periodOf(date: string): Period {
  const [year = 0, month = 1] = date.split('-').map(Number)
  return { year, month }
}

// 일 보기는 달, 월 보기는 해를 옮긴다. 연 보기는 전 기간이라 옮기지 않는다.
export function shiftPeriod(p: Period, view: SalesView, by: number): Period {
  if (view === 'year') return p
  return shiftMonth(p, view === 'day' ? by : by * 12)
}

export function periodTitle(view: SalesView, p: Period): string {
  if (view === 'day') return UI.schedule.monthTitle(p.year, p.month)
  return view === 'month' ? UI.dashboard.yearLabel(p.year) : UI.dashboard.allTime
}

function slots(days: SalesDay[], view: SalesView, p: Period, now: string): { key: string; label: string }[] {
  if (view === 'day') {
    const length = new Date(Date.UTC(p.year, p.month, 0)).getUTCDate()
    return Array.from({ length }, (_, i) => ({ key: `${p.year}-${pad(p.month)}-${pad(i + 1)}`, label: UI.dashboard.dayLabel(i + 1) }))
  }
  if (view === 'month') {
    return Array.from({ length: 12 }, (_, i) => ({ key: `${p.year}-${pad(i + 1)}`, label: UI.dashboard.monthLabel(i + 1) }))
  }
  const years = [now, ...days.map((d) => d.date)].map((d) => periodOf(d).year)
  const first = Math.min(...years)
  return Array.from({ length: Math.max(...years) - first + 1 }, (_, i) => ({
    key: String(first + i),
    label: UI.dashboard.yearLabel(first + i),
  }))
}

// 칸마다 그 기간의 합. 이익은 원가를 볼 수 있을 때만(결과에 원가가 하나라도 있을 때) 낸다.
export function buckets(days: SalesDay[], view: SalesView, p: Period, now: string): Bucket[] {
  const hasCost = days.some((d) => d.cost !== null)
  return slots(days, view, p, now).map(({ key, label }) => {
    const mine = days.filter((d) => d.date.startsWith(key))
    const supply = mine.reduce((s, d) => s + d.supply, 0)
    return {
      key,
      label,
      count: mine.reduce((s, d) => s + d.count, 0),
      supply,
      profit: hasCost ? supply - mine.reduce((s, d) => s + (d.cost ?? 0), 0) : null,
      costMissing: mine.reduce((s, d) => s + (d.costMissing ?? 0), 0),
    }
  })
}

export function total(list: Bucket[]): Totals {
  return list.reduce<Totals>(
    (sum, b) => ({
      count: sum.count + b.count,
      supply: sum.supply + b.supply,
      profit: b.profit === null ? sum.profit : (sum.profit ?? 0) + b.profit,
      costMissing: sum.costMissing + b.costMissing,
    }),
    { count: 0, supply: 0, profit: null, costMissing: 0 },
  )
}

const comma = (n: number) => n.toLocaleString('ko-KR')

// 1만 원 이상은 만원 단위로 줄인다. 정확한 금액은 표에 있다.
export function shortWon(n: number): string {
  return Math.abs(n) >= 10_000 ? `${comma(Math.round(n / 10_000))}만${UI.pricing.unitWon}` : `${comma(n)}${UI.pricing.unitWon}`
}

// 취소 제외, 날짜 다음 시간순(미정은 뒤)
export const upcoming = (list: Schedule[]): Schedule[] => byDate(list).flatMap((g) => g.items)

export function expiryText(expiresAt: string, now: Date): string {
  const at = new Date(expiresAt)
  return at.getTime() <= now.getTime() ? UI.dashboard.expired : UI.dashboard.expiresOn(monthDay(today(at)))
}
