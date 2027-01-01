import { quoteSnapshot, type LineItem, type QuoteInput, type QuoteResult } from '../../../packages/pricing/src/index.ts'

export interface SignatureCosts {
  total: number
  customCosts: 'merged' | 'missing' | 'none'
  doors: { items: number[]; promos: number[] }[]
  extras: number[]
}

// 직접 입력의 cost는 서버 원가 행에서만 온다. 클라이언트가 보낸 cost는 모든 경로에서 버린다.
// 행이 없거나 길이가 다르면(missing) 원가 없이 계산하고, 행의 null 자리도 cost 키를 뺀다.
// 청구 줄(item)의 원가는 줄 배열이 아니라 항목별 칸에서 온다(0050).
export function mergeCustomCosts(
  input: QuoteInput,
  row: (number | null)[] | null,
  items: Record<string, number | null> | null = null,
): { input: QuoteInput; customCosts: SignatureCosts['customCosts'] } {
  const aligned: (number | null)[] | null = row !== null && row.length === input.custom.length ? row : null
  const customCosts: SignatureCosts['customCosts'] = input.custom.length === 0
    ? 'none'
    : aligned === null ? 'missing' : 'merged'
  const custom = input.custom.map((c, i) => {
    const line = { ...c }
    delete line.cost
    const cost = line.item === undefined ? (aligned === null ? null : aligned[i]) : (items?.[line.item] ?? null)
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
