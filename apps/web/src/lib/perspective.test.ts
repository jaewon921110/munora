import { describe, expect, it } from 'vitest'
import { applyH, defaultQuad, homography, invertH, isValidQuad, toMatrix3d, type Point, type Quad } from './perspective'

const Q: Quad = [
  [10, 20],
  [310, 40],
  [300, 700],
  [30, 690],
]

// CSS matrix3d 문자열을 다시 읽어 점에 적용한다(열 우선, 4x4, z 무시 없이 전부 계산).
function applyMatrix3d(css: string, p: Point): Point {
  const v = css.slice(css.indexOf('(') + 1, -1).split(',').map(Number)
  const x = p[0]
  const y = p[1]
  const col = (i: number) => [v[i * 4], v[i * 4 + 1], v[i * 4 + 2], v[i * 4 + 3]]
  const c0 = col(0)
  const c1 = col(1)
  const c3 = col(3)
  const r = [0, 1, 2, 3].map((k) => c0[k] * x + c1[k] * y + c3[k])
  return [r[0] / r[3], r[1] / r[3]]
}

describe('homography', () => {
  it('네 모서리가 정확히 옮겨지고 역변환이 되돌린다', () => {
    const m = homography(900, 2100, Q)
    expect(applyH(m, [0, 0])[0]).toBeCloseTo(10, 6)
    expect(applyH(m, [900, 2100])[0]).toBeCloseTo(300, 6)
    expect(applyH(m, [900, 2100])[1]).toBeCloseTo(700, 6)
    expect(applyH(invertH(m), [310, 40])[1]).toBeCloseTo(0, 6)
    expect(applyH(invertH(m), [310, 40])[0]).toBeCloseTo(900, 6)
  })
  it('안쪽 점도 역변환으로 원래 자리에 돌아온다', () => {
    const m = homography(1350, 2100, Q)
    const back = applyH(invertH(m), applyH(m, [400, 1000]))
    expect(back[0]).toBeCloseTo(400, 6)
    expect(back[1]).toBeCloseTo(1000, 6)
  })
})

describe('toMatrix3d', () => {
  it('열 우선 행렬이 같은 변환을 준다', () => {
    const m = homography(900, 2100, Q)
    const css = toMatrix3d(m)
    expect(css.startsWith('matrix3d(')).toBe(true)
    for (const p of [
      [0, 0],
      [900, 0],
      [900, 2100],
      [0, 2100],
      [450, 1050],
    ] as Point[]) {
      const a = applyH(m, p)
      const b = applyMatrix3d(css, p)
      expect(b[0]).toBeCloseTo(a[0], 6)
      expect(b[1]).toBeCloseTo(a[1], 6)
    }
  })
})

describe('isValidQuad', () => {
  it('볼록한 시계 방향 사각형은 통과', () => expect(isValidQuad(Q)).toBe(true))
  it('꼬인 모양 거부', () => expect(isValidQuad([[0, 0], [1, 1], [1, 0], [0, 1]])).toBe(false))
  it('세 점이 일직선이면 거부', () => expect(isValidQuad([[0, 0], [0.5, 0], [1, 0], [0, 1]])).toBe(false))
  it('반시계 방향 거부', () => expect(isValidQuad([[0, 0], [0, 1], [1, 1], [1, 0]])).toBe(false))
  it('NaN 포함 거부', () => expect(isValidQuad([[0, 0], [Number.NaN, 0], [1, 1], [0, 1]])).toBe(false))
})

describe('defaultQuad', () => {
  it('가운데에 사진 높이의 70%, 문 비율을 지킨다', () => {
    const q = defaultQuad(1000, 600, 900, 2100)
    expect(q[0][1]).toBeCloseTo(0.15, 6)
    expect(q[2][1]).toBeCloseTo(0.85, 6)
    const hPx = (q[2][1] - q[0][1]) * 600
    const wPx = (q[1][0] - q[0][0]) * 1000
    expect(hPx).toBeCloseTo(420, 6)
    expect(wPx / hPx).toBeCloseTo(900 / 2100, 6)
    expect((q[0][0] + q[1][0]) / 2).toBeCloseTo(0.5, 6)
  })
  it('결과는 유효한 사각형이고 0~1 안', () => {
    const q = defaultQuad(1000, 600, 1350, 2100)
    expect(isValidQuad(q)).toBe(true)
    for (const [x, y] of q) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThanOrEqual(1)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThanOrEqual(1)
    }
  })
})

describe('defaultQuad 세로로 긴 사진', () => {
  it('폭이 사진 폭의 90%를 넘지 않고 문 비율을 지키며 0~1 안에 든다', () => {
    const q = defaultQuad(600, 3000, 1350, 2100)
    for (const [x, y] of q) {
      expect(x).toBeGreaterThanOrEqual(0)
      expect(x).toBeLessThanOrEqual(1)
      expect(y).toBeGreaterThanOrEqual(0)
      expect(y).toBeLessThanOrEqual(1)
    }
    const wPx = (q[1][0] - q[0][0]) * 600
    const hPx = (q[2][1] - q[0][1]) * 3000
    expect(wPx).toBeCloseTo(540, 6)
    expect(wPx / hPx).toBeCloseTo(1350 / 2100, 6)
    expect((q[0][0] + q[1][0]) / 2).toBeCloseTo(0.5, 6)
    expect((q[0][1] + q[2][1]) / 2).toBeCloseTo(0.5, 6)
    expect(isValidQuad(q)).toBe(true)
  })
})
