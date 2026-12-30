import type { QuoteInput } from './quote-input.ts'
import type { QuoteResult } from './quote.ts'

// 저장하는 스냅샷 상한(UTF-8 바이트). DB 함수의 1MiB 검사보다 작게 둔다.
export const SNAPSHOT_MAX_BYTES = 900_000

// 원가 키를 모두 뺀다(원가는 서버가 따로 저장한다)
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

// 서명 대상 내용. 화면(서명 전 크기 확인)과 sign-quote(저장)가 같은 것을 만든다.
export function quoteSnapshot(input: QuoteInput, result: QuoteResult): { input: QuoteInput; result: unknown } {
  // 서명본에는 원가 추정 경고를 남기지 않는다(원가 추정 여부는 내부 정보다). 원본 result는 그대로다.
  const shown = { ...result, warnings: result.warnings.filter((w) => w.code !== 'cost_estimated') }
  return { input: stripCost(input), result: stripCost(shown) }
}
