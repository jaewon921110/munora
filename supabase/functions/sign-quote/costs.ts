import { quoteSnapshot, type LineItem, type QuoteInput, type QuoteResult } from '../../../packages/pricing/src/index.ts'

export interface SignatureCosts {
  total: number
  customCosts: 'merged' | 'missing' | 'none'
  doors: { items: number[]; promos: number[] }[]
  extras: number[]
}

// 직접 입력의 cost는 서버 원가 행에서만 온다. 클라이언트가 보낸 cost는 모든 경로에서 버린다.
// 행이 없으면(missing) 원가 없이 계산한다. 원가는 줄의 키(청구 줄은 item, 일반 줄은 id)로 찾는다(0054).
export function mergeCustomCosts(
  input: QuoteInput,
  items: Record<string, number | null> | null,
): { input: QuoteInput; customCosts: SignatureCosts['customCosts'] } {
  const customCosts: SignatureCosts['customCosts'] = input.custom.length === 0
    ? 'none'
    : items === null ? 'missing' : 'merged'
  const custom = input.custom.map((c) => {
    const line = { ...c }
    delete line.cost
    const key = line.item ?? line.id
    const cost = key === undefined ? null : (items?.[key] ?? null)
    return cost === null ? line : { ...line, cost }
  })
  return { input: { ...input, custom }, customCosts }
}

export function splitResult(
  input: QuoteInput,
  result: QuoteResult,
  customCosts: SignatureCosts['customCosts'],
): { snapshot: { input: QuoteInput; result: unknown }; costs: SignatureCosts } {
  const costs: SignatureCosts = {
    total: result.cost,
    customCosts,
    doors: result.doors.map((d) => ({
      items: d.items.map((l: LineItem) => l.cost),
      promos: d.promos.map((l: LineItem) => l.cost),
    })),
    extras: result.extras.map((l: LineItem) => l.cost),
  }
  return { snapshot: quoteSnapshot(input, result), costs }
}
