import { parsePriceList, price, type PriceList, type When } from '@munora/pricing'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SETTINGS,
  buildWhen,
  changedFields,
  changedSettings,
  condOf,
  docOptionVisible,
  formatWon,
  lookPatch,
  optionChanges,
  parsePct,
  parseWon,
  promoKindPatch,
  publishErrorText,
  templatePatch,
  templateValue,
  unitPatch,
} from './pricing'

it.each([['1,200,000', 1_200_000], ['1200000원', 1_200_000], [' 0 ', 0], ['', null], ['-1', null], ['1.5', null], ['1000000000001', null]])('parseWon(%s)', (t, n) => expect(parseWon(t)).toBe(n))
it('formatWon', () => expect(formatWon(1_200_000)).toBe('1,200,000'))
it.each([['10', 10], ['100', 100], ['101', null], ['3.5', null]])('parsePct(%s)', (t, n) => expect(parsePct(t)).toBe(n))

it('condOf는 DB valid_when과 같은 키만 만든다', () => {
  expect(condOf('always')).toEqual({ type: 'always' })
  expect(condOf('product_flag')).toEqual({ type: 'product_flag', flag: 'auto' })
  expect(condOf('option', 'o1')).toEqual({ type: 'option', optionId: 'o1' })
  expect(condOf('context_flag', ' kick ')).toEqual({ type: 'context_flag', flag: 'kick' })
  expect(condOf('subtotal_min', '3,000,000')).toEqual({ type: 'subtotal_min', amount: 3_000_000 })
  expect(condOf('option', '')).toBeNull()
  expect(condOf('context_flag', '  ')).toBeNull()
})
it('buildWhen: 자동 항목은 최소 금액 조건 불가, 잘못된 조건이 하나라도 있으면 null', () => {
  expect(buildWhen('all', [condOf('subtotal_min', '1')], false)).toBeNull()
  expect(buildWhen('any', [condOf('always'), null], true)).toBeNull()
  expect(buildWhen('any', [], true)).toEqual({ match: 'all', conds: [] })
})
it('빈 any 조건은 엔진에서도 항상 적용된다(모든 견적)', () => {
  const when = buildWhen('any', [], true)
  expect(when).not.toBeNull()
  const doc: PriceList = { ...DOC, promos: [{ id: 'r2', name: '무조건', kind: 'amount', value: 1_000, when: when as When }] }
  const sel = { productId: 'p1', options: {}, areaId: null, custom: [], discountPct: 0 }
  const q = price(doc, sel, { widthMm: 1000, heightMm: 1000, qty: {}, flags: [] })
  expect(q.promos.map((p) => p.refId)).toEqual(['r2'])
})
it('buildWhen 결과는 엔진이 받는다', () => {
  const when = buildWhen('all', [condOf('product_flag'), condOf('option', 'o1'), condOf('subtotal_min', '3000000')], true)
  expect(when).not.toBeNull()
  const doc = { version: 1, settings: { vatRatePct: 10, vatDisplay: 'exclusive', maxDiscountPct: 50, discountWarnPct: 20, costEstimatePct: 60 },
    products: [], groups: [{ id: 'g', name: 'G', select: 'single', required: false, unit: 'fixed' }],
    options: [{ id: 'o1', groupId: 'g', name: 'O', price: 0 }], autoItems: [],
    promos: [{ id: 'p', name: 'P', kind: 'amount', value: 1, when }], areas: [] }
  expect(() => parsePriceList(doc)).not.toThrow()
})
it('unitPatch·promoKindPatch는 함께 바뀌어야 하는 열을 한 번에 만든다', () => {
  expect(unitPatch('per_qty', null)).toEqual({ unit: 'per_qty', qty_basis: 'leaves' })
  expect(unitPatch('per_qty', 'handle_leaves')).toEqual({ unit: 'per_qty', qty_basis: 'handle_leaves' })
  expect(unitPatch('fixed', 'leaves')).toEqual({ unit: 'fixed', qty_basis: null })
  expect(promoKindPatch('percent', 3)).toEqual({ kind: 'percent', percent: 3, amount_won: null })
  expect(promoKindPatch('amount', 50_000)).toEqual({ kind: 'amount', amount_won: 50_000, percent: null })
})

const WHEN: When = { match: 'all', conds: [{ type: 'always' }] }
const DOC: PriceList = {
  version: 1,
  settings: { vatRatePct: 10, vatDisplay: 'exclusive', maxDiscountPct: 50, discountWarnPct: 20, costEstimatePct: 60 },
  products: [{ id: 'p1', name: '3연동', price: 1_200_000, leaves: 3, auto: false, groupIds: ['g1'], disabledOptionIds: [] }],
  groups: [{ id: 'g1', name: '색상', select: 'single', required: false, unit: 'fixed' }],
  options: [],
  autoItems: [],
  promos: [{ id: 'r1', name: '정액 할인', kind: 'amount', value: 50_000, when: WHEN }],
  areas: [],
}

describe('changedFields', () => {
  it('판매가만 바뀜 → {price}', () => {
    const row = { id: 'p1', name: '3연동', price: 1_300_000, cost: null, leaves: 3, auto: false, group_ids: ['g1'], disabled_option_ids: [], hidden: false }
    expect(changedFields('products', row, DOC)).toEqual(new Set(['price']))
  })
  it('원가 null과 키 없음은 같다', () => {
    const row = { id: 'p1', name: '3연동', price: 1_200_000, cost: null, leaves: 3, auto: false, group_ids: ['g1'], disabled_option_ids: [], hidden: false }
    expect(changedFields('products', row, DOC)).toEqual(new Set())
  })
  it('치수 추가금: 기본 치수가 비면 금액은 비교하지 않고, 문서와 같으면 고친 칸이 없다', () => {
    const row = { id: 'p1', name: '3연동', price: 1_200_000, cost: null, leaves: 3, auto: false, group_ids: ['g1'], disabled_option_ids: [], hidden: false }
    expect(changedFields('products', { ...row, width_base_mm: null, width_step_price: 15_000 }, DOC)).toEqual(new Set())
    const sized = { ...DOC, products: DOC.products.map((p) => ({ ...p, widthExtra: { baseMm: 1200, price: 0 } })) }
    expect(changedFields('products', { ...row, width_base_mm: 1200, width_step_price: null, width_step_cost: null }, sized)).toEqual(new Set())
    expect(changedFields('products', { ...row, width_base_mm: 1300, width_step_price: null, width_step_cost: null }, sized)).toEqual(new Set(['width_base_mm']))
  })
  it('문서에 없는 보이는 행 → new', () => {
    const row = { id: 'p9', name: '새 상품', price: 0, cost: null, leaves: 1, auto: false, group_ids: [], disabled_option_ids: [], hidden: false }
    expect(changedFields('products', row, DOC)).toBe('new')
  })
  it('숨긴 행이 문서에 있음 → {hidden}', () => {
    const row = { id: 'p1', name: '3연동', price: 1_200_000, cost: null, leaves: 3, auto: false, group_ids: ['g1'], disabled_option_ids: [], hidden: true }
    expect(changedFields('products', row, DOC)).toEqual(new Set(['hidden']))
  })
  it('그룹 select_mode는 select와 비교', () => {
    const row = { id: 'g1', name: '색상', select_mode: 'multi', required: false, unit: 'fixed', qty_basis: null, hidden: false }
    expect(changedFields('option_groups', row, DOC)).toEqual(new Set(['select_mode']))
  })
  it('프로모션 정액 금액은 value와 비교', () => {
    const row = { id: 'r1', name: '정액 할인', kind: 'amount', amount_won: 40_000, percent: null, when: WHEN, hidden: false }
    expect(changedFields('promo_rules', row, DOC)).toEqual(new Set(['amount_won']))
  })
  it('연결 그룹 집합이 다르면 {groups}', () => {
    const row = { id: 'p1', name: '3연동', price: 1_200_000, cost: null, leaves: 3, auto: false, group_ids: ['g1', 'g2'], disabled_option_ids: [], hidden: false }
    expect(changedFields('products', row, DOC)).toEqual(new Set(['groups']))
  })
})

// 문서의 disabledOptionIds 대상: 연결과 무관하게 보이는 옵션(보이는 그룹 소속)
it('docOptionVisible: 숨긴 옵션·숨긴 그룹의 옵션은 문서에 없다', () => {
  const hidden = new Set(['g2'])
  expect(docOptionVisible({ group_id: 'g1', hidden: false }, hidden)).toBe(true)
  expect(docOptionVisible({ group_id: 'g2', hidden: false }, hidden)).toBe(false)
  expect(docOptionVisible({ group_id: 'g1', hidden: true }, hidden)).toBe(false)
})

// 숨긴 그룹의 옵션은 문서에 없으므로 'new'로 남지 않는다
it('optionChanges: 그룹이 숨겨졌으면 표시하지 않는다', () => {
  const row = { id: 'o9', name: '새 옵션', group_id: 'g2', price: 0, cost: null, hidden: false }
  expect(optionChanges(row, true, DOC)).toEqual(new Set())
  expect(optionChanges(row, false, DOC)).toBe('new')
})

it('changedSettings: 설정 행이 없으면 기본값과 비교', () => {
  expect(changedSettings(null, DOC).size).toBe(0)
  expect(changedSettings({ vat_rate_pct: 0, vat_display: 'exclusive', max_discount_pct: 50, discount_warn_pct: 20, cost_estimate_pct: 60 }, DOC)).toEqual(new Set(['vat_rate_pct']))
})

it('DEFAULT_SETTINGS는 기본값 10/exclusive/50/20/60', () => {
  expect(DEFAULT_SETTINGS).toEqual({ vat_rate_pct: 10, vat_display: 'exclusive', max_discount_pct: 50, discount_warn_pct: 20, cost_estimate_pct: 60 })
})

it('publishErrorText', () => {
  const names = (id: string) => ({ p1: '3연동', g1: '색상', o6: '야간' } as Record<string, string>)[id]
  const users = (id: string) => (id === 'o7' ? '자동+센서' : undefined)
  expect(publishErrorText({ message: 'required group empty', details: 'p1 g1' }, names, users)).toBe('필수 옵션 그룹에 이 상품에서 고를 수 있는 옵션이 없습니다. (3연동 · 색상)')
  expect(publishErrorText({ message: 'percent over 100', details: 'o6' }, names, users)).toBe('비율 항목(판매가·원가)은 100을 넘을 수 없습니다. (야간)')
  expect(publishErrorText({ message: 'condition option missing', details: 'o7' }, names, users)).toBe('조건에 쓴 옵션이 숨겨졌거나 지워졌습니다. (자동+센서)')
  expect(publishErrorText({ message: 'percent promos over 100' }, names, users)).toBe('정률 할인을 모두 더하면 100%를 넘습니다.')
})

it('templatePatch: 세 모양만 받고 그림 없음·모르는 값은 null', () => {
  expect(templatePatch('swing')).toEqual({ template_key: 'swing' })
  expect(templatePatch('triple')).toEqual({ template_key: 'triple' })
  expect(templatePatch('single_slide')).toEqual({ template_key: 'single_slide' })
  expect(templatePatch('')).toEqual({ template_key: null })
  expect(templatePatch('bogus')).toEqual({ template_key: null })
})

it('templateValue: 화면에 보일 값, 모르는 값은 그림 없음(빈 문자열)', () => {
  expect(templateValue('swing')).toBe('swing')
  expect(templateValue(null)).toBe('')
  expect(templateValue('bogus')).toBe('')
})

it('lookPatch는 다른 키를 남기고 효과를 look에 넣는다', () => {
  expect(lookPatch({ note: 'x', look: { glass: 'frosted' } }, { frame: '#112233' })).toEqual({ attrs: { note: 'x', look: { frame: '#112233' } } })
  expect(lookPatch({ note: 'x' }, { bars: 'grid' })).toEqual({ attrs: { note: 'x', look: { bars: 'grid' } } })
})

it('lookPatch가 null이면 look 키만 지운다', () => {
  expect(lookPatch({ note: 'x', look: { handle: 'knob' } }, null)).toEqual({ attrs: { note: 'x' } })
  expect(lookPatch({}, null)).toEqual({ attrs: {} })
})