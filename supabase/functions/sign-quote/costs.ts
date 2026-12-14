import type { LineItem, QuoteInput, QuoteResult } from '../../../packages/pricing/src/index.ts'

export interface SignatureCosts {
  total: number
  customCosts: 'merged' | 'missing' | 'none'
  doors: { items: number[]; promos: number[] }[]
  extras: number[]
}

// 직접 입력의 cost는 서버 원가 행에서만 온다. 클라이언트가 보낸 cost는 모든 경로에서 버린다.
// 행이 없거나 길이가 다르면(missing) 원가 없이 계산하고, 행의 null 자리도 cost 키를 뺀다.
export function mergeCustomCosts(
  input: QuoteInput,
  row: (number | null)[] | null,
): { input: QuoteInput; customCosts: SignatureCosts['customCosts'] } {
  const aligned: (number | null)[] | null = row !== null && row.length === input.custom.length ? row : null
  const customCosts: SignatureCosts['customCosts'] = input.custom.length === 0
    ? 'none'
    : aligned === null ? 'missing' : 'merged'
  const custom = input.custom.map((c, i) => {
    const { name, qty, price } = c
    const cost = aligned === null ? null : aligned[i]
    return cost === null ? { name, qty, price } : { name, qty, price, cost }
  })
  return { input: { ...input, custom }, customCosts }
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
  // 서명본에는 원가 추정 경고를 남기지 않는다(원가 추정 여부는 내부 정보다). 원본 result는 그대로다.
  const shown = { ...result, warnings: result.warnings.filter((w) => w.code !== 'cost_estimated') }
  return {
    snapshot: { input: stripCost(input), result: stripCost(shown) },
    costs,
  }
}
