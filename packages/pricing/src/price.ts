import { PricingError } from './errors'
import type { PriceList, QtyBasis, RuleUnit, When } from './schema'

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
  if (rule.unit === 'per_length') return ctx.widthMm / 1000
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
function lineItems(doc: PriceList, sel: Selection, ctx: Context): LineItem[] {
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
  return lines
}

export function price(doc: PriceList, sel: Selection, ctx: Context): Quote {
  checkInput(sel, ctx)
  const items = lineItems(doc, sel, ctx)
  const subtotal = items.reduce((s, i) => s + i.amount, 0)
  const cost = items.reduce((s, i) => s + i.cost, 0)
  const estimated = items.filter((i) => i.amount > 0 && i.costEstimated).length
  const warnings: Warning[] = estimated > 0 ? [{ code: 'cost_estimated', count: estimated }] : []
  return { items, subtotal, promos: [], promoTotal: 0, discount: 0, supply: subtotal, vat: 0, total: subtotal, cost, warnings }
}
