import { describe, expect, it } from 'vitest'
import type { Template } from './doorLook'
import { DOOR_SIZE, defaultHandle, handleLeaf, inQuad, leafQuads, openSide } from './doorShape'

const TEMPLATES: Template[] = ['triple', 'single_slide', 'swing']
const rad = (deg: number) => (deg * Math.PI) / 180

describe('DOOR_SIZE', () => {
  it('세 모양의 문 크기', () =>
    expect(DOOR_SIZE).toEqual({
      triple: { w: 1350, h: 2100 },
      single_slide: { w: 1100, h: 2100 },
      swing: { w: 900, h: 2100 },
    }))
})

describe('openSide', () => {
  it('손잡이가 왼쪽 절반이면 오른쪽으로 연다', () => {
    expect(openSide([0.1, 0.5])).toBe('right')
    expect(openSide([0.49, 0.5])).toBe('right')
  })
  it('오른쪽이나 가운데면 왼쪽으로 연다', () => {
    expect(openSide([0.9, 0.5])).toBe('left')
    expect(openSide([0.5, 0.5])).toBe('left')
  })
})

describe('defaultHandle', () => {
  it('모든 모양에서 0~1 안이고 가운데가 아니다', () => {
    for (const t of TEMPLATES) {
      const [x, y] = defaultHandle(t)
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThanOrEqual(1)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThanOrEqual(1)
      expect(x).not.toBe(0.5)
    }
  })
})

describe('leafQuads', () => {
  it('3연동: 닫힌 상태의 짝 세 개가 개구부를 빈틈없이 덮는다', () =>
    expect(leafQuads('triple', 0, [0.1, 0.5]).map((q) => [q[0][0], q[1][0]])).toEqual([
      [0, 450],
      [450, 900],
      [900, 1350],
    ]))
  it('3연동: 열리면 손잡이 반대쪽(오른쪽 2w/3)으로 모인다', () =>
    expect(leafQuads('triple', 1, [0.1, 0.5]).map((q) => q[0][0])).toEqual([900, 900, 900]))
  it('3연동: 손잡이가 오른쪽이면 왼쪽 0으로 모인다', () =>
    expect(leafQuads('triple', 1, [0.9, 0.5]).map((q) => q[0][0])).toEqual([0, 0, 0]))
  it('3연동: 중간값은 선형', () =>
    expect(leafQuads('triple', 0.5, [0.1, 0.5]).map((q) => q[0][0])).toEqual([450, 675, 900]))
  it('원슬라이딩: 손잡이 반대쪽으로 폭만큼 밀린다', () => {
    expect(leafQuads('single_slide', 0, [0.1, 0.5])[0][0][0] + 0).toBe(0)
    expect(leafQuads('single_slide', 1, [0.1, 0.5])[0][0][0]).toBe(1100)
    expect(leafQuads('single_slide', 1, [0.9, 0.5])[0][0][0]).toBe(-1100)
    expect(leafQuads('single_slide', 0, [0.9, 0.5])[0][0][0] + 0).toBe(0)
  })
  it('여닫이: 닫힌 상태는 문 전체', () => {
    const q = leafQuads('swing', 0, [0.1, 0.5])[0]
    expect(q).toEqual([
      [0, 0],
      [900, 0],
      [900, 2100],
      [0, 2100],
    ])
  })
  it('여닫이: 경첩은 손잡이 반대쪽(열림 방향 쪽), 자유 끝은 위·아래가 안으로 들어간다', () => {
    const open = 1
    const th = rad(75)
    const vw = 900 * Math.cos(th)
    const ins = 0.06 * 2100 * Math.sin(th)
    const q = leafQuads('swing', open, [0.1, 0.5])[0]
    // 손잡이가 왼쪽 → 경첩은 오른쪽(x = w)
    expect(q[1][0]).toBeCloseTo(900, 6)
    expect(q[2][0]).toBeCloseTo(900, 6)
    expect(q[1][1]).toBeCloseTo(0, 6)
    expect(q[2][1]).toBeCloseTo(2100, 6)
    expect(q[0][0]).toBeCloseTo(900 - vw, 6)
    expect(q[3][0]).toBeCloseTo(900 - vw, 6)
    expect(q[0][1]).toBeCloseTo(ins, 6)
    expect(q[3][1]).toBeCloseTo(2100 - ins, 6)
  })
  it('여닫이: 손잡이가 오른쪽이면 좌우가 뒤집힌다', () => {
    const q = leafQuads('swing', 1, [0.9, 0.5])[0]
    const vw = 900 * Math.cos(rad(75))
    expect(q[0][0]).toBeCloseTo(0, 6)
    expect(q[1][0]).toBeCloseTo(vw, 6)
    expect(q[2][0]).toBeCloseTo(vw, 6)
    expect(q[3][0]).toBeCloseTo(0, 6)
  })
})

describe('handleLeaf', () => {
  it('3연동: 손잡이가 놓인 짝과 짝 안 위치', () => {
    const a = handleLeaf('triple', [0.1, 0.5])
    expect(a.index).toBe(0)
    expect(a.u).toBeCloseTo(0.3, 6)
    expect(a.v).toBeCloseTo(0.5, 6)
    expect(handleLeaf('triple', [0.5, 0.2]).index).toBe(1)
    expect(handleLeaf('triple', [1, 0.5])).toEqual({ index: 2, u: 1, v: 0.5 })
  })
  it('원슬라이딩과 여닫이는 짝 하나', () => {
    expect(handleLeaf('single_slide', [0.25, 0.5])).toEqual({ index: 0, u: 0.25, v: 0.5 })
    expect(handleLeaf('swing', [0.9, 0.1])).toEqual({ index: 0, u: 0.9, v: 0.1 })
  })
})

describe('inQuad', () => {
  it('단위 사각형에서는 좌표가 그대로', () =>
    expect(inQuad([[0, 0], [1, 0], [1, 1], [0, 1]], 0.25, 0.5)).toEqual([0.25, 0.5]))
  it('두 변을 따라 보간', () => {
    const p = inQuad([[0, 0], [10, 0], [10, 20], [0, 20]], 0.5, 0.5)
    expect(p[0]).toBeCloseTo(5, 6)
    expect(p[1]).toBeCloseTo(10, 6)
  })
})

describe('닫힌 상태에서 손잡이 위치 왕복', () => {
  it('모든 모양에서 handleLeaf → leafQuads → inQuad가 원래 자리(문 좌표)로 돌아온다', () => {
    for (const t of TEMPLATES) {
      const { w, h } = DOOR_SIZE[t]
      for (const p of [
        [0.1, 0.5],
        [0.9, 0.2],
        [0.5, 0.75],
        [0.34, 0.9],
      ] as [number, number][]) {
        const leaf = handleLeaf(t, p)
        const q = leafQuads(t, 0, p)[leaf.index]
        const [x, y] = inQuad(q, leaf.u, leaf.v)
        expect(x).toBeCloseTo(p[0] * w, 6)
        expect(y).toBeCloseTo(p[1] * h, 6)
      }
    }
  })
})
