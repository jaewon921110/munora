import { describe, expect, it } from 'vitest'
import { banner, monthName, monthOptions, prevMonth, profit, seenOf, teams, toCsv, type Settlement, type SettlementData } from './settlement'

const job = { date: '2026-11-03', customerName: '고객P', assigneeName: '', crewNames: ['가시공', '나시공'], total: 4_400_000 }
const data: SettlementData = {
  month: '2026-11',
  sales: { count: 2, supply: 6_000_000, total: 6_600_000 },
  ledger: { purchase: 1_000_000, payment: 400_000, sale: 200_000, receipt: 0 },
  byAssignee: [{ name: '이담당', count: 1, total: 4_400_000 }, { name: '', count: 1, total: 2_200_000 }],
  byCrew: [{ name: '가시공', count: 2 }],
  jobs: [job],
}
const open = (month: string, today: string): Settlement => ({ month, today, data, closed: null, closedMonths: [] })

describe('정산 계산', () => {
  it('손익은 시공 매출 + 거래처 매출 − 매입이고 지급·입금은 넣지 않는다', () => {
    expect(profit(data)).toBe(6_600_000 + 200_000 - 1_000_000)
  })

  it('달을 옮기고 이름을 만든다', () => {
    expect(prevMonth('2027-01')).toBe('2026-12')
    expect(monthName('2026-11')).toBe('11월')
  })

  it('달 선택은 이번 달과 지난 24개월, 더 오래된 마감 달', () => {
    const months = monthOptions('2026-12-03', ['2020-03', '2026-11'])
    expect(months.slice(0, 2)).toEqual(['2026-12', '2026-11'])
    expect(months).toHaveLength(26)
    expect(months.at(-1)).toBe('2020-03')
    expect(monthOptions('', [])).toEqual([])
    expect(monthOptions('2020-02-01', ['2019-12'])).toEqual(['2020-02', '2020-01'])
  })

  it('안내 줄', () => {
    expect(banner(open('2026-12', '2026-12-03'))).toBe('아직 끝나지 않았습니다. 다음 달 1일부터 마감할 수 있습니다.')
    expect(banner(open('2026-11', '2026-12-07'))).toBe('11월 정산 기간입니다(매월 1~7일).')
    expect(banner(open('2026-11', '2026-12-08'))).toBe('마감되지 않았습니다.')
    expect(banner(open('2026-10', '2026-12-03'))).toBe('마감되지 않았습니다.')
    const closed = { at: '2026-12-02T01:00:00Z', byName: '김사장', note: '확인' }
    expect(banner({ ...open('2026-11', '2026-12-03'), closed })).toBe('마감했습니다 · 김사장 · 2026-12-02 · 확인')
    expect(banner({ ...open('2026-11', '2026-12-03'), closed: { ...closed, note: '' } }))
      .toBe('마감했습니다 · 김사장 · 2026-12-02')
  })

  it('화면이 보던 값', () => {
    expect(seenOf(data)).toEqual({ count: 2, total: 6_600_000, purchase: 1_000_000, payment: 400_000, sale: 200_000, receipt: 0 })
  })
})

const people: NonNullable<SettlementData['people']> = [
  { name: '이영업', role: 'counselor', count: 2, total: 6_600_000, jobs: 0, fee: 0 },
  { name: '가시공', role: 'staff', count: 0, total: 0, jobs: 2, fee: 80_001 },
  { name: '나시공', role: 'staff', count: 0, total: 0, jobs: 1, fee: 30_000 },
  { name: '', role: null, count: 0, total: 0, jobs: 0, fee: 5_000 },
]

describe('팀별 실적', () => {
  it('마감할 때 보던 작업비 버전도 보낸다', () => {
    expect(seenOf(data, '7:3')).toMatchObject({ count: 2, version: '7:3' })
  })

  it('역할로 묶어 더하고, 팀이 없는 줄은 끝에 둔다', () => {
    expect(teams(people)).toEqual([
      { role: 'counselor', count: 2, total: 6_600_000, jobs: 0, fee: 0 },
      { role: 'staff', count: 0, total: 0, jobs: 3, fee: 110_001 },
      { role: null, count: 0, total: 0, jobs: 0, fee: 5_000 },
    ])
  })

  it('CSV에 팀별·개인별 줄을 담는다', () => {
    const csv = toCsv({ ...data, people })
    expect(csv).toContain('팀,상담,매출,시공,작업비\r\n영업팀,2,6600000,0,0\r\n시공팀,0,0,3,110001\r\n팀 없음,0,0,0,5000')
    expect(csv).toContain('이름,팀,상담,매출,시공,작업비\r\n이영업,영업팀,2,6600000,0,0')
    expect(csv).toContain('담당 없음,팀 없음,0,0,0,5000')
  })
})

describe('CSV', () => {
  it('BOM을 붙이고 화면의 값을 담는다', () => {
    const csv = toCsv(data)
    expect(csv.startsWith('\uFEFF')).toBe(true)
    expect(csv).toContain('정산 월,2026-11')
    expect(csv).toContain('손익(추정),5800000')
    expect(csv).toContain('상담 담당,건수,매출\r\n이담당,1,4400000\r\n담당 없음,1,2200000')
    expect(csv).toContain('시공 담당,건수\r\n가시공,2')
    expect(csv).toContain('2026-11-03,고객P,담당 없음,가시공·나시공,4400000')
  })

  it('글자 칸은 수식이 되지 않고 음수 금액은 숫자 그대로다', () => {
    const csv = toCsv({ ...data, jobs: [{ ...job, customerName: '=HYPERLINK("x")' }] })
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
    for (const bad of ['+1', '-1', '@a', '\t=1']) {
      expect(toCsv({ ...data, jobs: [{ ...job, customerName: bad }] })).toContain(`,'${bad},`)
    }
    expect(toCsv({ ...data, jobs: [{ ...job, customerName: '김, 고객' }] })).toContain(',"김, 고객",')
    const loss = { ...data, sales: { ...data.sales, total: 0 } }
    expect(toCsv(loss)).toContain('손익(추정),-800000')
  })
})
