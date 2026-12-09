import type { LineItem, QuoteInput, QuoteResult } from '../../../packages/pricing/src/index.ts'

export interface SignatureCosts {
  total: number
  customCosts: 'merged' | 'missing' | 'none'
  doors: { items: number[]; promos: number[] }[]
  extras: number[]
}

// DB에서 읽은 직접 입력 원가 행을 입력에 합친다. null인 자리는 cost 키를 빼고, 클라이언트가 보낸 cost도 버린다.
export function mergeCustomCosts(
  input: QuoteInput,
  row: (number | null)[] | null,
): { input: QuoteInput; customCosts: SignatureCosts['customCosts'] } {
  if (input.custom.length === 0) return { input, customCosts: 'none' }
  if (row === null || row.length !== input.custom.length) return { input, customCosts: 'missing' }
  const custom = input.custom.map((c, i) => {
    const { name, qty, price } = c
    const cost = row[i]
    return cost === null ? { name, qty, price } : { name, qty, price, cost }
  })
  return { input: { ...input, custom }, customCosts: 'merged' }
}

// 스냅샷(서명 대상 내용)에서 원가 키를 모두 뺀다. 원가는 costs로만 따로 보낸다.
function stripCost<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripCost) as T
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) {
      if (k === 'cost' || k === 'costEstimated') continue
      out[k] = stripCost(v)
    }
    return out as T
  }
  return value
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
  return {
    snapshot: { input: stripCost(input), result: stripCost(result) },
    costs,
  }
}
