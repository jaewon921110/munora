import type { PriceList } from './schema.ts'
import type { QuoteInput } from './quote-input.ts'

// 여러 문 견적 시험용 가격표와 골든 입력. 시험 전용.
export function qdoc(): PriceList {
  return {
    version: 1,
    settings: { vatRatePct: 10, vatDisplay: 'exclusive', maxDiscountPct: 50, discountWarnPct: 20, costEstimatePct: 60 },
    products: [
      { id: 'p1', name: '3연동', price: 1_000_000, cost: 600_000, leaves: 3, auto: false, groupIds: ['color', 'pct'], disabledOptionIds: [] },
      { id: 'p2', name: '여닫이', price: 500_000, cost: 300_000, leaves: 1, auto: false, groupIds: ['color'], disabledOptionIds: [] },
    ],
    groups: [
      { id: 'color', name: '색상', select: 'single', required: true, unit: 'fixed' },
      { id: 'pct', name: '비율', select: 'single', required: false, unit: 'percent' },
    ],
    options: [
      { id: 'c1', groupId: 'color', name: '화이트', price: 0, cost: 0 },
      { id: 'c2', groupId: 'color', name: '블랙', price: 60_000, cost: 30_000 },
      { id: 'q1', groupId: 'pct', name: '할증 10%', price: 10, cost: 0 },
    ],
    autoItems: [],
    promos: [
      { id: 'pa', name: '정액 5만', kind: 'amount', value: 50_000, when: { match: 'all', conds: [{ type: 'always' }] } },
      { id: 'pb', name: '블랙 10%', kind: 'percent', value: 10, when: { match: 'all', conds: [{ type: 'option', optionId: 'c2' }] } },
      { id: 'pm', name: '100만 이상 3만', kind: 'amount', value: 30_000, when: { match: 'all', conds: [{ type: 'subtotal_min', amount: 1_000_000 }] } },
    ],
    areas: [{ id: 'r1', name: '서울', fee: 50_000 }],
  }
}

export function golden(): QuoteInput {
  return {
    doors: [
      { label: '현관', productId: 'p1', options: { color: ['c2'] }, context: { widthMm: 1200, heightMm: 2300, qty: {}, flags: [] } },
      { label: '거실', productId: 'p2', options: { color: ['c1'] }, context: { widthMm: 900, heightMm: 2100, qty: {}, flags: [] } },
    ],
    areaId: 'r1',
    custom: [{ name: '보강', qty: 2, price: 15_000 }],
    discountPct: 5,
  }
}
