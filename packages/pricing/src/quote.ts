import { parseQuoteInput, type QuoteInput } from './quote-input.ts'
import {
  areaLine, assertSafe, customLines, estimatedCount, exceedsThreshold, fillPercent, itemLines, promoLines,
  settle, sumAmount, sumCost, checkContext, type LineItem, type Warning,
} from './price.ts'
import { parsePriceList, type PriceList } from './schema.ts'

export interface DoorResult {
  label: string
  productId: string
  items: LineItem[]      // kind: 'product' | 'option' | 'auto' (출장비·직접 입력 없음)
  subtotal: number       // items 합
  promos: LineItem[]     // kind 'promo', amount 음수
  promoTotal: number     // promos 합(0 이하)
  net: number            // max(0, subtotal + promoTotal)
}

export interface QuoteResult {
  doors: DoorResult[]
  extras: LineItem[]     // kind 'area'(0 또는 1줄) + 'custom'
  base: number           // Σ net + Σ extras.amount  (상담자 할인 기준)
  discountRate: number   // 적용된 할인율(%) — 요청값을 0~maxDiscountPct로 자른 값
  discount: number
  supply: number
  vat: number
  total: number
  cost: number           // 모든 문 줄 + extras 원가 합
  // cost_estimated → 원가 추정 줄 수. discount_exceeds_amount → 0원으로 잘린 문 수(price()와 달리 count를 붙인다).
  warnings: Warning[]
}

// 문마다 상품·옵션·자동 항목과 그 문 안에서만 프로모션을 계산한다. 출장비·직접 입력·할인·부가세는 계약 단위.
export function priceQuote(doc: PriceList, input: QuoteInput): QuoteResult {
  const priced = parsePriceList(doc) // 저장된 문서도 믿지 않는다
  const quote = parseQuoteInput(input)
  const estimatePct = priced.settings.costEstimatePct

  const doorParts = quote.doors.map((d) => {
    checkContext(d.context)
    const built = itemLines(priced, d, d.context)
    fillPercent(built.lines, built.percent, estimatePct)
    const subtotal = sumAmount(built.lines)
    const promos = promoLines(priced, d.options, built.product, d.context, subtotal)
    const promoTotal = sumAmount(promos)
    const door: DoorResult = {
      label: d.label, productId: d.productId, items: built.lines, subtotal, promos, promoTotal,
      net: Math.max(0, subtotal + promoTotal),
    }
    return { door, clipped: subtotal + promoTotal < 0 }
  })
  const doors = doorParts.map((p) => p.door)

  const area = areaLine(priced, quote.areaId)
  const extras: LineItem[] = [...(area ? [area] : []), ...customLines(quote.custom, estimatePct)]

  const base = doors.reduce((s, d) => s + d.net, 0) + sumAmount(extras)
  const { rate: discountRate, discount, supply, vat, total } = settle(base, quote.discountPct, priced.settings, quote.pay)
  const cost = doors.reduce((s, d) => s + sumCost(d.items), 0) + sumCost(extras)

  const lines = [...doors.flatMap((d) => d.items), ...extras]
  const estimated = estimatedCount(lines)
  const warnings: Warning[] = estimated > 0 ? [{ code: 'cost_estimated', count: estimated }] : []
  const clippedCount = doorParts.filter((p) => p.clipped).length
  if (clippedCount > 0) warnings.push({ code: 'discount_exceeds_amount', count: clippedCount })

  const gross = doors.reduce((s, d) => s + d.subtotal, 0) + sumAmount(extras)
  const promoTotal = doors.reduce((s, d) => s + d.promoTotal, 0)
  const off = -promoTotal + discount
  if (exceedsThreshold(off, gross, priced.settings.discountWarnPct)) warnings.push({ code: 'discount_over_threshold' })

  assertSafe([
    base, discount, supply, vat, total, cost, gross, off,
    ...doors.flatMap((d) => [d.subtotal, d.promoTotal, d.net, ...d.items.flatMap((i) => [i.amount, i.cost]), ...d.promos.map((p) => p.amount)]),
    ...extras.flatMap((e) => [e.amount, e.cost]),
  ])
  return { doors, extras, base, discountRate, discount, supply, vat, total, cost, warnings }
}
