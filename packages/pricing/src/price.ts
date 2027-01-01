import { PricingError } from './errors.ts'
import { parsePriceList, type PriceList, type QtyBasis, type RuleUnit, type When } from './schema.ts'

export interface Selection {
  productId: string
  options: Record<string, string[]> // groupId → 옵션 id (단일 선택도 배열)
  areaId: string | null
  custom: { name: string; qty: number; price: number; cost?: number }[]
  discountPct: number
}

export interface Context {
  widthMm: number
  heightMm: number
  qty: Partial<Record<QtyBasis, number>>
  flags: string[]
}

export interface LineItem {
  kind: 'product' | 'option' | 'auto' | 'area' | 'custom' | 'promo'
  refId: string | null
  name: string
  quantity: number
  amount: number
  cost: number
  costEstimated: boolean
}

export interface Warning {
  code: 'discount_over_threshold' | 'cost_estimated' | 'discount_exceeds_amount'
  // cost_estimated → 원가가 추정된 줄 수. discount_exceeds_amount → 0원으로 잘린 문 수 (priceQuote()만 붙인다. price()는 count를 생략한다).
  count?: number
}

export interface Quote {
  items: LineItem[]
  subtotal: number
  promos: LineItem[]
  promoTotal: number
  discount: number
  supply: number
  vat: number
  total: number
  cost: number
  warnings: Warning[]
}

// ── 내부 공유 함수: price()와 priceQuote()(quote.ts)가 함께 쓴다. index.ts로 내보내지 않는다. ──

export type Product = PriceList['products'][number]
export type Settings = PriceList['settings']
export interface Rule { unit: RuleUnit; qtyBasis?: QtyBasis; price: number; cost?: number }
/** 문 하나의 선택: 상품과 옵션 */
export interface Picked { productId: string; options: Record<string, string[]>; counts?: Record<string, number> }
export interface PercentLine { line: LineItem; rule: Rule }
/** 문 하나의 항목 줄. 비율 줄은 fillPercent 전까지 0원이다. */
export interface Built { product: Product; lines: LineItem[]; percent: PercentLine[] }
export interface Settled { rate: number; discount: number; supply: number; vat: number; total: number }

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0

export function invalid(detail: string): never {
  throw new PricingError('invalid_input', detail)
}

export function checkContext(ctx: Context): void {
  if (!isCount(ctx.widthMm) || !isCount(ctx.heightMm)) invalid('width/height')
  for (const [k, v] of Object.entries(ctx.qty)) if (v !== undefined && !isCount(v)) invalid(`qty.${k}`)
}

function checkInput(sel: Selection, ctx: Context): void {
  checkContext(ctx)
  if (!Number.isFinite(sel.discountPct)) invalid('discountPct')
  for (const c of sel.custom) {
    if (!isCount(c.qty) || c.qty < 1 || !isCount(c.price) || (c.cost !== undefined && !isCount(c.cost))) invalid('custom')
  }
}

function quantityOf(rule: Rule, product: Product, ctx: Context, count: number): number {
  if (rule.unit === 'per_count') return count
  if (rule.unit === 'per_qty') return ctx.qty[rule.qtyBasis ?? 'leaves'] ?? product.leaves
  return 1
}

export function matches(w: When, options: Record<string, string[]>, product: Product, ctx: Context, subtotal: number | null): boolean {
  const test = (c: When['conds'][number]): boolean => {
    switch (c.type) {
      case 'always': return true
      case 'option': return Object.values(options).some((ids) => ids.includes(c.optionId))
      case 'product_flag': return product.auto
      case 'context_flag': return ctx.flags.includes(c.flag)
      case 'subtotal_min': return subtotal !== null && subtotal >= c.amount
    }
  }
  return w.match === 'all' ? w.conds.every(test) : w.conds.some(test)
}

// 원가 = 단가 × times ÷ per. 원가가 없으면 판매가의 estimatePct%로 추정하되 나눗셈은 마지막에 한 번만 한다
// (먼저 100으로 나누면 0.5원 경계가 내려가고, 있는 원가에 100을 곱하면 큰 값에서 정밀도를 잃는다).
function costOf(price: number, cost: number | undefined, estimatePct: number, times: number, per: number): number {
  const [a, b, d] = cost === undefined ? [price * estimatePct, times, 100 * per] : [cost, times, per]
  if (Number.isSafeInteger(a * b) || !Number.isInteger(a) || !Number.isInteger(b)) return Math.round((a * b) / d)
  // 곱이 2^53을 넘으면 부동소수점이 1원을 틀리므로 정수로 반올림한다
  return Number((2n * BigInt(a) * BigInt(b) + BigInt(d)) / (2n * BigInt(d)))
}

// 문 하나의 선택 → 상품·옵션·자동 항목 줄. 비율 줄은 fillPercent로 채운다.
export function itemLines(doc: PriceList, picked: Picked, ctx: Context): Built {
  const product = doc.products.find((p) => p.id === picked.productId)
  if (!product) throw new PricingError('unknown_product', picked.productId)
  const estimatePct = doc.settings.costEstimatePct
  const lines: LineItem[] = []
  const percent: PercentLine[] = []

  const push = (kind: LineItem['kind'], refId: string, name: string, rule: Rule, count = 1) => {
    const line: LineItem = { kind, refId, name, quantity: 1, amount: 0, cost: 0, costEstimated: rule.cost === undefined }
    if (rule.unit === 'percent') {
      percent.push({ line, rule })
    } else if (rule.unit === 'per_length') {
      // 정수 곱을 먼저 하고 한 번만 나눈다(500 × 1.001 같은 소수 오차 방지).
      line.quantity = ctx.widthMm / 1000
      line.amount = Math.round((rule.price * ctx.widthMm) / 1000)
      line.cost = costOf(rule.price, rule.cost, estimatePct, ctx.widthMm, 1000)
    } else {
      const q = quantityOf(rule, product, ctx, count)
      line.quantity = q
      line.amount = Math.round(rule.price * q)
      line.cost = costOf(rule.price, rule.cost, estimatePct, q, 1)
    }
    lines.push(line)
  }

  push('product', product.id, product.name, { unit: 'fixed', price: product.price, cost: product.cost })

  // 기본 치수를 넘은 만큼 100mm 단위로 올려 센다(1201mm도 한 단위)
  const sizes = [['가로 추가', product.widthExtra, ctx.widthMm], ['세로 추가', product.heightExtra, ctx.heightMm]] as const
  for (const [name, extra, mm] of sizes) {
    if (!extra || mm <= extra.baseMm) continue
    const steps = Math.ceil((mm - extra.baseMm) / 100)
    push('auto', product.id, `${name} (기본 ${extra.baseMm}mm, 실측 ${mm}mm)`, { unit: 'per_count', price: extra.price, cost: extra.cost }, steps)
  }

  const linked = new Set(product.groupIds)
  for (const [groupId, ids] of Object.entries(picked.options)) {
    if (new Set(ids).size !== ids.length) invalid(`options.${groupId}: duplicate`)
    for (const optionId of ids) {
      const option = doc.options.find((o) => o.id === optionId)
      if (!option) throw new PricingError('unknown_option', optionId)
      if (option.groupId !== groupId || !linked.has(groupId) || product.disabledOptionIds.includes(optionId)) {
        throw new PricingError('option_not_allowed', optionId)
      }
    }
  }
  for (const groupId of product.groupIds) {
    const group = doc.groups.find((g) => g.id === groupId)
    if (!group) throw new PricingError('invalid_doc', groupId)
    const ids = picked.options[groupId] ?? []
    if (group.select === 'single' && ids.length > 1) throw new PricingError('too_many_options', groupId)
    if (group.required && ids.length === 0) throw new PricingError('required_missing', groupId)
    for (const optionId of ids) {
      const option = doc.options.find((o) => o.id === optionId)
      if (!option) continue // 위에서 이미 확인함
      push('option', option.id, option.name, { ...group, price: option.price, cost: option.cost }, picked.counts?.[option.id])
    }
  }

  for (const item of doc.autoItems) {
    if (matches(item.when, picked.options, product, ctx, null)) push('auto', item.id, item.name, item)
  }
  return { product, lines, percent }
}

// 출장 지역 줄. 미선택·요금 0원이면 줄이 없다. 없는 지역은 오류.
export function areaLine(doc: PriceList, areaId: string | null): LineItem | null {
  if (areaId === null) return null
  const area = doc.areas.find((a) => a.id === areaId)
  if (!area) invalid(`areaId ${areaId}`)
  if (area.fee <= 0) return null
  const costPrice = (area.fee * doc.settings.costEstimatePct) / 100
  return { kind: 'area', refId: area.id, name: area.name, quantity: 1, amount: area.fee, cost: Math.round(costPrice), costEstimated: true }
}

// 직접 입력 줄. 원가가 없으면 costEstimatePct로 추정한다.
export function customLines(custom: Selection['custom'], estimatePct: number): LineItem[] {
  return custom.map((c) => {
    return {
      kind: 'custom', refId: null, name: c.name, quantity: c.qty,
      amount: c.price * c.qty, cost: costOf(c.price, c.cost, estimatePct, c.qty, 1), costEstimated: c.cost === undefined,
    }
  })
}

// 비율 줄: lines 중 비율 아닌 줄의 금액 합 기준으로 채운다. lines에는 percent 줄이 들어 있어야 한다.
export function fillPercent(lines: LineItem[], percent: PercentLine[], estimatePct: number): void {
  const base = lines.filter((l) => !percent.some((p) => p.line === l)).reduce((s, l) => s + l.amount, 0)
  for (const { line, rule } of percent) {
    line.amount = Math.round((base * rule.price) / 100)
    line.cost = costOf(rule.price, rule.cost, estimatePct, base, 100)
  }
}

// 프로모션: 정률·최소 금액 모두 소계(할인 전) 기준(기존 앱 jungmun-mvp.html:1358-1360). 0원 이하는 뺀다.
export function promoLines(doc: PriceList, options: Record<string, string[]>, product: Product, ctx: Context, subtotal: number): LineItem[] {
  const promos: LineItem[] = []
  for (const p of doc.promos) {
    if (!matches(p.when, options, product, ctx, subtotal)) continue
    const off = p.kind === 'percent' ? Math.round((subtotal * p.value) / 100) : p.value
    if (off > 0) promos.push({ kind: 'promo', refId: p.id, name: p.name, quantity: 1, amount: -off, cost: 0, costEstimated: false })
  }
  return promos
}

// 상담자 할인(상한으로 자름) → 공급가 → 부가세 → 합계.
export function settle(base: number, discountPct: number, settings: Settings, pay?: 'cash' | 'card'): Settled {
  const rate = Math.min(settings.maxDiscountPct, Math.max(0, discountPct))
  const discount = Math.round((base * rate) / 100)
  const supply = base - discount
  const vat = pay === 'cash' ? 0 : Math.round((supply * settings.vatRatePct) / 100)
  return { rate, discount, supply, vat, total: supply + vat }
}

export const sumAmount = (lines: LineItem[]): number => lines.reduce((s, l) => s + l.amount, 0)
export const sumCost = (lines: LineItem[]): number => lines.reduce((s, l) => s + l.cost, 0)
export const estimatedCount = (lines: LineItem[]): number => lines.filter((l) => l.amount > 0 && l.costEstimated).length

// 할인 합계 경고: 할인 전 금액 대비 (프로모션 + 상담자 할인)이 기준(%)을 넘는가
export function exceedsThreshold(off: number, gross: number, warnPct: number): boolean {
  return gross > 0 && (off / gross) * 100 > warnPct
}

export function assertSafe(values: number[]): void {
  if (!values.every(Number.isSafeInteger)) invalid('amount over safe integer')
}

export function price(input: PriceList, sel: Selection, ctx: Context): Quote {
  const doc = parsePriceList(input) // 저장된 문서도 믿지 않는다
  checkInput(sel, ctx)
  const { product, lines, percent } = itemLines(doc, sel, ctx)
  // 단일 상품: 출장비·직접 입력도 비율 기준과 프로모션 소계에 포함한다(기존 동작).
  const area = areaLine(doc, sel.areaId)
  const items = [...lines, ...(area ? [area] : []), ...customLines(sel.custom, doc.settings.costEstimatePct)]
  fillPercent(items, percent, doc.settings.costEstimatePct)

  const subtotal = sumAmount(items)
  const cost = sumCost(items)
  const estimated = estimatedCount(items)
  const warnings: Warning[] = estimated > 0 ? [{ code: 'cost_estimated', count: estimated }] : []

  const promos = promoLines(doc, sel.options, product, ctx, subtotal)
  const promoTotal = sumAmount(promos)
  const afterPromo = subtotal + promoTotal
  if (afterPromo < 0) warnings.push({ code: 'discount_exceeds_amount' })
  const { discount, supply, vat, total } = settle(Math.max(0, afterPromo), sel.discountPct, doc.settings)
  if (exceedsThreshold(-promoTotal + discount, subtotal, doc.settings.discountWarnPct)) {
    warnings.push({ code: 'discount_over_threshold' })
  }
  assertSafe([subtotal, cost, total, ...items.flatMap((i) => [i.amount, i.cost])])
  return { items, subtotal, promos, promoTotal, discount, supply, vat, total, cost, warnings }
}
