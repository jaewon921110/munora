// 3D 문 그림의 짝 배치. 값은 문틀 안쪽 왼위가 (0,0)인 화면 px이고, 그리기는 doorScene.ts가 한다.

import type { Template } from './doorLook'

export type Side = 'left' | 'right'

export interface Leaf {
  x: number
  // 앞뒤 위치(px). 레일이 다른 짝은 겹쳐 지나간다
  z: number
  width: number
  // 여닫이가 열린 각도(도)
  rotate: number
  // 경첩 쪽. 미닫이는 null
  hinge: Side | null
  // 손잡이가 붙는 가장자리. 손잡이가 없는 짝은 null
  handle: Side | null
}

const TRACK = 7
// 문짝이 움직이는 시간(doorScene). 손으로 미는 문은 1.2초, 자동문은 2초에 열고 2.5초에 닫는다
export const moveMs = (open: boolean, auto: boolean): number => (auto ? (open ? 2000 : 2500) : 1200)
export const AUTO_HOLD_MS = 3000

/** 문 열기 단추를 눌렀을 때. 일반 문은 열고 닫기를 번갈아 하고, 자동문은 열었다가 closeAfter(ms) 뒤에 스스로 닫는다 */
export function press(open: boolean, auto: boolean): { open: boolean; closeAfter: number | null } {
  return auto ? { open: true, closeAfter: moveMs(true, true) + AUTO_HOLD_MS } : { open: !open, closeAfter: null }
}

/** 옆으로 미는 문(상부·하부 레일이 있다). 나머지는 여닫이(경첩) */
export const slides = (template: Template): boolean => template === 'triple' || template === 'single_slide'

// 자동 구동부와 센서는 미는 문에만 단다. 상품이 자동문이어도 여닫이에는 없다
export const drives = (template: Template, auto: boolean): boolean => auto && slides(template)
// 비대칭 양개의 좁은 짝이 차지하는 폭 비율
export const NARROW = 0.28
const SWING_DEG = 90
export const STAGE_HEIGHT = 190
const DEFAULT_RATIO: Record<Template, number> = {
  triple: 1350 / 2100,
  single_slide: 1100 / 2100,
  swing: 900 / 2100,
  swing_pair: 1400 / 2100,
  swing_unequal: 1250 / 2100,
}

/**
 * side는 문이 모이는(미닫이) 또는 경첩이 있는(여닫이) 쪽.
 * small은 비대칭 양개의 작은문을 열지, hall은 여닫이를 현관쪽(보는 쪽의 반대)으로 열지다.
 * 작은문의 방향(smallHall)은 따로 줄 수 있다.
 */
export function leaves(template: Template, side: Side, open: boolean, width: number, small = false, hall = false, smallHall = hall): Leaf[] {
  const other: Side = side === 'left' ? 'right' : 'left'
  // 여닫이 짝. 각도가 음수인 왼쪽 경첩은 보는 쪽(집안)으로 열린다
  const swing = (x: number, w: number, hinge: Side, handle: Side | null, moves: boolean, away = hall): Leaf => {
    const turn = away ? -SWING_DEG : SWING_DEG
    return {
      x,
      z: 0,
      width: w,
      rotate: moves ? (hinge === 'left' ? -turn : turn) : 0,
      hinge,
      handle,
    }
  }
  if (template === 'swing') return [swing(0, width, side, other, open)]
  if (template === 'swing_pair') {
    return [swing(0, width / 2, 'left', 'right', open), swing(width / 2, width / 2, 'right', 'left', open)]
  }
  if (template === 'swing_unequal') {
    // 넓은 짝이 열림 방향 쪽에 온다. 좁은 짝(작은문)은 따로 연다
    const narrow = width * NARROW
    const wide = width - narrow
    return side === 'left'
      ? [swing(0, wide, 'left', 'right', open), swing(wide, narrow, 'right', null, small, smallHall)]
      : [swing(0, narrow, 'left', null, small, smallHall), swing(narrow, wide, 'right', 'left', open)]
  }
  if (template === 'single_slide') {
    const x = open ? (side === 'left' ? -width : width) : 0
    return [{ x, z: TRACK, width, rotate: 0, hinge: null, handle: other }]
  }
  const w = width / 3
  // 끌고 가는 짝: 모이는 쪽에서 가장 먼 짝이고 맨 앞 레일이다
  const lead = side === 'left' ? 2 : 0
  return [0, 1, 2].map((i) => ({
    x: open ? (side === 'left' ? 0 : 2 * w) : i * w,
    z: ((side === 'left' ? i : 2 - i) - 1) * TRACK,
    width: w,
    rotate: 0,
    hinge: null,
    handle: i === lead ? other : null,
  }))
}

/** 화면에 그릴 문 크기: 입력한 폭·높이의 비율을 따르되 화면에 들어가게 자른다 */
export function stageSize(template: Template, widthMm: number, heightMm: number): { w: number; h: number } {
  const ratio = widthMm > 0 && heightMm > 0 ? widthMm / heightMm : DEFAULT_RATIO[template]
  return { w: Math.round(STAGE_HEIGHT * Math.min(0.8, Math.max(0.3, ratio))), h: STAGE_HEIGHT }
}

/** 미리보기에서 고를 수 있는 문과 지금 보일 문. 고객에게는 그릴 수 있는 문만 보인다 */
export function choose(drawable: boolean[], at: number, customer: boolean): { list: number[]; at: number } {
  const list = drawable.map((_, i) => i).filter((i) => !customer || drawable[i])
  return { list, at: list.includes(at) ? at : (list[0] ?? -1) }
}
