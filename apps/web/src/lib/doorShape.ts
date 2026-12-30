// 문 모양별 짝 배치와 열림 그림. 좌표는 문 그림 자체(닫힌 상태, 왼위가 (0,0))의 픽셀 값이다.
// 손잡이 위치(handleAt)는 문 그림의 폭·높이에 대한 0~1 값이다.

import type { Template } from './doorLook'
import type { Point, Quad } from './perspective'

export const DOOR_SIZE: Record<Template, { w: number; h: number }> = {
  triple: { w: 1350, h: 2100 },
  single_slide: { w: 1100, h: 2100 },
  swing: { w: 900, h: 2100 },
}

/** 여는 쪽. 손잡이가 왼쪽 절반이면 오른쪽으로 민다(경첩도 오른쪽). */
export function openSide(handleAt: Point): 'left' | 'right' {
  return handleAt[0] < 0.5 ? 'right' : 'left'
}

// 모양별 기본 손잡이 위치: 오른쪽 가운데(문을 왼쪽으로 밀거나 경첩을 왼쪽에 둔다).
const DEFAULT_HANDLE: Record<Template, Point> = {
  triple: [0.9, 0.5],
  single_slide: [0.9, 0.5],
  swing: [0.9, 0.5],
}

export function defaultHandle(template: Template): Point {
  const [x, y] = DEFAULT_HANDLE[template]
  return [x, y]
}

function rect(x: number, w: number, h: number): Quad {
  return [
    [x, 0],
    [x + w, 0],
    [x + w, h],
    [x, h],
  ]
}

/** 여닫이 짝. 경첩은 openSide 쪽(손잡이 반대쪽), 자유 끝은 위·아래가 안으로 들어간다. */
function swingLeaf(side: 'left' | 'right', w: number, h: number, open: number): Quad {
  const th = open * 75 * (Math.PI / 180)
  const visible = w * Math.cos(th)
  const inset = 0.06 * h * Math.sin(th)
  if (side === 'right') {
    // 경첩 x = w, 자유 끝 x = w - visible
    const fx = w - visible
    return [
      [fx, inset],
      [w, 0],
      [w, h],
      [fx, h - inset],
    ]
  }
  // 경첩 x = 0, 자유 끝 x = visible
  return [
    [0, 0],
    [visible, inset],
    [visible, h - inset],
    [0, h],
  ]
}

/** 열림 0(닫힘)..1(다 열림)일 때 각 짝의 사각형(문 좌표) */
export function leafQuads(template: Template, open: number, handleAt: Point): Quad[] {
  const side = openSide(handleAt)
  const { w, h } = DOOR_SIZE[template]
  if (template === 'triple') {
    // 짝 세 개, 닫힘 x = i·w/3, 열림 목표는 한쪽 끝(오른쪽이면 2w/3, 왼쪽이면 0)
    const pw = w / 3
    const target = side === 'right' ? (2 * w) / 3 : 0
    return [0, 1, 2].map((i) => {
      const x0 = i * pw
      return rect(x0 + (target - x0) * open, pw, h)
    })
  }
  if (template === 'single_slide') {
    // 0 - x 로 쓴다: 왼쪽 방향에서 open이 0이어도 -0이 되지 않게(시험은 -0과 0을 다르게 본다)
    const dx = side === 'right' ? open * w : 0 - open * w
    return [rect(dx, w, h)]
  }
  return [swingLeaf(side, w, h, open)]
}

/** 손잡이가 놓인 짝의 index와 그 짝 안의 (u, v) 0~1 위치 */
export function handleLeaf(template: Template, handleAt: Point): { index: number; u: number; v: number } {
  const clamp = (n: number) => Math.min(1, Math.max(0, n))
  const x = clamp(handleAt[0])
  const y = clamp(handleAt[1])
  if (template === 'triple') {
    const index = Math.min(2, Math.floor(x * 3))
    return { index, u: x * 3 - index, v: y }
  }
  return { index: 0, u: x, v: y }
}

/** 사각형 안의 (u, v): 위 변과 아래 변을 u로 보간한 두 점을 v로 잇는다 */
export function inQuad(q: Quad, u: number, v: number): Point {
  const top: Point = [q[0][0] + (q[1][0] - q[0][0]) * u, q[0][1] + (q[1][1] - q[0][1]) * u]
  const bottom: Point = [q[3][0] + (q[2][0] - q[3][0]) * u, q[3][1] + (q[2][1] - q[3][1]) * u]
  return [top[0] + (bottom[0] - top[0]) * v, top[1] + (bottom[1] - top[1]) * v]
}
