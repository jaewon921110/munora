import { PricingError } from './errors'
import { parsePriceList, type PriceList, type QtyBasis, type RuleUnit, type When } from './schema'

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

type Product = PriceList['products'][number]
interface Rule { unit: RuleUnit; qtyBasis?: QtyBasis; price: number; cost?: number }

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0

function invalid(detail: string): never {
  throw new PricingError('invalid_input', detail)
}

function checkInput(sel: Selection, ctx: Context): void {
  if (!isCount(ctx.widthMm) || !isCount(ctx.heightMm)) invalid('width/height')
  for (const [k, v] of Object.entries(ctx.qty)) if (v !== undefined && !isCount(v)) invalid(`qty.${k}`)
  if (!Number.isFinite(sel.discountPct)) invalid('discountPct')
  for (const c of sel.custom) {
    if (!isCount(c.qty) || c.qty < 1 || !isCount(c.price) || (c.cost !== undefined && !isCount(c.cost))) invalid('custom')
  }
}

function quantityOf(rule: Rule, product: Product, ctx: Context): number {
  if (rule.unit === 'per_qty') return ctx.qty[rule.qtyBasis ?? 'leaves'] ?? product.leaves
  return 1
}

function matches(w: When, sel: Selection, product: Product, ctx: Context, subtotal: number | null): boolean {
  const test = (c: When['conds'][number]): boolean => {
    switch (c.type) {
      case 'always': return true
      case 'option': return Object.values(sel.options).some((ids) => ids.includes(c.optionId))
      case 'product_flag': return product.auto
      case 'context_flag': return ctx.flags.includes(c.flag)
      case 'subtotal_min': return subtotal !== null && subtotal >= c.amount
    }
  }
  return w.match === 'all' ? w.conds.every(test) : w.conds.some(test)
}

// 선택 → 항목 줄. 비율 줄은 다른 항목이 모두 정해진 뒤 채운다.
function lineItems(doc: PriceList, sel: Selection, ctx: Context): { product: Product; lines: LineItem[] } {
  const product = doc.products.find((p) => p.id === sel.productId)
  if (!product) throw new PricingError('unknown_product', sel.productId)
  const estimatePct = doc.settings.costEstimatePct
  const lines: LineItem[] = []
  const percent: { line: LineItem; rule: Rule }[] = []

  const push = (kind: LineItem['kind'], refId: string, name: string, rule: Rule) => {
    const costPrice = rule.cost ?? (rule.price * estimatePct) / 100
    const line: LineItem = { kind, refId, name, quantity: 1, amount: 0, cost: 0, costEstimated: rule.cost === undefined }
    if (rule.unit === 'percent') {
      percent.push({ line, rule })
    } else if (rule.unit === 'per_length') {
      // 정수 곱을 먼저 하고 한 번만 나눈다(500 × 1.001 같은 소수 오차 방지).
      line.quantity = ctx.widthMm / 1000
      line.amount = Math.round((rule.price * ctx.widthMm) / 1000)
      line.cost = Math.round((costPrice * ctx.widthMm) / 1000)
    } else {
      const q = quantityOf(rule, product, ctx)
      line.quantity = q
      line.amount = Math.round(rule.price * q)
      line.cost = Math.round(costPrice * q)
    }
    lines.push(line)
  }

  push('product', product.id, product.name, { unit: 'fixed', price: product.price, cost: product.cost })

  const linked = new Set(product.groupIds)
  for (const [groupId, ids] of Object.entries(sel.options)) {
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
    const ids = sel.options[groupId] ?? []
    if (group.select === 'single' && ids.length > 1) throw new PricingError('too_many_options', groupId)
    if (group.required && ids.length === 0) throw new PricingError('required_missing', groupId)
    for (const optionId of ids) {
      const option = doc.options.find((o) => o.id === optionId)
      if (!option) continue // 위에서 이미 확인함
      push('option', option.id, option.name, { ...group, price: option.price, cost: option.cost })
    }
  }

  for (const item of doc.autoItems) {
    if (matches(item.when, sel, product, ctx, null)) push('auto', item.id, item.name, item)
  }

  if (sel.areaId !== null) {
    const area = doc.areas.find((a) => a.id === sel.areaId)
    if (!area) invalid(`areaId ${sel.areaId}`)
    if (area.fee > 0) push('area', area.id, area.name, { unit: 'fixed', price: area.fee })
  }

  for (const c of sel.custom) {
    const costPrice = c.cost ?? (c.price * estimatePct) / 100
    lines.push({
      kind: 'custom', refId: null, name: c.name, quantity: c.qty,
      amount: c.price * c.qty, cost: Math.round(costPrice * c.qty), costEstimated: c.cost === undefined,
    })
  }

  const base = lines.filter((l) => !percent.some((p) => p.line === l)).reduce((s, l) => s + l.amount, 0)
  for (const { line, rule } of percent) {
    const costPct = rule.cost ?? (rule.price * estimatePct) / 100
    line.amount = Math.round((base * rule.price) / 100)
    line.cost = Math.round((base * costPct) / 100)
  }
  return { product, lines }
}

export function price(input: PriceList, sel: Selection, ctx: Context): Quote {
  const doc = parsePriceList(input) // 저장된 문서도 믿지 않는다
  checkInput(sel, ctx)
  const { product, lines: items } = lineItems(doc, sel, ctx)
  const subtotal = items.reduce((s, i) => s + i.amount, 0)
  const cost = items.reduce((s, i) => s + i.cost, 0)
  const estimated = items.filter((i) => i.amount > 0 && i.costEstimated).length
  const warnings: Warning[] = estimated > 0 ? [{ code: 'cost_estimated', count: estimated }] : []

  // 프로모션: 정률·최소 금액 모두 할인 전 소계 기준(기존 앱 jungmun-mvp.html:1358-1360)
  const promos: LineItem[] = []
  for (const p of doc.promos) {
    if (!matches(p.when, sel, product, ctx, subtotal)) continue
    const off = p.kind === 'percent' ? Math.round((subtotal * p.value) / 100) : p.value
    if (off > 0) promos.push({ kind: 'promo', refId: p.id, name: p.name, quantity: 1, amount: -off, cost: 0, costEstimated: false })
  }
  const promoTotal = promos.reduce((s, p) => s + p.amount, 0)

  let afterPromo = subtotal + promoTotal
  if (afterPromo < 0) {
    afterPromo = 0
    warnings.push({ code: 'discount_exceeds_amount' })
  }
  const { maxDiscountPct, vatRatePct, discountWarnPct } = doc.settings
  const rate = Math.min(maxDiscountPct, Math.max(0, sel.discountPct))
  const discount = Math.round((afterPromo * rate) / 100)
  const supply = afterPromo - discount
  const vat = Math.round((supply * vatRatePct) / 100)

  if (subtotal > 0 && ((-promoTotal + discount) / subtotal) * 100 > discountWarnPct) {
    warnings.push({ code: 'discount_over_threshold' })
  }
  const total = supply + vat
  const money = [subtotal, cost, total, ...items.flatMap((i) => [i.amount, i.cost])]
  if (!money.every(Number.isSafeInteger)) invalid('amount over safe integer')
  return { items, subtotal, promos, promoTotal, discount, supply, vat, total, cost, warnings }
}
