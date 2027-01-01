import { describe, expect, it } from 'vitest'
import { DESIGN_CODES, designOf, drawingOf, glassOutline } from './doorDesign'
import { DEFAULT_LOOK, type Look } from './doorLook'

const get = (code: string) => {
  const d = designOf(code)
  if (!d) throw new Error(code)
  return d
}
const top = (points: [number, number][], x: number) =>
  Math.min(...points.filter((p) => Math.abs(p[0] - x) < 1e-6).map((p) => p[1]))

describe('도면 코드', () => {
  it('사진의 82종이 모두 있고, 짝 수가 문 모양과 맞는다', () => {
    const count = (prefix: string) => DESIGN_CODES.filter((c) => c.startsWith(prefix)).length
    expect([count('ONE-'), count('SOLO-'), count('ASYM-'), count('TRIPLE-'), count('PAIR-')]).toEqual([23, 12, 15, 21, 11])
    for (const code of DESIGN_CODES) {
      const d = get(code)
      expect(d.leaves, code).toHaveLength(d.widths.length)
      expect(d.widths.reduce((a, b) => a + b, 0), code).toBeCloseTo(1)
    }
  })

  it('모르는 코드는 null', () => expect(designOf('ONE-99')).toBeNull())

  it('견본 도면과 둥근 모서리·간살 위치가 같다', () => {
    const corners = (code: string) => get(code).leaves.map((l) => Object.keys(l.corners ?? {}).sort().join())
    expect(corners('ONE-10')).toEqual(['bl,tl'])
    expect(corners('ONE-18')).toEqual(['br,tl'])
    expect(corners('ASYM-06')).toEqual(['tl,tr', 'tl'])
    expect(corners('ASYM-10')).toEqual(['br,tr', 'bl,tl'])
    expect(get('TRIPLE-16').leaves.map((l) => l.slats)).toEqual([[0.75, 1], [0.75, 1], [0.75, 1]])
  })
})

describe('drawingOf', () => {
  const look = (over: Partial<Look>): Look => ({ template: 'triple', ...DEFAULT_LOOK, ...over })

  it('도면 번호만 고르면 그 도면 그대로다', () => {
    expect(drawingOf(look({ design: 'TRIPLE-10' }))).toEqual(get('TRIPLE-10'))
  })

  it('돈을 내는 부품은 도면 위에 겹쳐 보이고, 도면에 있는 것은 그대로 둔다', () => {
    const d = drawingOf(look({ design: 'TRIPLE-11', parts: ['panel', 'split', 'arch'] }))
    expect(d.span).toEqual(get('TRIPLE-11').span)
    expect(d.leaves[0]).toMatchObject({ panel: 0.25, h: [0.78, 0.44] })
    expect(drawingOf(look({ design: 'TRIPLE-09', parts: ['panel'] })).leaves[0].panel).toBe(0.2)
  })

  it('돈을 내는 반달아치는 도면의 다른 곡선을 대신한다', () => {
    const d = drawingOf(look({ template: 'single_slide', design: 'ONE-11', parts: ['half_arch'] }))
    expect(d.span).toEqual({ tl: [1, 0.5], bl: [1, 0.5] })
    expect(d.leaves[0].corners).toBeUndefined()
    expect(drawingOf(look({ template: 'single_slide', design: 'ONE-14', parts: ['half_arch'] })).curve).toBeUndefined()
  })

  it('격자는 도면의 세로 살에 더해진다', () => {
    const d = drawingOf(look({ template: 'single_slide', design: 'ONE-02', bars: 'grid' }))
    expect(d.leaves[0].v).toEqual([0.35, 1 / 3, 2 / 3])
  })

  it('부분 간살은 도면의 손잡이 반대쪽에 둔다', () => {
    const d = drawingOf(look({ template: 'single_slide', design: 'ONE-01', bars: 'partial' }))
    expect(d.leaves[0].slats).toEqual([0, 0.3])
  })

  it('번호가 없으면 고른 간살·부품으로 도면을 만든다', () => {
    const d = drawingOf(look({ parts: ['arch', 'panel', 'band'] }))
    expect(d.widths).toHaveLength(3)
    expect(d.span).toEqual({ tl: 0.5, tr: 0.5 })
    expect(d.leaves[0]).toMatchObject({ panel: 0.25, h: [0.56, 0.6] })
  })

  it('세로 간살은 전체에, 부분 간살은 손잡이 반대쪽에 넣는다', () => {
    expect(drawingOf(look({ bars: 'vertical' })).leaves.map((l) => l.slats)).toEqual([[0, 1], [0, 1], [0, 1]])
    expect(drawingOf(look({ bars: 'partial' })).leaves.map((l) => l.slats)).toEqual([undefined, undefined, [0.7, 1]])
    expect(drawingOf(look({ template: 'single_slide', bars: 'partial' })).leaves[0].slats).toEqual([0.7, 1])
  })
})

// 좌표는 문 전체를 폭 w, 높이 h로 본 유리 영역(왼위가 0,0)
describe('glassOutline', () => {
  it('민무늬는 짝의 사각형', () => {
    expect(glassOutline(get('ONE-01'), 0, 100, 200)).toEqual(expect.arrayContaining([[0, 0], [100, 0], [100, 200], [0, 200]]))
  })

  it('아치는 가장자리가 가운데보다 아래에서 시작한다', () => {
    const p = glassOutline(get('ONE-11'), 0, 100, 200)
    expect(top(p, 0)).toBeCloseTo(50)
    expect(top(p, 50)).toBeCloseTo(0)
  })

  it('하부고시는 유리 아래를 올린다', () => {
    const p = glassOutline(get('SOLO-04'), 0, 100, 200)
    expect(Math.max(...p.map((q) => q[1]))).toBeCloseTo(200 * 0.76)
  })

  it('3연동에 걸친 아치는 짝 경계에서 이어진다', () => {
    const d = get('TRIPLE-10')
    const left = glassOutline(d, 0, 300, 600)
    const mid = glassOutline(d, 1, 300, 600)
    expect(top(left, 100)).toBeCloseTo(top(mid, 100))
    expect(top(left, 0)).toBeCloseTo(150)
  })

  it('반원 디자인(ONE-16)은 왼쪽 가운데에서 한 점이 된다', () => {
    const p = glassOutline(get('ONE-16'), 0, 100, 200)
    const atZero = p.filter((q) => q[0] === 0).map((q) => q[1])
    expect(Math.min(...atZero)).toBeCloseTo(100)
    expect(Math.max(...atZero)).toBeCloseTo(100)
  })
})
