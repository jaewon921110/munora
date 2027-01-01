import { z } from 'zod'
import { PricingError } from './errors.ts'

// 금액은 원 단위 정수, 비율은 0~100 정수
const won = z.int().nonnegative()
const pct = z.int().min(0).max(100)
const id = z.string().min(1)

export const RULE_UNITS = ['fixed', 'per_qty', 'per_length', 'percent', 'per_count', 'per_area', 'table'] as const
// ㎡당·구간표는 견적서 샘플을 받은 뒤 만든다(스펙 §6). 지금은 자리만 있다.
const UNSUPPORTED_UNITS: readonly RuleUnit[] = ['per_area', 'table']

const ruleUnit = z.enum(RULE_UNITS)
export const QTY_BASIS = ['leaves', 'handle_leaves', 'panes'] as const
const qtyBasis = z.enum(QTY_BASIS)

const cond = z.discriminatedUnion('type', [
  z.object({ type: z.literal('always') }),
  z.object({ type: z.literal('option'), optionId: id }),
  z.object({ type: z.literal('product_flag'), flag: z.literal('auto') }),
  z.object({ type: z.literal('subtotal_min'), amount: won }),
  z.object({ type: z.literal('context_flag'), flag: id }),
])
const when = z.object({ match: z.enum(['all', 'any']), conds: z.array(cond) })

// 실측이 기본 치수를 넘으면 100mm마다(올림) 붙는 추가금
const sizeExtra = z.object({ baseMm: z.int().min(1), price: won, cost: won.optional() })

const priceListSchema = z.object({
  version: z.literal(1),
  // 문 모양(template·look)을 함께 게시한 가격표. 견적의 그림은 이 값을 따른다
  looks: z.literal(true).optional(),
  settings: z.object({
    vatRatePct: pct,
    vatDisplay: z.enum(['exclusive', 'inclusive']),
    maxDiscountPct: pct,
    discountWarnPct: pct,
    costEstimatePct: pct,
  }),
  products: z.array(z.object({
    id, name: z.string(), price: won, cost: won.optional(),
    leaves: z.int().min(1), auto: z.boolean(),
    groupIds: z.array(id), disabledOptionIds: z.array(id),
    widthExtra: sizeExtra.optional(), heightExtra: sizeExtra.optional(),
    template: z.string().optional(),
  })),
  groups: z.array(z.object({
    id, name: z.string(), select: z.enum(['single', 'multi']), required: z.boolean(),
    unit: ruleUnit, qtyBasis: qtyBasis.optional(),
  })),
  options: z.array(z.object({
    id, groupId: id, name: z.string(), price: won, cost: won.optional(),
    look: z.record(z.string(), z.string()).optional(),
  })),
  autoItems: z.array(z.object({
    id, name: z.string(), price: won, cost: won.optional(),
    unit: ruleUnit, qtyBasis: qtyBasis.optional(), when,
  })),
  promos: z.array(z.object({ id, name: z.string(), kind: z.enum(['amount', 'percent']), value: won, when })),
  areas: z.array(z.object({ id, name: z.string(), fee: won })),
})

export type RuleUnit = (typeof RULE_UNITS)[number]
export type QtyBasis = z.infer<typeof qtyBasis>
export type Cond = z.infer<typeof cond>
export type When = z.infer<typeof when>
export type PriceList = z.infer<typeof priceListSchema>

function fail(detail: string): never {
  throw new PricingError('invalid_doc', detail)
}

// 모양 검사(zod) → 지원하지 않는 규칙 → 참조·합계 검사 순서.
export function parsePriceList(input: unknown): PriceList {
  const parsed = priceListSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    fail(`${issue.path.join('.')}: ${issue.message}`)
  }
  const doc = parsed.data

  for (const rule of [...doc.groups, ...doc.autoItems]) {
    if (UNSUPPORTED_UNITS.includes(rule.unit)) throw new PricingError('unsupported_rule', `${rule.id}: ${rule.unit}`)
  }

  // 개수는 사람이 고른 옵션에만 적는다. 자동으로 붙는 항목에는 적을 곳이 없다.
  for (const a of doc.autoItems) if (a.unit === 'per_count') throw new PricingError('unsupported_rule', `${a.id}: per_count`)

  const unique = (kind: string, ids: string[]) => {
    const seen = new Set<string>()
    for (const i of ids) {
      if (seen.has(i)) fail(`${kind}: duplicate id ${i}`)
      seen.add(i)
    }
  }
  unique('products', doc.products.map((p) => p.id))
  unique('groups', doc.groups.map((g) => g.id))
  unique('options', doc.options.map((o) => o.id))
  unique('autoItems', doc.autoItems.map((a) => a.id))
  unique('promos', doc.promos.map((p) => p.id))
  unique('areas', doc.areas.map((a) => a.id))

  const groupIds = new Set(doc.groups.map((g) => g.id))
  const optionIds = new Set(doc.options.map((o) => o.id))
  const groupUnit = new Map(doc.groups.map((g) => [g.id, g.unit]))

  for (const rule of [...doc.groups, ...doc.autoItems]) {
    if (rule.unit === 'per_qty' && rule.qtyBasis === undefined) fail(`${rule.id}: per_qty needs qtyBasis`)
  }
  for (const o of doc.options) {
    if (!groupIds.has(o.groupId)) fail(`option ${o.id}: unknown group ${o.groupId}`)
  }
  // 비율 규칙은 금액·원가 모두 % 값이다.
  const percentRules = [...doc.options.filter((o) => groupUnit.get(o.groupId) === 'percent'), ...doc.autoItems.filter((a) => a.unit === 'percent')]
  for (const r of percentRules) {
    if (r.price > 100 || (r.cost ?? 0) > 100) fail(`${r.id}: percent over 100`)
  }
  for (const p of doc.products) {
    unique(`product ${p.id} groupIds`, p.groupIds)
    for (const g of p.groupIds) if (!groupIds.has(g)) fail(`product ${p.id}: unknown group ${g}`)
    for (const o of p.disabledOptionIds) if (!optionIds.has(o)) fail(`product ${p.id}: unknown option ${o}`)
    // 필수 그룹은 이 상품에서 고를 수 있는 옵션이 하나는 있어야 한다.
    for (const g of doc.groups) {
      if (!g.required || !p.groupIds.includes(g.id)) continue
      const usable = doc.options.some((o) => o.groupId === g.id && !p.disabledOptionIds.includes(o.id))
      if (!usable) fail(`product ${p.id}: required group ${g.id} has no usable option`)
    }
  }

  const checkWhen = (owner: string, w: When, allowSubtotal: boolean) => {
    for (const c of w.conds) {
      if (c.type === 'option' && !optionIds.has(c.optionId)) fail(`${owner}: unknown option ${c.optionId}`)
      if (c.type === 'subtotal_min' && !allowSubtotal) fail(`${owner}: subtotal_min only for promos`)
    }
  }
  for (const a of doc.autoItems) checkWhen(`autoItem ${a.id}`, a.when, false)
  for (const p of doc.promos) {
    checkWhen(`promo ${p.id}`, p.when, true)
    if (p.kind === 'percent' && p.value > 100) fail(`promo ${p.id}: percent over 100`)
  }
  // 정률 프로모션이 한꺼번에 맞는 경우를 가정한 보수적 검사(스펙 §6-5)
  const percentSum = doc.promos.filter((p) => p.kind === 'percent').reduce((s, p) => s + p.value, 0)
  if (percentSum > 100) fail(`percent promos sum ${percentSum} over 100`)

  return doc
}
