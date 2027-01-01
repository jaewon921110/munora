import { describe, expect, it } from 'vitest'
import { PricingError, price, type Context, type PriceList, type Selection } from './index.ts'
import { customLines, fillPercent, type LineItem } from './price.ts'

function doc(): PriceList {
  return {
    version: 1,
    settings: { vatRatePct: 10, vatDisplay: 'exclusive', maxDiscountPct: 50, discountWarnPct: 20, costEstimatePct: 60 },
    products: [
      { id: 't1', name: '3연동', price: 1_000_000, cost: 600_000, leaves: 3, auto: false,
        groupIds: ['color', 'handle', 'glass', 'extra', 'rail', 'pct'], disabledOptionIds: ['e5'] },
    ],
    groups: [
      { id: 'color', name: '색상', select: 'single', required: true, unit: 'fixed' },
      { id: 'handle', name: '손잡이', select: 'single', required: false, unit: 'per_qty', qtyBasis: 'handle_leaves' },
      { id: 'glass', name: '유리', select: 'multi', required: false, unit: 'fixed' },
      { id: 'extra', name: '부가', select: 'multi', required: false, unit: 'fixed' },
      { id: 'rail', name: '레일', select: 'multi', required: false, unit: 'per_length' },
      { id: 'pct', name: '비율', select: 'single', required: false, unit: 'percent' },
      { id: 'other', name: '연결 안 됨', select: 'single', required: false, unit: 'fixed' },
    ],
    options: [
      { id: 'c1', groupId: 'color', name: '화이트', price: 0, cost: 0 },
      { id: 'c2', groupId: 'color', name: '블랙', price: 60_000, cost: 30_000 },
      { id: 'h1', groupId: 'handle', name: '바형', price: 40_000, cost: 20_000 },
      { id: 'g1', groupId: 'glass', name: '투명', price: 60_000, cost: 30_000 },
      { id: 'g3', groupId: 'glass', name: '샤틴', price: 90_000, cost: 50_000 },
      { id: 'e1', groupId: 'extra', name: '시공비', price: 200_000, cost: 100_000 },
      { id: 'e5', groupId: 'extra', name: '자동문 센서', price: 150_000, cost: 90_000 },
      { id: 'e4', groupId: 'rail', name: '하부레일', price: 33_333, cost: 10_000 },
      { id: 'q1', groupId: 'pct', name: '할증 10%', price: 10, cost: 0 },
      { id: 'x1', groupId: 'other', name: '다른 상품용', price: 1, cost: 0 },
    ],
    autoItems: [
      { id: 'k1', name: '고시 막판', price: 150_000, cost: 80_000, unit: 'fixed',
        when: { match: 'all', conds: [{ type: 'context_flag', flag: 'kick' }] } },
    ],
    promos: [],
    areas: [{ id: 'r1', name: '서울', fee: 50_000 }, { id: 'r0', name: '없음', fee: 0 }],
  }
}

function sel(options: Record<string, string[]> = {}, extra: Partial<Selection> = {}): Selection {
  return { productId: 't1', options: { color: ['c1'], ...options }, areaId: null, custom: [], discountPct: 0, ...extra }
}
const ctx = (extra: Partial<Context> = {}): Context => ({ widthMm: 1200, heightMm: 2300, qty: {}, flags: [], ...extra })

function codeOf(fn: () => unknown): string | null {
  try {
    fn()
    return null
  } catch (e) {
    return e instanceof PricingError ? e.code : 'not-pricing-error'
  }
}

const amountOf = (q: ReturnType<typeof price>, refId: string) =>
  q.items.filter((i) => i.refId === refId).reduce((s, i) => s + i.amount, 0)

describe('price: 항목', () => {
  it('고정: 상품 + 고정 옵션', () => {
    const q = price(doc(), sel({ color: ['c2'] }), ctx())
    expect(q.subtotal).toBe(1_060_000)
    expect(q.items).toHaveLength(2)
    expect(q.items[0]).toMatchObject({ kind: 'product', refId: 't1', amount: 1_000_000 })
  })

  it('수량당: handle_leaves 값으로 곱한다', () => {
    expect(amountOf(price(doc(), sel({ handle: ['h1'] }), ctx({ qty: { handle_leaves: 2 } })), 'h1')).toBe(80_000)
  })

  it('수량당: 문맥에 값이 없으면 상품 문짝 수', () => {
    expect(amountOf(price(doc(), sel({ handle: ['h1'] }), ctx()), 'h1')).toBe(120_000)
  })

  it('길이당: 폭 m당, 원 미만 반올림', () => {
    expect(amountOf(price(doc(), sel({ rail: ['e4'] }), ctx({ widthMm: 1250 })), 'e4')).toBe(41_666)
  })

  it('복수 선택: 옵션마다 한 줄', () => {
    const q = price(doc(), sel({ glass: ['g1', 'g3'] }), ctx())
    expect(amountOf(q, 'g1')).toBe(60_000)
    expect(amountOf(q, 'g3')).toBe(90_000)
    expect(q.items.filter((i) => i.kind === 'option')).toHaveLength(3)
  })

  it('자동 항목: 문맥 표시가 있을 때만', () => {
    expect(amountOf(price(doc(), sel(), ctx({ flags: ['kick'] })), 'k1')).toBe(150_000)
    expect(price(doc(), sel(), ctx()).items.some((i) => i.refId === 'k1')).toBe(false)
  })

  it('출장 지역: 미선택·0원이면 줄 없음', () => {
    expect(price(doc(), sel(), ctx()).items.some((i) => i.kind === 'area')).toBe(false)
    expect(price(doc(), sel({}, { areaId: 'r0' }), ctx()).items.some((i) => i.kind === 'area')).toBe(false)
    expect(amountOf(price(doc(), sel({}, { areaId: 'r1' }), ctx()), 'r1')).toBe(50_000)
  })

  it('직접 입력: 수량 × 단가, 원가 없으면 60% 추정', () => {
    const q = price(doc(), sel({}, { custom: [{ name: '보강', qty: 2, price: 15_000 }] }), ctx())
    const line = q.items.find((i) => i.kind === 'custom')
    expect(line).toMatchObject({ amount: 30_000, cost: 18_000, costEstimated: true, quantity: 2 })
    expect(q.warnings).toContainEqual({ code: 'cost_estimated', count: 1 })
  })

  it('원가를 다 넣었으면 cost_estimated 경고 없음', () => {
    expect(price(doc(), sel(), ctx()).warnings.some((w) => w.code === 'cost_estimated')).toBe(false)
  })

  it('비율: 비율 아닌 항목 합의 N%', () => {
    const q = price(doc(), sel({ color: ['c2'], pct: ['q1'] }), ctx())
    expect(amountOf(q, 'q1')).toBe(106_000)
    expect(q.subtotal).toBe(1_166_000)
  })
})

describe('price: 선택 오류', () => {
  it.each<[string, Selection, string]>([
    ['없는 상품', { ...sel(), productId: 'nope' }, 'unknown_product'],
    ['없는 옵션', sel({ glass: ['nope'] }), 'unknown_option'],
    ['상품에서 끈 옵션', sel({ extra: ['e5'] }), 'option_not_allowed'],
    ['연결 안 된 그룹의 옵션', sel({ other: ['x1'] }), 'option_not_allowed'],
    ['다른 그룹 옵션을 넣음', sel({ glass: ['c2'] }), 'option_not_allowed'],
    ['단일 그룹에 2개', sel({ color: ['c1', 'c2'] }), 'too_many_options'],
    ['필수 그룹 비어 있음', sel({ color: [] }), 'required_missing'],
    ['없는 지역', sel({}, { areaId: 'nope' }), 'invalid_input'],
  ])('%s → %s', (_n, s, code) => {
    expect(codeOf(() => price(doc(), s, ctx()))).toBe(code)
  })

  it.each<[string, Selection, Context]>([
    ['폭 음수', sel(), ctx({ widthMm: -1 })],
    ['폭 NaN', sel(), ctx({ widthMm: Number.NaN })],
    ['문짝 수 소수', sel(), ctx({ qty: { leaves: 1.5 } })],
    ['직접 입력 수량 0', sel({}, { custom: [{ name: 'a', qty: 0, price: 1 }] }), ctx()],
    ['직접 입력 단가 음수', sel({}, { custom: [{ name: 'a', qty: 1, price: -1 }] }), ctx()],
    ['직접 입력 단가 Infinity', sel({}, { custom: [{ name: 'a', qty: 1, price: Number.POSITIVE_INFINITY }] }), ctx()],
    ['할인율 NaN', sel({}, { discountPct: Number.NaN }), ctx()],
  ])('%s → invalid_input', (_n, s, c) => {
    expect(codeOf(() => price(doc(), s, c))).toBe('invalid_input')
  })
})

describe('price: 프로모션·할인·부가세', () => {
  const always = { match: 'all', conds: [{ type: 'always' }] } as PriceList['promos'][number]['when']
  // 소계 1,550,000: 상품 1,000,000 + 직접 입력 550,000
  const big = sel({}, { custom: [{ name: '추가', qty: 1, price: 550_000, cost: 0 }] })

  it('정액 프로모션: 자동문 + 옵션 조건', () => {
    const d = doc()
    d.products.push({ ...d.products[0], id: 't6', auto: true })
    d.options.push({ id: 'e8', groupId: 'extra', name: '댐퍼', price: 80_000, cost: 40_000 })
    d.promos.push({ id: 'p1', name: '패키지', kind: 'amount', value: 50_000,
      when: { match: 'all', conds: [{ type: 'product_flag', flag: 'auto' }, { type: 'option', optionId: 'e8' }] } })
    const q = price(d, { ...sel({ extra: ['e8'] }), productId: 't6' }, ctx())
    expect(q.promos).toEqual([expect.objectContaining({ kind: 'promo', refId: 'p1', amount: -50_000, cost: 0 })])
    expect(q.promoTotal).toBe(-50_000)
    expect(price(d, { ...sel(), productId: 't6' }, ctx()).promos).toEqual([])
  })

  it('정률 프로모션: 할인 전 소계 기준', () => {
    const d = doc()
    d.promos.push({ id: 'p4', name: '5%', kind: 'percent', value: 5, when: always })
    expect(price(d, big, ctx()).promoTotal).toBe(-77_500)
  })

  it('상담자 할인율: 상한으로 자르고 음수는 0', () => {
    expect(price(doc(), { ...big, discountPct: 10 }, ctx()).discount).toBe(155_000)
    expect(price(doc(), { ...big, discountPct: 99 }, ctx()).discount).toBe(775_000)
    expect(price(doc(), { ...big, discountPct: -5 }, ctx()).discount).toBe(0)
  })

  it('부가세 10%, 표시 방식은 금액을 바꾸지 않는다', () => {
    const q = price(doc(), big, ctx())
    expect([q.supply, q.vat, q.total]).toEqual([1_550_000, 155_000, 1_705_000])
    const d = doc()
    d.settings.vatDisplay = 'inclusive'
    const r = price(d, big, ctx())
    expect([r.supply, r.vat, r.total]).toEqual([1_550_000, 155_000, 1_705_000])
  })

  it('할인이 금액보다 크면 공급가 0에서 멈추고 경고', () => {
    const d = doc()
    d.products[0].price = 100_000
    d.promos.push({ id: 'p', name: '큰 할인', kind: 'amount', value: 150_000, when: always })
    const q = price(d, sel(), ctx())
    expect([q.supply, q.vat, q.total]).toEqual([0, 0, 0])
    expect(q.warnings).toContainEqual({ code: 'discount_exceeds_amount' })
  })

  it('할인 합계 경고: 할인 전 소계의 20% 초과만', () => {
    const over = (pct: number) => price(doc(), { ...sel(), discountPct: pct }, ctx()).warnings.some((w) => w.code === 'discount_over_threshold')
    expect(over(21)).toBe(true)
    expect(over(20)).toBe(false)
  })
})

describe('price: 최종 리뷰 수정', () => {
  it('복수 선택에 같은 옵션을 두 번 넣으면 invalid_input', () => {
    expect(codeOf(() => price(doc(), sel({ glass: ['g1', 'g1'] }), ctx()))).toBe('invalid_input')
  })

  it('길이당: 정수로 곱한 뒤 한 번 반올림(500원 × 1001mm = 501)', () => {
    const d = doc()
    const rail = d.options.find((o) => o.id === 'e4')
    if (rail) Object.assign(rail, { price: 500, cost: 300 })
    const q = price(d, sel({ rail: ['e4'] }), ctx({ widthMm: 1001 }))
    expect(q.items.find((i) => i.refId === 'e4')).toMatchObject({ amount: 501, cost: 300 })
  })

  it('금액이 안전한 정수를 넘으면 invalid_input', () => {
    const big = sel({}, { custom: [{ name: '큰 금액', qty: 2, price: 9e15 }] })
    expect(codeOf(() => price(doc(), big, ctx()))).toBe('invalid_input')
  })

  it('검증하지 않은 문서도 price가 검사한다', () => {
    const d = doc()
    d.products[0].groupIds = ['color', 'color']
    expect(codeOf(() => price(d, sel(), ctx()))).toBe('invalid_doc')
  })
})

describe('추정 원가 반올림', () => {
  it('정확히 0.5원이 되는 비율 항목의 추정 원가는 올린다(250 × 68% × 95% = 161.5)', () => {
    const line: LineItem = { kind: 'option', refId: 'x', name: 'x', quantity: 1, amount: 0, cost: 0, costEstimated: true }
    const rule = { price: 68 } as Parameters<typeof fillPercent>[1][number]['rule']
    fillPercent([{ ...line, refId: 'base', amount: 250 }, line], [{ line, rule }], 95)
    expect(line).toMatchObject({ amount: 170, cost: 162 })
  })
})

describe('큰 금액의 추정 원가', () => {
  it('중간 곱이 2^53을 넘어도 1원이 틀리지 않는다', () => {
    const [line] = customLines([{ name: 'x', qty: 999, price: 999_999_998_428 }], 95)
    expect(line.cost).toBe(949_049_998_508_093)
  })
})

describe('price: 실측 치수 추가금', () => {
  const sized = (): PriceList => {
    const d = doc()
    Object.assign(d.products[0] ?? {}, { widthExtra: { baseMm: 1200, price: 15_000, cost: 10_000 }, heightExtra: { baseMm: 2200, price: 20_000 } })
    return d
  }
  const extras = (widthMm: number, heightMm = 2200) =>
    price(sized(), sel(), ctx({ widthMm, heightMm })).items.filter((i) => i.kind === 'auto').map((i) => [i.quantity, i.amount, i.cost])

  it('기본 치수까지는 붙지 않는다', () => {
    expect(extras(900)).toEqual([])
    expect(extras(1200)).toEqual([])
  })

  it('넘은 만큼 100mm 단위로 올려서 센다', () => {
    expect(extras(1201)).toEqual([[1, 15_000, 10_000]])
    expect(extras(1220)).toEqual([[1, 15_000, 10_000]])
    expect(extras(1300)).toEqual([[1, 15_000, 10_000]])
    expect(extras(1301)).toEqual([[2, 30_000, 20_000]])
  })

  it('가로와 세로를 따로 센다. 원가가 없으면 추정한다', () => {
    const q = price(sized(), sel(), ctx({ widthMm: 1220, heightMm: 2350 }))
    expect(q.items.filter((i) => i.kind === 'auto').map((i) => [i.name, i.quantity, i.amount, i.cost])).toEqual([
      ['가로 추가 (기본 1200mm, 실측 1220mm)', 1, 15_000, 10_000],
      ['세로 추가 (기본 2200mm, 실측 2350mm)', 2, 40_000, 24_000],
    ])
    expect(q.subtotal).toBe(1_055_000)
  })
})
