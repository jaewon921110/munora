import { describe, expect, it } from 'vitest'
import { PricingError, price, priceQuote } from './index.ts'
import { golden, qdoc } from './quote.fixture.ts'

function codeOf(fn: () => unknown): string | null {
  try {
    fn()
    return null
  } catch (e) {
    return e instanceof PricingError ? e.code : 'not-pricing-error'
  }
}

describe('priceQuote: 여러 문 견적', () => {
  it('골든: 문 2개 + 출장비 + 직접 입력', () => {
    const q = priceQuote(qdoc(), golden())
    expect(q.doors.map((d) => [d.label, d.subtotal, d.promoTotal, d.net])).toEqual([
      ['현관', 1_060_000, -186_000, 874_000],
      ['거실', 500_000, -50_000, 450_000],
    ])
    expect(q.extras.map((e) => [e.kind, e.amount])).toEqual([['area', 50_000], ['custom', 30_000]])
    expect([q.base, q.discount, q.supply, q.vat, q.total]).toEqual([1_404_000, 70_200, 1_333_800, 133_380, 1_467_180])
    expect(q.cost).toBe(978_000)
    expect(q.warnings).toEqual([{ code: 'cost_estimated', count: 2 }])
  })

  it('적용 할인율은 상한으로 자른 값', () => {
    expect(priceQuote(qdoc(), golden()).discountRate).toBe(5)
    expect(priceQuote(qdoc(), { ...golden(), discountPct: 80 }).discountRate).toBe(50)
  })

  it('정액 프로모션은 문마다 1회', () => {
    expect(priceQuote(qdoc(), golden()).doors.flatMap((d) => d.promos).filter((p) => p.refId === 'pa')).toHaveLength(2)
  })

  it('정률·소계 하한 프로모션은 그 문에만', () => {
    const [entrance, living] = priceQuote(qdoc(), golden()).doors
    expect(entrance.promos.map((p) => p.refId)).toEqual(['pa', 'pb', 'pm'])
    expect(living.promos.map((p) => p.refId)).toEqual(['pa'])
  })

  it('비율 옵션은 그 문의 줄만 기준', () => {
    const g = golden()
    g.doors[0].options.pct = ['q1']
    const [entrance, living] = priceQuote(qdoc(), g).doors
    expect(entrance.items.find((i) => i.refId === 'q1')).toMatchObject({ amount: 106_000 })
    expect(living.items.some((i) => i.refId === 'q1')).toBe(false)
  })

  it('할인 경고는 계약 합계로 판정', () => {
    expect(priceQuote(qdoc(), { ...golden(), discountPct: 5 }).warnings.some((w) => w.code === 'discount_over_threshold')).toBe(false) // 306_200/1_640_000 = 18.7%
    expect(priceQuote(qdoc(), { ...golden(), discountPct: 10 }).warnings).toContainEqual({ code: 'discount_over_threshold' }) // 376_400/1_640_000 = 23.0%
  })

  it('상담자 할인은 상한으로 자른다', () => {
    expect(priceQuote(qdoc(), { ...golden(), discountPct: 80 }).discount).toBe(702_000)
  })

  it('한 문이 0원으로 깎여도 다른 문은 그대로', () => {
    const d = qdoc()
    d.products[1].price = 30_000
    const q = priceQuote(d, golden())
    expect(q.doors[0].net).toBe(874_000)
    expect(q.doors[1]).toMatchObject({ subtotal: 30_000, promoTotal: -50_000, net: 0 })
    expect(q.base).toBe(954_000)
    expect(q.warnings).toContainEqual({ code: 'discount_exceeds_amount', count: 1 })
  })

  it('문 1개가 0원으로 잘리면 금액은 price()와 같고 경고에만 count가 붙는다', () => {
    // 거실(p2 30_000) + 정액 5만 → 0원으로 잘림. price()는 경고에 count를 붙이지 않는다(기존 시험이 고정).
    const d = qdoc()
    d.products[1].price = 30_000
    const door = { label: '거실', productId: 'p2', options: { color: ['c1'] }, context: { widthMm: 900, heightMm: 2100, qty: {}, flags: [] } }
    const q = priceQuote(d, { doors: [door], areaId: null, custom: [], discountPct: 0 })
    const p = price(d, { productId: 'p2', options: { color: ['c1'] }, areaId: null, custom: [], discountPct: 0 }, door.context)
    expect(q.doors[0].items).toEqual(p.items)
    expect(q.doors[0].promos).toEqual(p.promos)
    expect([q.discount, q.supply, q.vat, q.total, q.cost]).toEqual([p.discount, p.supply, p.vat, p.total, p.cost])
    expect(q.warnings).toContainEqual({ code: 'discount_exceeds_amount', count: 1 })
    expect(p.warnings).toContainEqual({ code: 'discount_exceeds_amount' })
    expect(p.warnings.some((w) => w.code === 'discount_exceeds_amount' && w.count !== undefined)).toBe(false)
  })

  it('같은 문 두 개', () => {
    const g = golden()
    g.doors = [g.doors[0], g.doors[0]]
    const q = priceQuote(qdoc(), g)
    expect(q.doors).toHaveLength(2)
    expect(q.doors.map((d) => d.net)).toEqual([874_000, 874_000])
    expect(q.doors.flatMap((d) => d.promos).filter((p) => p.refId === 'pa')).toHaveLength(2)
  })

  it('출장 지역 0원·미선택이면 extras에 area 줄 없음', () => {
    const d = qdoc()
    d.areas.push({ id: 'r0', name: '출장비 없음', fee: 0 })
    expect(priceQuote(d, { ...golden(), areaId: null }).extras.some((e) => e.kind === 'area')).toBe(false)
    expect(priceQuote(d, { ...golden(), areaId: 'r0' }).extras.some((e) => e.kind === 'area')).toBe(false)
  })

  it('문이 하나이고 출장비·직접 입력이 없으면 price()와 같다', () => {
    for (const pct of [0, 5, 10, 80]) {
      const door = golden().doors[0]
      const q = priceQuote(qdoc(), { doors: [door], areaId: null, custom: [], discountPct: pct })
      const p = price(qdoc(), { productId: door.productId, options: door.options, areaId: null, custom: [], discountPct: pct }, door.context)
      expect([q.discount, q.supply, q.vat, q.total, q.cost]).toEqual([p.discount, p.supply, p.vat, p.total, p.cost])
      expect(q.doors[0].items).toEqual(p.items)
      expect(q.doors[0].promos).toEqual(p.promos)
      expect(q.warnings).toEqual(p.warnings)
    }
  })

  it('안전한 정수를 넘으면 invalid_input', () => {
    const d = qdoc()
    d.products[0].price = 2 ** 52
    const g = golden()
    g.doors = [g.doors[0], g.doors[0], g.doors[0]]
    expect(codeOf(() => priceQuote(d, g))).toBe('invalid_input')
  })

  it.each<[string, (g: ReturnType<typeof golden>) => void, string]>([
    // 오류는 두 번째 문(거실)에 넣는다: 첫 문이 멀쩡해도 같은 코드가 나와야 한다
    ['없는 상품', (g) => { g.doors[1].productId = 'nope' }, 'unknown_product'],
    ['상품에서 못 고르는 옵션', (g) => { g.doors[1].options.pct = ['q1'] }, 'option_not_allowed'],
    ['문 0개', (g) => { g.doors = [] }, 'invalid_input'],
    ['없는 지역', (g) => { g.areaId = 'nope' }, 'invalid_input'],
  ])('%s → %s', (_n, mutate, code) => {
    const g = golden()
    mutate(g)
    expect(codeOf(() => priceQuote(qdoc(), g))).toBe(code)
  })
})

describe('개수 입력 옵션(per_count)', () => {
  const doc = () => {
    const d = qdoc()
    d.groups.push({ id: 'n', name: '개수', select: 'multi', required: false, unit: 'per_count' })
    d.options.push({ id: 'band', groupId: 'n', name: '띠부착', price: 10_000, cost: 3_000 })
    d.products[0].groupIds.push('n')
    return d
  }
  const input = (counts?: Record<string, number>) => {
    const q = golden()
    q.doors[0].options.n = ['band']
    if (counts) q.doors[0].counts = counts
    return q
  }
  const band = (counts?: Record<string, number>) => priceQuote(doc(), input(counts)).doors[0].items.find((i) => i.refId === 'band')

  it('판매가와 원가에 개수를 곱한다', () => {
    expect(band({ band: 4 })).toMatchObject({ quantity: 4, amount: 40_000, cost: 12_000 })
  })

  it('개수를 안 적으면 1이고, 안 고른 옵션의 개수는 무시한다', () => {
    expect(band()).toMatchObject({ quantity: 1, amount: 10_000 })
    expect(band({ other: 7 })).toMatchObject({ quantity: 1 })
  })

  it.each([0, 1.5, 1000])('개수 %s은 받지 않는다', (n) => {
    expect(codeOf(() => priceQuote(doc(), input({ band: n })))).toBe('invalid_input')
  })

  it('자동 항목에는 개수 입력 단위를 쓸 수 없다', () => {
    const d = doc()
    d.autoItems.push({ id: 'a', name: 'A', price: 1, unit: 'per_count', when: { match: 'all', conds: [] } })
    expect(codeOf(() => priceQuote(d, golden()))).toBe('unsupported_rule')
  })
})
