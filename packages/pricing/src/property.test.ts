import { describe, expect, it } from 'vitest'
import { price, type Context, type Quote, type Selection } from './index'
import { LEGACY } from './legacy.fixture'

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
