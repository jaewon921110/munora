import { describe, expect, it } from 'vitest'
import { parsePriceList, price, type Context, type Selection } from './index.ts'
import { LEGACY } from './legacy.fixture.ts'

// 기대값은 기존 앱 자체 검사(_legacy-jungmun/tests/selftest.js:17-35)와 같다.
// 현금 결제 부가세 0 사례(:20-23)는 옮기지 않는다(스펙 결정).
const BASE: Selection = {
  productId: 't1',
  options: { color: ['c1'], glass: ['g1'], design: ['s1'], handle: ['h1'], extra: ['e1'] },
  areaId: 'r1',
  custom: [],
  discountPct: 0,
}
const CTX: Context = { widthMm: 1200, heightMm: 2300, qty: { handle_leaves: 1 }, flags: [] }

const run = (s: Partial<Selection> = {}, c: Partial<Context> = {}) => price(LEGACY, { ...BASE, ...s }, { ...CTX, ...c })
const opts = (o: Selection['options']) => ({ options: { ...BASE.options, ...o } })
const amountOf = (q: ReturnType<typeof price>, refId: string) =>
  q.items.filter((i) => i.refId === refId).reduce((s, i) => s + i.amount, 0)

describe('기존 앱 기대값', () => {
  it('기본 가격표가 검증을 통과한다', () => {
    expect(() => parsePriceList(LEGACY)).not.toThrow()
  })

  it('기본 상태: 공급가 1,550,000 · 부가세 155,000 · 합계 1,705,000', () => {
    const q = run()
    expect([q.supply, q.vat, q.total]).toEqual([1_550_000, 155_000, 1_705_000])
  })

  it('할인율 10% → 1,395,000, 99% → 상한 50% → 775,000', () => {
    expect(run({ discountPct: 10 }).supply).toBe(1_395_000)
    expect(run({ discountPct: 99 }).supply).toBe(775_000)
  })

  it('직접 입력 ×2 → 1,580,000', () => {
    expect(run({ custom: [{ name: '보강', qty: 2, price: 15_000 }] }).supply).toBe(1_580_000)
  })

  it('자동 3연동 + 댐퍼 → 패키지 할인 50,000', () => {
    const q = run({ productId: 't6', ...opts({ extra: ['e1', 'e8'] }) })
    expect(q.promos.find((p) => p.refId === 'p1')?.amount).toBe(-50_000)
  })

  it('손잡이 단 문짝 2개 → 80,000', () => {
    expect(amountOf(run({}, { qty: { handle_leaves: 2 } }), 'h1')).toBe(80_000)
  })

  it('유리 두 종류 → 종류마다 한 번', () => {
    const q = run(opts({ glass: ['g1', 'g3'] }))
    expect([amountOf(q, 'g1'), amountOf(q, 'g3')]).toEqual([60_000, 90_000])
  })

  it('고시 막판 150,000, 치수가 커져도 유리+고시 210,000', () => {
    expect(amountOf(run({}, { flags: ['kick'] }), 'k1')).toBe(150_000)
    const big = run({}, { flags: ['kick'], widthMm: 2400, heightMm: 2600 })
    expect(amountOf(big, 'g1') + amountOf(big, 'k1')).toBe(210_000)
  })

  it('m당 단가 33,333 × 1.25m → 41,666', () => {
    const doc = structuredClone(LEGACY)
    const rail = doc.options.find((o) => o.id === 'e4')
    if (rail) rail.price = 33_333
    const q = price(doc, { ...BASE, options: { ...BASE.options, rail: ['e4'] } }, { ...CTX, widthMm: 1250 })
    expect(amountOf(q, 'e4')).toBe(41_666)
  })

  it('최소 금액 할인: 소계 정확히 3,000,000이면 적용, 1원 모자라면 미적용', () => {
    const at = run({ custom: [{ name: '추가', qty: 1, price: 1_450_000 }] })
    expect([at.subtotal, at.promoTotal, at.supply]).toEqual([3_000_000, -100_000, 2_900_000])
    const below = run({ custom: [{ name: '추가', qty: 1, price: 1_449_999 }] })
    expect([below.promoTotal, below.supply]).toEqual([0, 2_999_999])
  })
})
