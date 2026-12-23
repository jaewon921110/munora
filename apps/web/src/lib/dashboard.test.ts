import { describe, expect, it } from 'vitest'
import { buckets, expiryText, periodOf, periodTitle, shiftPeriod, shortWon, total, upcoming, type SalesDay } from './dashboard'
import type { Schedule } from './schedule'

const TODAY = '2026-12-23'
const DAYS: SalesDay[] = [
  { date: '2025-12-31', count: 1, supply: 500_000, cost: 100_000, costMissing: 0 },
  { date: '2026-03-10', count: 2, supply: 3_000_000, cost: 2_100_000, costMissing: 1 },
]

describe('매출 묶기', () => {
  it('월 보기는 고른 해의 12칸이고 빈 달은 0이다', () => {
    const list = buckets(DAYS, 'month', periodOf(TODAY), TODAY)
    expect(list).toHaveLength(12)
    expect(list[2]).toEqual({ key: '2026-03', label: '3월', count: 2, supply: 3_000_000, profit: 900_000, costMissing: 1 })
    expect(list[0]).toMatchObject({ count: 0, supply: 0, profit: 0 })
    expect(total(list)).toEqual({ count: 2, supply: 3_000_000, profit: 900_000, costMissing: 1 })
  })

  it('지난해로 옮기면 12월 31일 완료가 보인다', () => {
    const p = shiftPeriod({ year: 2026, month: 1 }, 'month', -1)
    expect(p).toEqual({ year: 2025, month: 1 })
    expect(buckets(DAYS, 'month', p, TODAY)[11]?.supply).toBe(500_000)
  })

  it('일 보기는 그 달의 날수만큼이고 해를 넘겨 옮긴다', () => {
    expect(buckets(DAYS, 'day', { year: 2026, month: 2 }, TODAY)).toHaveLength(28)
    expect(buckets(DAYS, 'day', { year: 2026, month: 3 }, TODAY)[9]).toMatchObject({ key: '2026-03-10', label: '10일', count: 2 })
    expect(shiftPeriod({ year: 2026, month: 1 }, 'day', -1)).toEqual({ year: 2025, month: 12 })
  })

  it('연 보기는 첫 기록의 해부터 올해까지다', () => {
    expect(buckets(DAYS, 'year', periodOf(TODAY), TODAY).map((b) => b.key)).toEqual(['2025', '2026'])
    expect(buckets([], 'year', periodOf(TODAY), TODAY).map((b) => b.key)).toEqual(['2026'])
  })

  it('원가를 못 보면 이익은 null이다', () => {
    const hidden = DAYS.map((d) => ({ ...d, cost: null, costMissing: null }))
    expect(total(buckets(hidden, 'year', periodOf(TODAY), TODAY))).toEqual({ count: 3, supply: 3_500_000, profit: null, costMissing: 0 })
  })

  it('기간 제목', () => {
    const p = { year: 2026, month: 3 }
    expect([periodTitle('day', p), periodTitle('month', p), periodTitle('year', p)]).toEqual(['2026년 3월', '2026년', '전체 기간'])
  })
})

describe('대시보드 표시', () => {
  it('큰 금액은 만원으로 줄인다', () => {
    expect([12_400_000, 9_999, -1_234_000, 0].map(shortWon)).toEqual(['1,240만원', '9,999원', '-123만원', '0원'])
  })

  it('취소한 일정은 빼고 시간 미정은 뒤에 둔다', () => {
    const row = (id: string, atTime: string | null, cancelledAt: string | null = null) =>
      ({ id, onDate: TODAY, atTime, cancelledAt }) as Schedule
    const list = [row('a', null), row('b', '14:00'), row('c', '10:00', '2026-12-23T00:00:00Z')]
    expect(upcoming(list).map((s) => s.id)).toEqual(['b', 'a'])
  })

  it('지난 승인 링크는 만료됨', () => {
    const now = new Date('2026-12-23T09:00:00+09:00')
    expect(expiryText('2026-12-23T08:00:00+09:00', now)).toBe('만료됨')
    expect(expiryText('2026-12-25T12:00:00+09:00', now)).toBe('12/25 만료')
  })
})
