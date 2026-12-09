import { describe, expect, it } from 'vitest'
import { price, priceQuote, type Context, type DoorInput, type Quote, type QuoteInput, type Selection } from './index.ts'
import { LEGACY } from './legacy.fixture.ts'

// 시드 고정 난수(mulberry32). 실패하면 같은 조합이 다시 나온다.
function rng(seed: number) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function combo(r: () => number): { sel: Selection; ctx: Context } {
  const int = (max: number) => Math.floor(r() * (max + 1))
  const pick = <T,>(xs: T[]) => xs[int(xs.length - 1)]
  const product = pick(LEGACY.products)
  const ids = (group: string) =>
    LEGACY.options.filter((o) => o.groupId === group && !product.disabledOptionIds.includes(o.id)).map((o) => o.id)
  const some = (xs: string[]) => xs.filter(() => r() < 0.3)
  const glass = ids('glass')
  const sel: Selection = {
    productId: product.id,
    options: {
      color: [pick(ids('color'))],
      glass: [...new Set([pick(glass), ...(r() < 0.3 ? [pick(glass)] : [])])],
      design: [pick(ids('design'))],
      handle: [pick(ids('handle'))],
      extra: some(ids('extra')),
      rail: some(ids('rail')),
    },
    areaId: r() < 0.2 ? null : pick(LEGACY.areas).id,
    custom: Array.from({ length: int(2) }, (_, i) => ({ name: `추가${i}`, qty: 1 + int(2), price: int(500_000) })),
    discountPct: int(100),
  }
  const ctx: Context = { widthMm: int(5000), heightMm: int(3000), qty: { handle_leaves: int(4) }, flags: r() < 0.3 ? ['kick'] : [] }
  return { sel, ctx }
}

const sum = (xs: { amount: number }[]) => xs.reduce((s, x) => s + x.amount, 0)
const money = (q: Quote) => [q.subtotal, q.discount, q.supply, q.vat, q.total, q.cost, ...q.items.map((i) => i.amount), ...q.items.map((i) => i.cost)]

describe('속성: 기존 기본 가격표 위 무작위 500개 조합', () => {
  const r = rng(20261207)
  const cases = Array.from({ length: 500 }, () => combo(r))

  it('모든 금액이 안전한 정수이고 0 이상', () => {
    for (const { sel, ctx } of cases) {
      const q = price(LEGACY, sel, ctx)
      for (const m of money(q)) expect(Number.isSafeInteger(m) && m >= 0, JSON.stringify(sel)).toBe(true)
      for (const p of q.promos) expect(Number.isSafeInteger(p.amount) && p.amount <= 0).toBe(true)
    }
  })

  it('합계가 항목과 맞는다', () => {
    for (const { sel, ctx } of cases) {
      const q = price(LEGACY, sel, ctx)
      expect(q.subtotal).toBe(sum(q.items))
      expect(q.promoTotal).toBe(sum(q.promos))
      expect(q.supply).toBe(Math.max(0, q.subtotal + q.promoTotal) - q.discount)
      expect(q.total).toBe(q.supply + q.vat)
    }
  })

  it('같은 입력이면 같은 결과', () => {
    for (const { sel, ctx } of cases.slice(0, 50)) {
      expect(price(LEGACY, sel, ctx)).toEqual(price(LEGACY, structuredClone(sel), structuredClone(ctx)))
    }
  })
})

describe('속성: 여러 문 견적 300개', () => {
  const r = rng(20261208)
  const pick = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)]
  function quoteCase(): QuoteInput {
    const doors: DoorInput[] = Array.from({ length: 1 + Math.floor(r() * 4) }, (_, i) => {
      const { sel, ctx } = combo(r)
      return { label: `문${i + 1}`, productId: sel.productId, options: sel.options, context: ctx }
    })
    const areaId = r() < 0.2 ? null : pick(LEGACY.areas).id
    return { doors, areaId, custom: combo(r).sel.custom, discountPct: Math.floor(r() * 101) }
  }
  const cases = Array.from({ length: 300 }, () => quoteCase())
  const sumOf = (xs: number[]) => xs.reduce((s, x) => s + x, 0)

  it('모든 금액이 안전한 정수이고 0 이상(프로모션은 0 이하)', () => {
    for (const c of cases) {
      const q = priceQuote(LEGACY, c)
      const amounts = [
        q.base, q.discount, q.supply, q.vat, q.total, q.cost,
        ...q.extras.flatMap((e) => [e.amount, e.cost]),
        ...q.doors.flatMap((d) => [d.subtotal, d.net, ...d.items.flatMap((i) => [i.amount, i.cost])]),
      ]
      for (const m of amounts) expect(Number.isSafeInteger(m) && m >= 0, JSON.stringify(c)).toBe(true)
      for (const d of q.doors) {
        expect(d.promoTotal <= 0 && Number.isSafeInteger(d.promoTotal)).toBe(true)
        for (const p of d.promos) expect(Number.isSafeInteger(p.amount) && p.amount <= 0).toBe(true)
      }
    }
  })

  it('합계가 항목과 맞는다', () => {
    for (const c of cases) {
      const q = priceQuote(LEGACY, c)
      for (const d of q.doors) {
        expect(d.subtotal).toBe(sum(d.items))
        expect(d.promoTotal).toBe(sum(d.promos))
        expect(d.net).toBe(Math.max(0, d.subtotal + d.promoTotal))
      }
      expect(q.base).toBe(sumOf(q.doors.map((d) => d.net)) + sum(q.extras))
      expect(q.supply).toBe(q.base - q.discount)
      expect(q.total).toBe(q.supply + q.vat)
    }
  })

  it('문 하나·출장비 없음·직접 입력 없음이면 price()와 total이 같다', () => {
    for (const c of cases) {
      const door = c.doors[0]
      const q = priceQuote(LEGACY, { doors: [door], areaId: null, custom: [], discountPct: c.discountPct })
      const p = price(LEGACY, { productId: door.productId, options: door.options, areaId: null, custom: [], discountPct: c.discountPct }, door.context)
      expect(q.total, JSON.stringify(c)).toBe(p.total)
    }
  })
})
