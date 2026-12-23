import { describe, expect, it } from 'vitest'
import { busyText, byDate, dayHeading, installBadge, monthGrid, overdue, shiftDays, shiftMonth, today, withMember, type Schedule } from './schedule'

function sch(over: Partial<Schedule> = {}): Schedule {
  return {
    id: 's1',
    consultId: 'c1',
    kind: 'install',
    onDate: '2026-12-23',
    atTime: null,
    memo: '',
    doneAt: null,
    cancelledAt: null,
    version: 1,
    customerName: '김고객',
    customerPhone: '',
    siteAddress: '',
    consultStatus: 'signed',
    crew: [],
    doors: [],
    otherInstalls: 0,
    canEdit: false,
    canAssign: false,
    canDone: false,
    canUndo: false,
    ...over,
  }
}

describe('today와 날짜 계산', () => {
  it('기기의 달력 날짜를 만든다', () => {
    expect(today(new Date(2026, 0, 5, 0, 30))).toBe('2026-01-05')
    expect(today(new Date(2026, 11, 31, 23, 59))).toBe('2026-12-31')
  })

  it('날짜와 달을 옮긴다', () => {
    expect(shiftDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(shiftDays('2027-01-01', -1)).toBe('2026-12-31')
    expect(shiftMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 })
    expect(shiftMonth({ year: 2027, month: 1 }, -1)).toEqual({ year: 2026, month: 12 })
  })

  it('목록 제목에 요일을 붙인다', () => {
    expect(dayHeading('2026-12-23')).toBe('12/23 (수)')
  })
})

describe('busyText', () => {
  it('겹치는 일정의 시간과 종류를 늘어놓는다', () => {
    expect(busyText([{ atTime: '14:00', kind: 'install' }, { atTime: null, kind: 'measure' }])).toBe('14:00 시공, 시간 미정 실측')
  })
})

describe('byDate', () => {
  it('날짜 오름차순, 같은 날은 시간순이고 시간 미정은 뒤다. 취소는 뺀다', () => {
    const groups = byDate([
      sch({ id: 'late', atTime: '14:00' }),
      sch({ id: 'none', atTime: null }),
      sch({ id: 'early', atTime: '09:00' }),
      sch({ id: 'gone', atTime: '08:00', cancelledAt: '2026-12-01T00:00:00Z' }),
      sch({ id: 'before', onDate: '2026-12-22' }),
    ])
    expect(groups.map((g) => [g.date, g.items.map((i) => i.id)])).toEqual([
      ['2026-12-22', ['before']],
      ['2026-12-23', ['early', 'late', 'none']],
    ])
  })
})

describe('overdue', () => {
  it('지난 날짜의 끝내지 않은 일정만', () => {
    const list = [
      sch({ id: 'old', onDate: '2026-12-20' }),
      sch({ id: 'done', onDate: '2026-12-20', doneAt: '2026-12-20T00:00:00Z' }),
      sch({ id: 'cancelled', onDate: '2026-12-20', cancelledAt: '2026-12-20T00:00:00Z' }),
      sch({ id: 'today', onDate: '2026-12-21' }),
    ]
    expect(overdue(list, '2026-12-21').map((s) => s.id)).toEqual(['old'])
  })
})

describe('monthGrid', () => {
  it('일요일부터 시작하는 7칸 주이고 앞뒤 달 날짜를 채운다', () => {
    const weeks = monthGrid(2026, 12)
    expect(weeks[0]?.[0]).toBe('2026-11-29')
    expect(weeks.at(-1)?.at(-1)).toBe('2027-01-02')
    expect(weeks.every((w) => w.length === 7)).toBe(true)
  })

  it('일요일에 시작하고 토요일에 끝나는 달은 빈 주를 만들지 않는다', () => {
    const weeks = monthGrid(2026, 2)
    expect(weeks).toHaveLength(4)
    expect(weeks[0]?.[0]).toBe('2026-02-01')
    expect(weeks.at(-1)?.at(-1)).toBe('2026-02-28')
  })
})

describe('withMember', () => {
  it('null이면 전부, 아니면 그 담당자의 일정만', () => {
    const list = [sch({ id: 'a', crew: [{ userId: 'u1', name: '' }] }), sch({ id: 'b' })]
    expect(withMember(list, null)).toHaveLength(2)
    expect(withMember(list, 'u1').map((s) => s.id)).toEqual(['a'])
  })
})

describe('installBadge', () => {
  const now = '2026-12-21'

  it('서명 확정 상담의 가장 이른 살아 있는 시공 일정', () => {
    const list = [
      sch({ id: 'b', onDate: '2027-01-04' }),
      sch({ id: 'a', onDate: '2026-12-28' }),
      sch({ kind: 'measure', onDate: '2026-12-22' }),
      sch({ onDate: '2026-12-22', cancelledAt: 'x' }),
      sch({ onDate: '2026-12-22', doneAt: 'x' }),
      sch({ onDate: '2026-12-10' }),
      sch({ consultId: 'other', onDate: '2026-12-22' }),
    ]
    expect(installBadge(list, 'c1', now)).toBe('시공 예정 12/28')
  })

  it.each(['open', 'done', 'closed'] as const)('상담이 %s면 없다', (consultStatus) => {
    expect(installBadge([sch({ consultStatus })], 'c1', now)).toBeNull()
  })

  it('일정이 없으면 null', () => {
    expect(installBadge([], 'c1', now)).toBeNull()
  })
})
