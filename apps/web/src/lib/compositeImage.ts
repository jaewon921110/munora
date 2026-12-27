// 합성 화면에 보이는 그대로를 그림 파일 하나로 만든다(고객에게 보내기용).
// canvas 2D에는 원근 변환이 없지만, 원근 변환은 직선을 직선으로 옮기므로 꼭짓점을 옮겨 그리면 같다.
import { BAR_RATIO, FRAME_RATIO, KNOB_RADIUS, doorPaint } from './doorPaint'
import type { Look } from './doorLook'
import { DOOR_SIZE } from './doorShape'
import { applyH, homography, type Point, type Quad } from './perspective'

export interface ImageDoor {
  /** 사진 기준 0~1 */
  corners: Quad
  look: Look
  open: number
  handleAt: Point
}

export function drawDoor(ctx: CanvasRenderingContext2D, door: ImageDoor, width: number, height: number): void {
  const paint = doorPaint(door.look, door.open, door.handleAt)
  const { w, h } = DOOR_SIZE[door.look.template]
  const m = homography(w, h, door.corners.map(([x, y]) => [x * width, y * height]) as Quad)
  // 선 굵기는 옮긴 문의 윗변·아랫변 평균 길이에 맞춘다
  const [tl, tr, br, bl] = ([[0, 0], [w, 0], [w, h], [0, h]] as Point[]).map((p) => applyH(m, p))
  const scale = (Math.hypot(tr[0] - tl[0], tr[1] - tl[1]) + Math.hypot(br[0] - bl[0], br[1] - bl[1])) / (2 * w)

  const path = (points: Point[]) => {
    points.forEach((p, i) => {
      const [x, y] = applyH(m, p)
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.closePath()
  }
  const stroke = (color: string, lineWidth: number) => {
    ctx.strokeStyle = color
    ctx.lineWidth = lineWidth * scale
    ctx.stroke()
  }

  if (paint.dark) {
    // 열린 문틈: 문틀 안에서 짝이 덮지 않는 곳을 어둡게
    ctx.beginPath()
    path([[0, 0], [w, 0], [w, h], [0, h]])
    for (const leaf of paint.leaves) path(leaf.outline)
    ctx.globalAlpha = 0.78
    ctx.fillStyle = '#000'
    ctx.fill('evenodd')
    ctx.globalAlpha = 1
  }

  for (const leaf of paint.leaves) {
    ctx.beginPath()
    path(leaf.outline)
    ctx.globalAlpha = leaf.glassOpacity
    ctx.fillStyle = leaf.glass
    ctx.fill()
    ctx.globalAlpha = 1
    for (const [a, b] of leaf.bars) {
      ctx.beginPath()
      ctx.moveTo(...applyH(m, a))
      ctx.lineTo(...applyH(m, b))
      stroke(leaf.frame, w * BAR_RATIO)
    }
    ctx.beginPath()
    path(leaf.outline)
    stroke(leaf.frame, w * FRAME_RATIO)
  }

  const { kind, points } = paint.handle
  ctx.beginPath()
  if (kind === 'knob') {
    const [[cx, cy]] = points
    path(Array.from({ length: 24 }, (_, i): Point => [cx + KNOB_RADIUS * Math.cos((i * Math.PI) / 12), cy + KNOB_RADIUS * Math.sin((i * Math.PI) / 12)]))
  } else {
    path(points)
  }
  ctx.fillStyle = '#d9dde3'
  ctx.fill()
  stroke('#2b2f36', w * 0.006)
}

/** 사진 위에 문을 그리고 아래에 안내 줄을 붙인 JPEG. 가격은 넣지 않는다. */
export async function renderComposite(src: string, doors: ImageDoor[], caption: string): Promise<Blob> {
  const response = await fetch(src)
  if (!response.ok) throw new Error('photo fetch failed')
  // 주소의 그림을 바로 그리면 canvas가 막히므로 내려받은 조각으로 그린다
  const photo = await createImageBitmap(await response.blob())
  const { width, height } = photo
  const band = Math.round(Math.max(width, height) * 0.045)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height + band
  const ctx = canvas.getContext('2d')
  if (ctx === null) throw new Error('canvas unavailable')
  ctx.drawImage(photo, 0, 0)
  photo.close()
  for (const door of doors) drawDoor(ctx, door, width, height)
  ctx.fillStyle = '#3b2b21'
  ctx.fillRect(0, height, width, band)
  ctx.fillStyle = '#fff'
  ctx.font = `${Math.round(band * 0.45)}px sans-serif`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(caption, width / 2, height + band / 2, width * 0.95)
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob === null ? reject(new Error('canvas export failed')) : resolve(blob)), 'image/jpeg', 0.9)
  })
}
