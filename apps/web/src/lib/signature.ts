// 서명 패드의 좌표와 획 판정. 좌표는 패드 크기에 대한 0~1 값이므로 같은 획은 크기가 바뀌어도 같은 모양이다.
export interface Point { x: number; y: number }
export type Stroke = Point[]

// 획 길이 합이 이 값(px) 이상이어야 서명으로 본다. 점 하나나 실수로 찍은 선을 거른다.
export const MIN_STROKE_PX = 80

export function toPoint(clientX: number, clientY: number, box: { left: number; top: number; width: number; height: number }): Point {
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  return { x: clamp((clientX - box.left) / box.width), y: clamp((clientY - box.top) / box.height) }
}

// 모든 획의 인접 점 사이 거리 합(px). 획과 획 사이는 잇지 않는다.
export function strokeLength(strokes: Stroke[], width: number, height: number): number {
  let sum = 0
  for (const stroke of strokes) {
    for (let i = 1; i < stroke.length; i++) {
      sum += Math.hypot((stroke[i].x - stroke[i - 1].x) * width, (stroke[i].y - stroke[i - 1].y) * height)
    }
  }
  return sum
}

export function isSigned(strokes: Stroke[], width: number, height: number): boolean {
  return strokeLength(strokes, width, height) >= MIN_STROKE_PX
}

// 내보내기 PNG 크기. 가로는 600, 높이는 패드 비율을 따른다(서버는 1200×600 이하만 받는다). 크기를 모르면 600×300.
export function exportSize(cssW: number, cssH: number): { w: number; h: number } {
  const w = 600
  if (!(cssW > 0) || !(cssH > 0)) return { w, h: 300 }
  const h = Math.min(600, Math.max(1, Math.round((w * cssH) / cssW)))
  return { w, h }
}
