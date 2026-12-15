// 문 그림이 그릴 것을 값으로 만든다(문 좌표, 닫힌 상태가 왼위 (0,0)). 그리기는 DoorDrawing.vue가 한다.

import type { Bars, Glass, Handle, Look } from './doorLook'
import { DOOR_SIZE, handleLeaf, inQuad, leafQuads } from './doorShape'
import type { Point, Quad } from './perspective'

/** 짝 테두리 굵기(문 폭 대비) */
export const FRAME_RATIO = 0.025
/** 간살 굵기(문 폭 대비) */
export const BAR_RATIO = 0.015

export interface DoorPaint {
  w: number
  h: number
  leaves: { outline: Quad; bars: [Point, Point][]; frame: string; glass: string; glassOpacity: number }[]
  handle: { kind: Handle; leaf: number; points: Point[] } // bar·recessed는 네 점, knob은 중심 한 점
  dark: boolean // open > 0
}

const GLASS: Record<Glass, { color: string; opacity: number }> = {
  clear: { color: '#ffffff', opacity: 0.18 },
  frosted: { color: '#eef2f5', opacity: 0.72 },
  bronze: { color: '#8a6a3f', opacity: 0.45 },
  gray: { color: '#5b6168', opacity: 0.45 },
}

const HANDLE_SIZE = { bar: { w: 30, h: 400 }, recessed: { w: 60, h: 220 } }
/** 손잡이 knob 반지름(문 좌표) */
export const KNOB_RADIUS = 35

function barsOf(q: Quad, bars: Bars): [Point, Point][] {
  const vertical = (u: number): [Point, Point] => [inQuad(q, u, 0), inQuad(q, u, 1)]
  const horizontal = (v: number): [Point, Point] => [inQuad(q, 0, v), inQuad(q, 1, v)]
  if (bars === 'vertical') return [vertical(1 / 3), vertical(2 / 3)]
  if (bars === 'grid') return [vertical(1 / 3), vertical(2 / 3), horizontal(0.2), horizontal(0.4), horizontal(0.6), horizontal(0.8)]
  return []
}

function handlePoints(kind: Handle, [cx, cy]: Point): Point[] {
  if (kind === 'knob') return [[cx, cy]]
  const { w, h } = HANDLE_SIZE[kind]
  return [
    [cx - w / 2, cy - h / 2],
    [cx + w / 2, cy - h / 2],
    [cx + w / 2, cy + h / 2],
    [cx - w / 2, cy + h / 2],
  ]
}

export function doorPaint(look: Look, open: number, handleAt: Point): DoorPaint {
  const { w, h } = DOOR_SIZE[look.template]
  const quads = leafQuads(look.template, open, handleAt)
  const glass = GLASS[look.glass]
  const leaves = quads.map((outline) => ({
    outline,
    bars: barsOf(outline, look.bars),
    frame: look.frame,
    glass: glass.color,
    glassOpacity: glass.opacity,
  }))
  const at = handleLeaf(look.template, handleAt)
  const c = inQuad(quads[at.index], at.u, at.v)
  return {
    w,
    h,
    leaves,
    handle: { kind: look.handle, leaf: at.index, points: handlePoints(look.handle, c) },
    dark: open > 0,
  }
}
