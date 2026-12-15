import { describe, expect, it } from 'vitest'
import type { Look } from './doorLook'
import { doorPaint } from './doorPaint'
import { handleLeaf, inQuad } from './doorShape'
import type { Point, Quad } from './perspective'

const base: Look = { template: 'triple', frame: '#1f2937', glass: 'clear', bars: 'none', handle: 'bar' }
const at: Point = [0.9, 0.5]

// 볼록 사각형 안에 점이 있는지(변마다 같은 쪽)
function inside(q: Quad, p: Point): boolean {
  let pos = false
  let neg = false
  for (let i = 0; i < 4; i++) {
    const a = q[i]
    const b = q[(i + 1) % 4]
    const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])
    if (cross > 1e-9) pos = true
    if (cross < -1e-9) neg = true
  }
  return !(pos && neg)
}

const centre = (ps: Point[]): Point => [
  ps.reduce((s, p) => s + p[0], 0) / ps.length,
  ps.reduce((s, p) => s + p[1], 0) / ps.length,
]

const width = (q: Quad) => Math.max(...q.map((p) => p[0])) - Math.min(...q.map((p) => p[0]))

describe('doorPaint 짝', () => {
  it('triple은 짝 3개, swing은 1개', () => {
    expect(doorPaint(base, 0, at).leaves).toHaveLength(3)
    expect(doorPaint({ ...base, template: 'swing' }, 0, at).leaves).toHaveLength(1)
  })

  it('닫힘의 짝 폭 합은 문 폭', () => {
    const p = doorPaint(base, 0, at)
    expect(p.w).toBe(1350)
    expect(p.leaves.reduce((s, l) => s + width(l.outline), 0)).toBeCloseTo(1350, 6)
  })

  it('프레임 색과 유리 설정이 look을 따른다', () => {
    const p = doorPaint({ ...base, glass: 'bronze' }, 0, at)
    for (const l of p.leaves) {
      expect(l.frame).toBe('#1f2937')
      expect(l.glassOpacity).toBe(0.45)
    }
    expect(doorPaint({ ...base, glass: 'clear' }, 0, at).leaves[0].glassOpacity).toBe(0.18)
    expect(doorPaint({ ...base, glass: 'frosted' }, 0, at).leaves[0].glassOpacity).toBe(0.72)
    expect(doorPaint({ ...base, glass: 'gray' }, 0, at).leaves[0].glassOpacity).toBe(0.45)
  })

  it('간살 수: none 0, vertical 짝마다 2, grid 짝마다 6', () => {
    const count = (bars: Look['bars'], template: Look['template'] = 'swing') =>
      doorPaint({ ...base, template, bars }, 0, at).leaves.reduce((s, l) => s + l.bars.length, 0)
    expect(count('none')).toBe(0)
    expect(count('vertical')).toBe(2)
    expect(count('grid')).toBe(6)
    expect(count('vertical', 'triple')).toBe(6)
    expect(count('grid', 'triple')).toBe(18)
  })
})

describe('doorPaint 열림과 어둠', () => {
  it('열림 0이면 어둡지 않고, 1이면 어둡다', () => {
    expect(doorPaint(base, 0, at).dark).toBe(false)
    expect(doorPaint(base, 1, at).dark).toBe(true)
  })

  it('열면 짝이 움직인다', () => {
    const closed = doorPaint(base, 0, at).leaves.map((l) => l.outline[0][0])
    const opened = doorPaint(base, 1, at).leaves.map((l) => l.outline[0][0])
    expect(opened).not.toEqual(closed)
  })
})

describe('doorPaint 손잡이', () => {
  it('손잡이 종류가 look을 따르고 짝 번호를 가진다', () => {
    expect(doorPaint({ ...base, handle: 'knob' }, 0, at).handle).toMatchObject({ kind: 'knob', leaf: 2 })
    expect(doorPaint({ ...base, handle: 'recessed' }, 0, at).handle.kind).toBe('recessed')
  })

  it('bar·recessed는 네 점, knob은 중심 한 점', () => {
    expect(doorPaint({ ...base, handle: 'bar' }, 0, at).handle.points).toHaveLength(4)
    expect(doorPaint({ ...base, handle: 'recessed' }, 0, at).handle.points).toHaveLength(4)
    expect(doorPaint({ ...base, handle: 'knob' }, 0, at).handle.points).toHaveLength(1)
  })

  it('손잡이 중심은 그 짝 안에 있고, 열면 짝과 같은 만큼 움직인다', () => {
    for (const template of ['triple', 'single_slide', 'swing'] as const) {
      const look = { ...base, template, handle: 'knob' as const }
      const closed = doorPaint(look, 0, at)
      const opened = doorPaint(look, 1, at)
      const c0 = centre(closed.handle.points)
      const c1 = centre(opened.handle.points)
      expect(inside(closed.leaves[closed.handle.leaf].outline, c0)).toBe(true)
      expect(inside(opened.leaves[opened.handle.leaf].outline, c1)).toBe(true)
      // 짝 안의 같은 (u, v) 자리에 붙어 있다
      const { u, v } = handleLeaf(template, at)
      const [ex, ey] = inQuad(opened.leaves[opened.handle.leaf].outline, u, v)
      expect(c1[0]).toBeCloseTo(ex, 6)
      expect(c1[1]).toBeCloseTo(ey, 6)
    }
  })

  it('bar 크기는 30×400 (문 좌표)', () => {
    const [a, b, , d] = doorPaint({ ...base, handle: 'bar' }, 0, at).handle.points
    expect(b[0] - a[0]).toBeCloseTo(30, 6)
    expect(d[1] - a[1]).toBeCloseTo(400, 6)
  })
})

describe('doorPaint 원슬라이딩', () => {
  it('닫힌 짝은 문 전체를 덮는다', () => {
    const p = doorPaint({ ...base, template: 'single_slide' }, 0, at)
    expect(p.leaves[0].outline.map((q) => q[0])).toEqual([0, 1100, 1100, 0])
  })
})
