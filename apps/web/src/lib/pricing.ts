import type { Cond, PriceList, When } from '@munora/pricing'
import type { Effect, Template } from './doorLook'
import { messageFor } from '../messages'

export const MAX_WON = 1_000_000_000_000

// 공백·쉼표·끝의 "원"을 지우고 0~MAX_WON 정수만 받는다.
export function parseWon(text: string): number | null {
  const s = text.replace(/[\s,]/g, '').replace(/원$/, '')
  if (!/^\d+$/.test(s)) return null
  const n = Number(s)
  return n <= MAX_WON ? n : null
}

export function formatWon(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

export function parsePct(text: string): number | null {
  const s = text.trim()
  if (!/^\d+$/.test(s)) return null
  const n = Number(s)
  return n <= 100 ? n : null
}

export type CondType = 'always' | 'option' | 'product_flag' | 'context_flag' | 'subtotal_min'

// 키는 DB valid_when(0011_catalog.sql)과 정확히 같아야 한다.
export function condOf(type: CondType, value?: string): Cond | null {
  switch (type) {
    case 'always':
      return { type: 'always' }
    case 'product_flag':
      return { type: 'product_flag', flag: 'auto' }
    case 'option': {
      const optionId = (value ?? '').trim()
      return optionId ? { type: 'option', optionId } : null
    }
    case 'context_flag': {
      const flag = (value ?? '').trim()
      return flag ? { type: 'context_flag', flag } : null
    }
    case 'subtotal_min': {
      const amount = parseWon(value ?? '')
      return amount === null ? null : { type: 'subtotal_min', amount }
    }
  }
}

// 조건 중 하나라도 잘못됐거나(null), 허용되지 않은 조건이면 null.
// 조건이 없으면 항상 적용이다(엔진은 빈 all = 참). 빈 any는 엔진에서 거짓이므로 all로 바꾼다.
export function buildWhen(match: 'all' | 'any', conds: (Cond | null)[], allowSubtotal: boolean): When | null {
  const out: Cond[] = []
  for (const c of conds) {
    if (c === null) return null
    if (c.type === 'subtotal_min' && !allowSubtotal) return null
    out.push(c)
  }
  return { match: out.length === 0 ? 'all' : match, conds: out }
}

// 문서의 disabledOptionIds 대상: 숨기지 않은 옵션이고 숨기지 않은 그룹 소속(연결과 무관).
export function docOptionVisible(o: { group_id: string; hidden: boolean }, hiddenGroups: Set<string>): boolean {
  return !o.hidden && !hiddenGroups.has(o.group_id)
}

// 단위를 per_qty로 바꿀 때만 수량 기준이 필요하다.
export function unitPatch(unit: 'fixed' | 'per_qty' | 'per_length' | 'percent' | 'per_count', currentBasis: string | null): { unit: string; qty_basis: string | null } {
  return unit === 'per_qty' ? { unit, qty_basis: currentBasis ?? 'leaves' } : { unit, qty_basis: null }
}

// 정액·정률은 금액 열과 % 열 중 하나만 채운다.
export function promoKindPatch(kind: 'amount' | 'percent', value: number): { kind: string; amount_won: number | null; percent: number | null } {
  return kind === 'amount' ? { kind, amount_won: value, percent: null } : { kind, amount_won: null, percent: value }
}

const TEMPLATE_KEYS: readonly Template[] = ['triple', 'single_slide', 'swing', 'swing_pair', 'swing_unequal']

// 화면에 보일 문 모양 값. 모르는 값과 그림 없음은 ''이다.
export function templateValue(raw: string | null): string {
  return TEMPLATE_KEYS.find((t) => t === raw) ?? ''
}

// 문 모양 선택 값을 products.template_key로 바꾼다. 그림 없음('')과 모르는 값은 null.
export function templatePatch(value: string): { template_key: Template | null } {
  return { template_key: TEMPLATE_KEYS.find((t) => t === value) ?? null }
}

// 옵션의 그림 효과를 attrs.look에 넣는다. 다른 키는 그대로 두고, effect가 null이면 look 키만 지운다.
export function lookPatch(attrs: Record<string, unknown>, effect: Effect | null): { attrs: Record<string, unknown> } {
  const next = { ...attrs }
  if (effect === null) delete next.look
  else next.look = effect
  return { attrs: next }
}
export interface SettingsRow {
  vat_rate_pct: number
  vat_display: 'exclusive' | 'inclusive'
  max_discount_pct: number
  discount_warn_pct: number
  cost_estimate_pct: number
}

export const DEFAULT_SETTINGS: SettingsRow = {
  vat_rate_pct: 10,
  vat_display: 'exclusive',
  max_discount_pct: 50,
  discount_warn_pct: 20,
  cost_estimate_pct: 60,
}

export type CatalogKind = 'products' | 'option_groups' | 'options' | 'auto_items' | 'promo_rules' | 'service_areas'

type Row = Record<string, unknown>

// 값이 같은지: null과 없음은 같다.
const same = (a: unknown, b: unknown) => (a ?? null) === (b ?? null)

// 순서 없는 id 집합 비교.
const sameSet = (a: unknown, b: unknown) => {
  const x = new Set((a ?? []) as string[])
  const y = new Set((b ?? []) as string[])
  return x.size === y.size && [...x].every((v) => y.has(v))
}

// jsonb는 키 순서를 바꾸므로 키를 정렬해서 비교한다.
export const canon = (v: unknown) =>
  JSON.stringify(v, (_, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : x,
  )

function docItem(kind: CatalogKind, id: string, doc: PriceList | null): Row | undefined {
  if (!doc) return undefined
  const lists: Record<CatalogKind, Row[]> = {
    products: doc.products,
    option_groups: doc.groups,
    options: doc.options,
    auto_items: doc.autoItems,
    promo_rules: doc.promos,
    service_areas: doc.areas,
  }
  return lists[kind].find((x) => x.id === id)
}

// 문서와 비교해 고친 칸(DB 열 이름)을 돌려준다. 'new'는 문서에 없는 보이는 행이다.
export function changedFields(kind: CatalogKind, row: Row, doc: PriceList | null): Set<string> | 'new' {
  const item = docItem(kind, String(row.id), doc)
  if (row.hidden === true) return new Set(item ? ['hidden'] : [])
  if (!item) return 'new'

  const out = new Set<string>()
  const put = (key: string, rowVal: unknown, docVal: unknown) => {
    if (!same(rowVal, docVal)) out.add(key)
  }
  switch (kind) {
    case 'products':
      put('name', row.name, item.name)
      put('price', row.price, item.price)
      put('cost', row.cost, item.cost)
      put('leaves', row.leaves, item.leaves)
      put('auto', row.auto, item.auto)
      // 기본 치수가 비면 금액은 문서에 들어가지 않는다
      for (const side of ['width', 'height'] as const) {
        const extra = item[`${side}Extra`] as { baseMm?: number; price?: number; cost?: number } | undefined
        const base = row[`${side}_base_mm`] ?? null
        put(`${side}_base_mm`, base, extra?.baseMm)
        put(`${side}_step_price`, base === null ? null : (row[`${side}_step_price`] ?? 0), extra?.price)
        put(`${side}_step_cost`, base === null ? null : row[`${side}_step_cost`], extra?.cost)
      }
      if (!sameSet(row.group_ids, item.groupIds) || !sameSet(row.disabled_option_ids, item.disabledOptionIds)) out.add('groups')
      break
    case 'option_groups':
      put('name', row.name, item.name)
      put('select_mode', row.select_mode, item.select)
      put('required', row.required, item.required)
      put('unit', row.unit, item.unit)
      put('qty_basis', row.qty_basis, item.qtyBasis)
      break
    case 'options':
      put('name', row.name, item.name)
      put('price', row.price, item.price)
      put('cost', row.cost, item.cost)
      put('group_id', row.group_id, item.groupId)
      break
    case 'auto_items':
      put('name', row.name, item.name)
      put('price', row.price, item.price)
      put('cost', row.cost, item.cost)
      put('unit', row.unit, item.unit)
      put('qty_basis', row.qty_basis, item.qtyBasis)
      put('when', canon(row.when), canon(item.when))
      break
    case 'promo_rules':
      put('name', row.name, item.name)
      put('kind', row.kind, item.kind)
      put('when', canon(row.when), canon(item.when))
      // 값이 든 열 이름으로 보고한다(정액은 amount_won, 정률은 percent).
      if (!same(row.amount_won ?? row.percent, item.value)) out.add(row.kind === 'percent' ? 'percent' : 'amount_won')
      break
    case 'service_areas':
      put('name', row.name, item.name)
      put('fee', row.fee, item.fee)
      break
  }
  return out
}

// 옵션 고친 칸. 그룹이 숨겨졌으면 옵션은 문서에 없으므로 표시하지 않는다.
export function optionChanges(row: Row, groupHidden: boolean, doc: PriceList | null): Set<string> | 'new' {
  return groupHidden ? new Set() : changedFields('options', row, doc)
}

// 설정 행이 없으면 기본값과 비교한다. 문서가 없으면 비교할 것이 없다.
export function changedSettings(row: SettingsRow | null, doc: PriceList | null): Set<string> {
  const out = new Set<string>()
  if (!doc) return out
  const cur = row ?? DEFAULT_SETTINGS
  const s = doc.settings
  const pub: SettingsRow = {
    vat_rate_pct: s.vatRatePct,
    vat_display: s.vatDisplay,
    max_discount_pct: s.maxDiscountPct,
    discount_warn_pct: s.discountWarnPct,
    cost_estimate_pct: s.costEstimatePct,
  }
  for (const k of Object.keys(pub) as (keyof SettingsRow)[]) {
    if (cur[k] !== pub[k]) out.add(k)
  }
  return out
}

// 오류 문구에 쓸 항목 이름을 덧붙인다. 이름이 없으면 문구만 쓴다.
export function publishErrorText(
  error: { message?: string; details?: string },
  names: (id: string) => string | undefined,
  users: (optionId: string) => string | undefined,
): string {
  const base = messageFor(error)
  const details = error.details ?? ''
  let label: string[] = []
  if (error.message === 'required group empty') {
    const [productId, groupId] = details.split(' ')
    label = [names(productId), names(groupId)].filter((x): x is string => Boolean(x))
  } else if (error.message === 'percent over 100') {
    label = [names(details)].filter((x): x is string => Boolean(x))
  } else if (error.message === 'condition option missing') {
    label = [users(details)].filter((x): x is string => Boolean(x))
  }
  if (label.length === 0) return base
  return `${base} (${label.join(' · ')})`
}
