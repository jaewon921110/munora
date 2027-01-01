// 견적서에 넣는 문 그림 두 장(3D, 도면)을 만든다. 서버는 그리지 못하므로 서명 화면에서 만들어 서명과 함께 보낸다.

import { DOC_IMAGES_MAX_CHARS, type DocImages, type QuoteInput } from '@munora/pricing'
import { drives, leaves, slides, stageSize, type Side } from './door3d'
import { facing, glassOutline, type Design } from './doorDesign'
import { lookOf, type DoorCatalog, type Look } from './doorLook'

interface Item { look: Look; side: Side; auto: boolean; widthMm: number; heightMm: number }

// 두 그림의 캔버스 비율(5:6)
const W = 400
const H = 480
const INK = '#3b2b21'

function sheet(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const g = canvas.getContext('2d')
  if (!g) throw new Error('canvas 2d unavailable')
  return [canvas, g]
}

// 3D 그림. WebGL을 쓸 수 없으면 도면만 넣는다
async function shoot(items: (Item | null)[]): Promise<(HTMLCanvasElement | null)[]> {
  const canvas = document.createElement('canvas')
  canvas.style.cssText = `position:fixed;left:-10000px;top:0;width:${W}px;height:${H}px`
  document.body.append(canvas)
  let scene: { dispose: () => void } | null = null
  try {
    const { createScene } = await import('./doorScene')
    const s = createScene(canvas)
    scene = s
    return items.map((item) => {
      if (!item) return null
      const size = stageSize(item.look.template, item.widthMm, item.heightMm)
      s.show({ look: item.look, side: item.side, open: false, small: false, hall: false, smallHall: false, auto: item.auto, w: size.w, h: size.h, yaw: -18 }, false)
      // 그린 직후에 옮겨야 WebGL 버퍼가 남아 있다
      const [copy, g] = sheet(W, H)
      g.drawImage(canvas, 0, 0, W, H)
      return copy
    })
  } catch {
    return items.map(() => null)
  } finally {
    scene?.dispose()
    canvas.remove()
  }
}

// 치수선이 있는 정면 도면
function draw(item: Item): HTMLCanvasElement {
  const [canvas, g] = sheet(W, H)
  g.fillStyle = '#ffffff'
  g.fillRect(0, 0, W, H)
  const ratio = Math.min(1.3, Math.max(0.3, item.widthMm / item.heightMm || 0.5))
  const h = Math.min(360, 300 / ratio)
  const w = h * ratio
  const left = (W - 60 - w) / 2
  const top = 48 + (360 - h) / 2
  const design = facing(item.look, item.side)
  const frame = 6

  g.strokeStyle = INK
  g.lineWidth = 2.5
  g.strokeRect(left - frame, top - frame, w + 2 * frame, h + frame)
  leaves(item.look.template, item.side, false, w).forEach((leaf, i) => {
    drawLeaf(g, design, i, { x: left + leaf.x, y: top, w: leaf.width, h }, w)
    if (leaf.hinge) {
      g.fillStyle = INK
      const x = left + leaf.x + (leaf.hinge === 'left' ? -4 : leaf.width - 3)
      for (const y of [0.12, 0.5, 0.88]) g.fillRect(x, top + h * y - 8, 7, 16)
    }
    if (leaf.handle) {
      g.fillStyle = INK
      g.fillRect(left + leaf.x + (leaf.handle === 'left' ? 8 : leaf.width - 13), top + h * 0.46, 5, h * 0.12)
    }
  })

  // 상부: 자동문은 구동부 상자와 센서, 미닫이는 레일. 하부: 미닫이만 레일. 원슬라이딩은 둘 다 밀려갈 자리까지
  const over = item.look.template === 'single_slide' ? w : 0
  const from = Math.max(4, left - frame - (item.side === 'left' ? over : 0))
  const to = Math.min(W - 4, left + w + frame + (item.side === 'right' ? over : 0))
  if (item.auto) {
    g.fillStyle = '#d9d4cc'
    g.fillRect(from, top - frame - 18, to - from, 18)
    g.lineWidth = 1.5
    g.strokeRect(from, top - frame - 18, to - from, 18)
    g.fillStyle = INK
    g.fillRect(left + w / 2 - 24, top - frame - 8, 48, 10)
  } else if (over) {
    g.fillStyle = '#ead9c0'
    g.fillRect(from, top - frame - 12, to - from, 12)
    g.lineWidth = 1.5
    g.strokeRect(from, top - frame - 12, to - from, 12)
  } else if (slides(item.look.template)) {
    g.fillStyle = INK
    g.fillRect(from, top - frame - 8, to - from, 5)
  }
  if (slides(item.look.template)) {
    g.fillStyle = INK
    g.fillRect(from, top + h + 1, to - from, 4)
  }

  // 치수선: 아래는 폭, 오른쪽은 높이
  g.strokeStyle = '#74604f'
  g.fillStyle = INK
  g.lineWidth = 1
  g.font = '600 18px sans-serif'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  const y = top + h + 18
  const x = left + w + 22
  g.beginPath()
  for (const [x1, y1, x2, y2] of [
    [left, y, left + w, y], [left, y - 6, left, y + 6], [left + w, y - 6, left + w, y + 6],
    [x, top, x, top + h], [x - 6, top, x + 6, top], [x - 6, top + h, x + 6, top + h],
  ]) {
    g.moveTo(x1, y1)
    g.lineTo(x2, y2)
  }
  g.stroke()
  g.fillText(`${item.widthMm.toLocaleString('ko-KR')} mm`, left + w / 2, y + 18)
  g.save()
  g.translate(x + 16, top + h / 2)
  g.rotate(-Math.PI / 2)
  g.fillText(`${item.heightMm.toLocaleString('ko-KR')} mm`, 0, 0)
  g.restore()
  if (item.look.design) g.fillText(item.look.design, left + w / 2, 11)
  return canvas
}

function drawLeaf(g: CanvasRenderingContext2D, design: Design, i: number, box: { x: number; y: number; w: number; h: number }, total: number): void {
  const part = design.leaves[i]
  const stile = 6
  const inner = box.w - 2 * stile
  const tall = box.h - 2 * stile
  const gx = (f: number) => box.x + stile + f * inner
  const gy = (f: number) => box.y + stile + f * tall
  const from = design.widths.slice(0, i).reduce((a, b) => a + b, 0) * total
  const path = (d: Design) => {
    g.beginPath()
    glassOutline(d, i, total, box.h).forEach(([px, py]) => g.lineTo(gx((px - from) / (d.widths[i] * total)), gy(py / box.h)))
    g.closePath()
  }
  const line = (x1: number, y1: number, x2: number, y2: number) => {
    g.beginPath()
    g.moveTo(x1, y1)
    g.lineTo(x2, y2)
    g.stroke()
  }

  g.strokeStyle = INK
  g.lineWidth = 1.5
  g.strokeRect(box.x, box.y, box.w, box.h)
  path(design)
  g.fillStyle = '#e7eff2'
  g.fill()
  g.stroke()
  // 살·간살은 유리 안에만 보인다(아치 바깥은 잘린다)
  g.save()
  path(design)
  g.clip()
  const floor = 1 - (part.panel ?? 0)
  g.lineWidth = 2
  for (const v of part.h ?? []) line(gx(0), gy(v), gx(1), gy(v))
  for (const v of part.v ?? []) line(gx(v), gy(0), gx(v), gy(floor))
  for (const [x1, y1, x2, y2] of part.s ?? []) line(gx(x1), gy(y1), gx(x2), gy(y2))
  if (part.slats) {
    const [a, b] = part.slats
    const n = Math.max(2, Math.round(((b - a) * inner) / 9))
    g.lineWidth = 1
    for (let k = 0; k < n; k++) {
      const x = gx(a + ((b - a) * (k + 0.5)) / n)
      line(x, gy(0), x, gy(floor))
    }
  }
  g.restore()
  if (part.panel) {
    const y = gy(floor) + 5
    g.lineWidth = 1.5
    g.strokeRect(gx(0) + 4, y, inner - 8, box.y + box.h - stile - y - 4)
  }
  if (design.curve) {
    path({ ...design, span: undefined, leaves: design.leaves.map(() => ({ corners: design.curve })) })
    g.lineWidth = 1.5
    g.stroke()
  }
}

function encode(canvas: HTMLCanvasElement, width: number, type: 'image/jpeg' | 'image/png'): string {
  const [small, g] = sheet(width, Math.round((width * H) / W))
  g.drawImage(canvas, 0, 0, small.width, small.height)
  return small.toDataURL(type, 0.8)
}

/** 문 순서대로의 그림. 문 모양이 없는 상품은 null. autos는 자동문 상품 id */
export async function doorImages(doors: QuoteInput['doors'], catalog: DoorCatalog, autos: string[]): Promise<(DocImages | null)[]> {
  const items = doors.map((d): Item | null => {
    const look = lookOf(catalog, d, null)
    return look && { look, side: d.openSide ?? 'left', auto: drives(look.template, autos.includes(d.productId)), widthMm: d.context.widthMm, heightMm: d.context.heightMm }
  })
  if (!items.some(Boolean)) return items.map(() => null)
  const shots = await shoot(items)
  const sheets = items.map((item) => item && draw(item))
  // 문이 많으면 문서 상한에 들어갈 때까지 그림을 줄인다
  let out: (DocImages | null)[] = []
  for (const width of [W, 300, 220, 160]) {
    out = []
    let chars = 0
    for (const [i, drawing] of sheets.entries()) {
      const shot = shots[i]
      const made: DocImages | null = drawing && { ...(shot ? { view3d: encode(shot, width, 'image/jpeg') } : {}), drawing: encode(drawing, width, 'image/png') }
      out.push(made)
      chars += (made?.view3d?.length ?? 0) + (made?.drawing?.length ?? 0)
      // 이미 넘쳤으면 나머지를 이 크기로 만들지 않는다. 가장 작은 크기는 끝까지 만든다
      if (chars > DOC_IMAGES_MAX_CHARS && width !== 160) break
    }
    if (chars <= DOC_IMAGES_MAX_CHARS) break
  }
  return out
}
