import { describe, expect, it } from 'vitest'
import type { QuoteInput } from '../../../packages/pricing/src/index.ts'
import { priceQuote } from '../../../packages/pricing/src/index.ts'
import { golden, qdoc } from '../../../packages/pricing/src/quote.fixture.ts'
import { mergeCustomCosts, splitResult } from './costs.ts'

function twoCustom(): QuoteInput {
  return {
    ...golden(),
    custom: [
      { name: '보강', qty: 2, price: 15_000 },
      { name: '설치', qty: 1, price: 20_000 },
    ],
  }
}

describe('mergeCustomCosts', () => {
  it('작업 항목 표시를 남긴다', () => {
    const input = { ...golden(), custom: [{ name: '철거비', qty: 2, price: 50_000, item: 'w1', perDoor: true }] }
    expect(mergeCustomCosts(input, [null]).input.custom).toEqual(input.custom)
  })

  it('청구 줄의 원가는 항목별 칸에서 온다(줄 배열의 값은 쓰지 않는다)', () => {
    const input = { ...golden(), custom: [{ name: '보강', qty: 1, price: 1 }, { name: '철거비', qty: 2, price: 50_000, item: 'w1' }] }
    expect(mergeCustomCosts(input, [100, 7], { w1: 900 }).input.custom.map((c) => c.cost)).toEqual([100, 900])
    expect(mergeCustomCosts(input, null, null).input.custom.map((c) => c.cost)).toEqual([undefined, undefined])
  })

  it('직접 입력이 없고 원가 행도 없으면 none', () => {
    const input = { ...golden(), custom: [] }
    const merged = mergeCustomCosts(input, null)
    expect(merged.customCosts).toBe('none')
    expect(merged.input).toEqual(input)
  })

  it('직접 입력이 있고 원가 행이 맞으면 non-null 원가만 cost로 넣는다', () => {
    const input = twoCustom()
    const merged = mergeCustomCosts(input, [100, null])
    expect(merged.customCosts).toBe('merged')
    expect(merged.input.custom[0]).toEqual({ name: '보강', qty: 2, price: 15_000, cost: 100 })
    expect('cost' in merged.input.custom[1]).toBe(false)
    expect(merged.input.custom[1]).toEqual({ name: '설치', qty: 1, price: 20_000 })
  })

  it('원가 행의 null 자리에 클라이언트가 보낸 cost가 있어도 버린다', () => {
    const input = { ...golden(), custom: [{ name: '보강', qty: 2, price: 15_000, cost: 999 }] }
    const merged = mergeCustomCosts(input, [null])
    expect('cost' in merged.input.custom[0]).toBe(false)
  })

  it('원가 행이 없거나 길이가 다르면 입력 그대로 missing', () => {
    const input = twoCustom()
    const noRow = mergeCustomCosts(input, null)
    expect(noRow.customCosts).toBe('missing')
    expect(noRow.input).toEqual(twoCustom())
    const short = mergeCustomCosts(input, [100])
    expect(short.customCosts).toBe('missing')
    expect(short.input).toEqual(twoCustom())
  })

  it('원가 행이 없으면 클라이언트가 보낸 cost를 버린다', () => {
    const input = { ...golden(), custom: [{ name: '보강', qty: 2, price: 15_000, cost: 999 }] }
    const merged = mergeCustomCosts(input, null)
    expect(merged.customCosts).toBe('missing')
    expect(merged.input.custom[0]).toEqual({ name: '보강', qty: 2, price: 15_000 })
  })

  it('원가 행 길이가 맞지 않으면 클라이언트가 보낸 cost를 버린다', () => {
    const input = { ...golden(), custom: [{ name: '보강', qty: 2, price: 15_000, cost: 999 }, { name: '설치', qty: 1, price: 20_000, cost: 888 }] }
    const merged = mergeCustomCosts(input, [100])
    expect(merged.customCosts).toBe('missing')
    expect(merged.input.custom.some((c) => 'cost' in c)).toBe(false)
  })

  it('원래 input 객체를 바꾸지 않는다', () => {
    const input = twoCustom()
    mergeCustomCosts(input, [100, 200])
    expect(input.custom[0]).not.toHaveProperty('cost')
    expect(input.custom[1]).not.toHaveProperty('cost')
  })
})

describe('splitResult', () => {
  const input = twoCustom()
  const result = priceQuote(qdoc(), input)

  it('스냅샷에는 cost 키도 costEstimated 키도 어느 깊이에도 없다', () => {
    const merged = mergeCustomCosts(input, [100, 200])
    const { snapshot } = splitResult(merged.input, result, merged.customCosts)
    const json = JSON.stringify(snapshot)
    expect(json).not.toContain('"cost"')
    expect(json).not.toContain('"costEstimated"')
  })

  it('스냅샷의 input.custom[i]에도 cost가 없다', () => {
    const merged = mergeCustomCosts(input, [100, 200])
    const { snapshot } = splitResult(merged.input, result, merged.customCosts)
    for (const c of snapshot.input.custom) {
      expect('cost' in c).toBe(false)
    }
  })

  it('스냅샷은 입력과 결과의 나머지 값을 그대로 보존한다', () => {
    const { snapshot } = splitResult(input, result, 'missing')
    expect(snapshot.input.doors).toEqual(input.doors)
    expect(snapshot.input.areaId).toBe(input.areaId)
    expect(snapshot.input.discountPct).toBe(input.discountPct)
    const r = snapshot.result as { total: number; doors: { label: string }[] }
    expect(r.total).toBe(result.total)
    expect(r.doors.map((d) => d.label)).toEqual(result.doors.map((d) => d.label))
  })

  it('스냅샷 경고에 원가 추정 경고가 없다', () => {
    const input = { ...golden(), discountPct: 10 }
    const estimated = priceQuote(qdoc(), input)
    expect(estimated.warnings.some((w) => w.code === 'cost_estimated')).toBe(true)
    const { snapshot } = splitResult(input, estimated, 'none')
    const warnings = (snapshot.result as { warnings: { code: string }[] }).warnings
    expect(warnings.some((w) => w.code === 'cost_estimated')).toBe(false)
    expect(warnings.some((w) => w.code === 'discount_over_threshold')).toBe(true)
    // 원본 결과의 경고는 그대로다.
    expect(estimated.warnings.some((w) => w.code === 'cost_estimated')).toBe(true)
  })

  it('costs.total은 결과의 cost 합과 같다', () => {
    const { costs } = splitResult(input, result, 'missing')
    expect(costs.total).toBe(result.cost)
  })

  it('costs.doors[i].items는 결과 문의 원가 줄과 같다', () => {
    const { costs } = splitResult(input, result, 'missing')
    expect(costs.doors).toHaveLength(result.doors.length)
    result.doors.forEach((d, i) => {
      expect(costs.doors[i].items).toEqual(d.items.map((l) => l.cost))
      expect(costs.doors[i].promos).toEqual(d.promos.map((l) => l.cost))
    })
  })

  it('costs.extras는 extras 줄의 원가와 같고 customCosts를 그대로 전한다', () => {
    const merged = mergeCustomCosts(input, [100, 200])
    const { costs } = splitResult(merged.input, result, merged.customCosts)
    expect(costs.extras).toEqual(result.extras.map((l) => l.cost))
    expect(costs.customCosts).toBe('merged')
  })
})
