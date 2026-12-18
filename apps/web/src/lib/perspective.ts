// 네 점 원근 변환. 문 그림(사각형)을 사진 위의 네 점에 맞춘다.
// 좌표는 사진 기준 0~1 값 또는 문 그림의 픽셀 값을 그대로 쓴다.

export type Point = [number, number]
/** 왼위, 오른위, 오른아래, 왼아래 (화면 좌표, y가 아래) */
export type Quad = [Point, Point, Point, Point]
/** [h11, h12, h13, h21, h22, h23, h31, h32], h33 = 1 */
export type Homography = [number, number, number, number, number, number, number, number]

/** (0,0),(w,0),(w,h),(0,h) → to 로 가는 원근 변환 */
export function homography(w: number, h: number, to: Quad): Homography {
  const src: Point[] = [
    [0, 0],
    [w, 0],
    [w, h],
    [0, h],
  ]
  // X = (a x + b y + c) / (g x + k y + 1), Y = (d x + e y + f) / (g x + k y + 1)
  const rows: number[][] = []
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i]
    const [X, Y] = to[i]
    rows.push([x, y, 1, 0, 0, 0, -X * x, -X * y, X])
    rows.push([0, 0, 0, x, y, 1, -Y * x, -Y * y, Y])
  }
  const s = solve8(rows)
  return [s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]
}

/** 8x8 가우스 소거(부분 선택). rows는 [계수 8개 | 상수]. */
function solve8(rows: number[][]): number[] {
  const n = 8
  const a = rows.map((r) => r.slice())
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(a[r][c]) > Math.abs(a[p][c])) p = r
    ;[a[c], a[p]] = [a[p], a[c]]
    for (let r = 0; r < n; r++) {
      if (r === c) continue
      const f = a[r][c] / a[c][c]
      if (f === 0) continue
      for (let k = c; k <= n; k++) a[r][k] -= f * a[c][k]
    }
  }
  return Array.from({ length: n }, (_, i) => a[i][n] / a[i][i])
}

export function applyH(m: Homography, p: Point): Point {
  const [a, b, c, d, e, f, g, h] = m
  const [x, y] = p
  const k = g * x + h * y + 1
  return [(a * x + b * y + c) / k, (d * x + e * y + f) / k]
}

export function invertH(m: Homography): Homography {
  const [a, b, c, d, e, f, g, h] = m
  // 3x3 행렬 [[a b c] [d e f] [g h 1]]의 여인수
  const c11 = e * 1 - f * h
  const c12 = -(d * 1 - f * g)
  const c13 = d * h - e * g
  const c21 = -(b * 1 - c * h)
  const c22 = a * 1 - c * g
  const c23 = -(a * h - b * g)
  const c31 = b * f - c * e
  const c32 = -(a * f - c * d)
  const c33 = a * e - b * d
  // 역행렬 = 여인수의 전치 / det, 그리고 33 성분이 1이 되도록 c33으로 나눈다.
  // 전치 행렬의 33 성분은 c33이므로 나누면 된다. (det는 상쇄된다)
  return [c11 / c33, c21 / c33, c31 / c33, c12 / c33, c22 / c33, c32 / c33, c13 / c33, c23 / c33]
}

/** CSS matrix3d 문자열. transform-origin을 0 0으로 둔 좌표계에서 쓴다. 열 우선. */
export function toMatrix3d(m: Homography): string {
  const [a, b, c, d, e, f, g, h] = m
  return `matrix3d(${[a, d, 0, g, b, e, 0, h, 0, 0, 1, 0, c, f, 0, 1].join(', ')})`
}

/** 볼록하고 시계 방향(화면 좌표)이며, 이웃한 세 점이 일직선이 아닌 사각형 */
export function isValidQuad(q: Quad): boolean {
  for (let i = 0; i < 4; i++) {
    const p0 = q[i]
    const p1 = q[(i + 1) % 4]
    const p2 = q[(i + 2) % 4]
    const cross = (p1[0] - p0[0]) * (p2[1] - p1[1]) - (p1[1] - p0[1]) * (p2[0] - p1[0])
    if (!(cross > 1e-12)) return false
  }
  return true
}

/** 가운데에 사진 높이의 70%, 문 비율을 지킨 사각형(0~1 값). 폭이 사진의 90%를 넘으면 폭을 90%로 두고 높이를 줄인다(세로로 긴 사진). */
export function defaultQuad(photoW: number, photoH: number, doorW: number, doorH: number): Quad {
  let hN = 0.7
  let wN = ((hN * photoH * doorW) / doorH) / photoW
  if (wN > 0.9) {
    wN = 0.9
    hN = ((wN * photoW * doorH) / doorW) / photoH
  }
  const left = (1 - wN) / 2
  const right = left + wN
  const top = (1 - hN) / 2
  const bottom = top + hN
  return [
    [left, top],
    [right, top],
    [right, bottom],
    [left, bottom],
  ]
}
