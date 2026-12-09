import { describe, expect, it } from 'vitest'
import { PricingError, parsePriceList, type PriceList, type When } from './index.ts'

function valid(): PriceList {
  return {
    version: 1,
    settings: { vatRatePct: 10, vatDisplay: 'exclusive', maxDiscountPct: 50, discountWarnPct: 20, costEstimatePct: 60 },
    products: [{ id: 't1', name: '3연동', price: 1_200_000, leaves: 3, auto: false, groupIds: ['color'], disabledOptionIds: [] }],
    groups: [{ id: 'color', name: '프레임 색상', select: 'single', required: true, unit: 'fixed' }],
    options: [{ id: 'c1', groupId: 'color', name: '화이트', price: 0 }],
    autoItems: [],
    promos: [],
    areas: [{ id: 'r1', name: '서울', fee: 50_000 }],
  }
}

function codeOf(input: unknown): string | null {
  try {
    parsePriceList(input)
    return null
  } catch (e) {
    return e instanceof PricingError ? e.code : 'not-pricing-error'
  }
}

const always: When = { match: 'all', conds: [{ type: 'always' }] }

describe('parsePriceList', () => {
  it('올바른 문서는 같은 값을 돌려준다', () => {
    expect(parsePriceList(valid())).toEqual(valid())
  })

  it.each<[string, (d: PriceList) => void]>([
    ['음수 단가', (d) => { d.products[0].price = -1 }],
    ['소수 단가', (d) => { d.options[0].price = 1000.5 }],
    ['정률 101', (d) => { d.promos.push({ id: 'p', name: 'p', kind: 'percent', value: 101, when: always }) }],
    ['부가세율 음수', (d) => { d.settings.vatRatePct = -1 }],
    ['옵션의 그룹이 없음', (d) => { d.options[0].groupId = 'nope' }],
    ['상품 groupIds에 없는 그룹', (d) => { d.products[0].groupIds = ['nope'] }],
    ['disabledOptionIds에 없는 옵션', (d) => { d.products[0].disabledOptionIds = ['nope'] }],
    ['조건의 optionId가 없음', (d) => {
      d.promos.push({ id: 'p', name: 'p', kind: 'amount', value: 1, when: { match: 'all', conds: [{ type: 'option', optionId: 'nope' }] } })
    }],
    ['자동 항목 조건에 subtotal_min', (d) => {
      d.autoItems.push({ id: 'k1', name: '고시', price: 1, unit: 'fixed', when: { match: 'all', conds: [{ type: 'subtotal_min', amount: 1 }] } })
    }],
    ['per_qty 그룹에 qtyBasis 없음', (d) => { d.groups[0].unit = 'per_qty' }],
    ['정률 합 100 초과(60+50)', (d) => {
      d.promos.push({ id: 'a', name: 'a', kind: 'percent', value: 60, when: always })
      d.promos.push({ id: 'b', name: 'b', kind: 'percent', value: 50, when: always })
    }],
    ['version 2', (d) => { (d as { version: number }).version = 2 }],
    ['옵션 id 중복', (d) => { d.options.push({ ...d.options[0] }) }],
    ['그룹 id 중복', (d) => { d.groups.push({ ...d.groups[0] }) }],
    ['상품 id 중복', (d) => { d.products.push({ ...d.products[0] }) }],
    ['지역 id 중복', (d) => { d.areas.push({ ...d.areas[0] }) }],
    ['상품 groupIds 중복', (d) => { d.products[0].groupIds = ['color', 'color'] }],
    ['필수 그룹의 옵션을 상품에서 모두 끔', (d) => { d.products[0].disabledOptionIds = ['c1'] }],
  ])('거부: %s → invalid_doc', (_name, mutate) => {
    const d = valid()
    mutate(d)
    expect(codeOf(d)).toBe('invalid_doc')
  })

  it('비율 단위 옵션은 0~100만', () => {
    const d = valid()
    d.groups[0].unit = 'percent'
    d.options[0].price = 101
    expect(codeOf(d)).toBe('invalid_doc')
  })

  it('비율 단위 옵션의 원가도 0~100(%)', () => {
    const d = valid()
    d.groups[0].unit = 'percent'
    d.options[0] = { ...d.options[0], price: 10, cost: 30_000 }
    expect(codeOf(d)).toBe('invalid_doc')
  })

  it('그룹 per_area는 unsupported_rule', () => {
    const d = valid()
    d.groups[0].unit = 'per_area'
    expect(codeOf(d)).toBe('unsupported_rule')
  })

  it('자동 항목 table은 unsupported_rule', () => {
    const d = valid()
    d.autoItems.push({ id: 'k1', name: '고시', price: 1, unit: 'table', when: always })
    expect(codeOf(d)).toBe('unsupported_rule')
  })

  it('정률 합이 정확히 100이면 통과', () => {
    const d = valid()
    d.promos.push({ id: 'a', name: 'a', kind: 'percent', value: 60, when: always })
    d.promos.push({ id: 'b', name: 'b', kind: 'percent', value: 40, when: always })
    expect(codeOf(d)).toBeNull()
  })

  it('객체가 아니면 invalid_doc', () => {
    expect(codeOf(null)).toBe('invalid_doc')
  })
})
