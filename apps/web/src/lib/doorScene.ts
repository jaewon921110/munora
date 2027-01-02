// three.js로 3D 문을 그린다. 단위는 화면 px(door3d의 stageSize)이고 바닥이 y=0, 문틀 가운데가 x=0이다.
// 무늬(나뭇결·유리)는 그림 파일 없이 canvas로 만든다. 값이 바뀔 때만 다시 그린다.

import * as THREE from 'three'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { leaves, moveMs, slides, type Leaf, type Side } from './door3d'
import { facing, glassOutline, type Design } from './doorDesign'
import type { Glass, Look, Rail, Switch } from './doorLook'

export interface DoorView {
  look: Look
  side: Side
  open: boolean
  // 비대칭 양개의 작은문
  small: boolean
  // 여닫이를 현관쪽으로 연다
  hall: boolean
  smallHall: boolean
  // 자동문 상품: 상부 구동부와 센서를 함께 그린다
  auto: boolean
  w: number
  h: number
  // 보는 각도(도)
  yaw: number
}

export interface DoorScene {
  show: (view: DoorView, animate: boolean) => void
  dispose: () => void
}

// 견본의 가는 알루미늄 프레임. 문틀(옆 JAMB, 위 HEAD)과 문짝(세로 STILE, 가로 RAIL_H)이 겹쳐 보인다
const JAMB = 3
// 문 옆 벽의 스위치가 문 끝에서 나가는 거리(가운데 20 + 판)
const SWITCH_REACH = 28
const HEAD = 5
const STILE = 3
const RAIL_H = 5
const DEPTH = 6
const rad = (deg: number) => (deg * Math.PI) / 180

interface GlassSpec {
  color: string
  opacity: number
  rough: number
  tex?: 'reed' | 'wire' | 'weave' | 'ripple'
  line?: string
  size?: number
}
// 업체 견본 사진을 보고 흉내 낸 값이다
const GLASS: Record<Glass, GlassSpec> = {
  clear: { color: '#dfeaf0', opacity: 0.16, rough: 0.05 },
  frosted: { color: '#eef2f5', opacity: 0.8, rough: 0.9 },
  bronze: { color: '#8a6a3f', opacity: 0.5, rough: 0.05 },
  gray: { color: '#5b6168', opacity: 0.55, rough: 0.05 },
  aqua: { color: '#60bebe', opacity: 0.42, rough: 0.05 },
  reeded: { color: '#b4c6d0', opacity: 0.45, rough: 0.2, tex: 'reed', size: 4 },
  fluted: { color: '#c3d0da', opacity: 0.5, rough: 0.2, tex: 'reed', size: 2.5 },
  bronze_wire: { color: '#a8906a', opacity: 0.35, rough: 0.1, tex: 'wire', line: '#4a3720', size: 14 },
  titanium_wire: { color: '#e6e9ed', opacity: 0.28, rough: 0.1, tex: 'wire', line: '#737981', size: 14 },
  satin: { color: '#ccd1d4', opacity: 0.72, rough: 0.7 },
  bronze_satin: { color: '#a98a64', opacity: 0.85, rough: 0.7 },
  gray_satin: { color: '#767c83', opacity: 0.85, rough: 0.7 },
  white: { color: '#f8f8f5', opacity: 0.97, rough: 0.35 },
  bp: { color: '#eef0f0', opacity: 0.72, rough: 0.4, tex: 'ripple', size: 24 },
  bp_beige: { color: '#d8cdb4', opacity: 0.72, rough: 0.4, tex: 'ripple', size: 24 },
  reeded_gray: { color: '#666c73', opacity: 0.68, rough: 0.2, tex: 'reed', size: 5 },
  reeded_bronze: { color: '#8d7352', opacity: 0.66, rough: 0.2, tex: 'reed', size: 3 },
  fabric: { color: '#e4ded2', opacity: 0.8, rough: 0.8, tex: 'weave', size: 32 },
  fabric_brown: { color: '#8f7a66', opacity: 0.82, rough: 0.8, tex: 'weave', size: 32 },
}

const RAIL: Record<Rail, string> = { nickel: '#c3c6c9', black: '#222326', white: '#f1f2f2', gold: '#c8ad74', gray: '#63666a' }
const HANDLE_COLOR: Record<string, string> = { black: '#1c1d1f', white: '#f4f4f2', gold: '#d6ae52' }
const SWITCH: Record<Switch, { oval: boolean; color: string }> = {
  oval_black: { oval: true, color: '#1a1c1f' },
  oval_white: { oval: true, color: '#e9ebee' },
  round_white: { oval: false, color: '#f4f5f6' },
  round_gray: { oval: false, color: '#9aa3ad' },
  round_black: { oval: false, color: '#1a1c1f' },
}

// 같은 값이 늘 같은 무늬가 되는 난수
function rng(seed: number): () => number {
  let a = seed
  return () => {
    a = (a * 48271) % 2147483647
    return a / 2147483647
  }
}

function canvasTexture(w: number, h: number, draw: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  const g = c.getContext('2d')
  if (g) draw(g)
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  return t
}

function woodTexture(color: string): THREE.CanvasTexture {
  const t = canvasTexture(256, 512, (g) => {
    const rand = rng(7)
    g.fillStyle = color
    g.fillRect(0, 0, 256, 512)
    for (let i = 0; i < 170; i++) {
      const x = rand() * 256
      const bend = (rand() - 0.5) * 14
      g.strokeStyle = rand() < 0.6 ? `rgba(40, 22, 8, ${0.05 + rand() * 0.2})` : `rgba(255, 240, 215, ${0.05 + rand() * 0.14})`
      g.lineWidth = 0.6 + rand() * 2.6
      g.beginPath()
      g.moveTo(x, 0)
      g.bezierCurveTo(x + bend, 170, x - bend, 340, x + bend * 0.3, 512)
      g.stroke()
    }
  })
  // ExtrudeGeometry의 UV는 px 좌표 그대로다
  t.repeat.set(1 / 48, 1 / 190)
  return t
}

function glassTexture(spec: GlassSpec): THREE.CanvasTexture {
  const size = spec.size ?? 16
  const scale = 8
  const px = size * scale
  const rgba = (hex: string, a: number) => {
    const n = parseInt(hex.slice(1), 16)
    return `rgba(${n >> 16}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
  }
  const t = canvasTexture(px, px, (g) => {
    g.fillStyle = rgba(spec.color, spec.opacity)
    g.fillRect(0, 0, px, px)
    const rand = rng(11)
    if (spec.tex === 'reed') {
      const grad = g.createLinearGradient(0, 0, px, 0)
      grad.addColorStop(0, 'rgba(255, 255, 255, 0.05)')
      grad.addColorStop(0.45, 'rgba(255, 255, 255, 0.75)')
      grad.addColorStop(0.55, 'rgba(255, 255, 255, 0.1)')
      grad.addColorStop(1, 'rgba(20, 30, 40, 0.3)')
      g.fillStyle = grad
      g.fillRect(0, 0, px, px)
    } else if (spec.tex === 'wire') {
      g.strokeStyle = spec.line ?? '#555555'
      g.lineWidth = scale * 0.55
      g.beginPath()
      g.moveTo(0, 0)
      g.lineTo(px, px)
      g.moveTo(px, 0)
      g.lineTo(0, px)
      g.stroke()
    } else {
      // 직물 결. ripple(BP)은 그 위에 세로 물결을 겹친다
      for (let i = 0; i < 260; i++) {
        g.fillStyle = rand() < 0.5 ? 'rgba(255, 255, 255, 0.35)' : 'rgba(90, 72, 52, 0.22)'
        if (i % 2 === 0) g.fillRect(rand() * px, rand() * px, 1 + rand() * px * 0.3, 2)
        else g.fillRect(rand() * px, rand() * px, 2, 1 + rand() * px * 0.3)
      }
      if (spec.tex === 'ripple') {
        for (let i = 0; i < 46; i++) {
          g.fillStyle = `rgba(255, 255, 255, ${0.2 + rand() * 0.45})`
          g.fillRect(rand() * px, rand() * px, scale * (0.5 + rand()), scale * (3 + rand() * 9))
        }
      }
    }
  })
  t.repeat.set(1 / size, 1 / size)
  return t
}

interface Kit {
  frame: THREE.MeshStandardMaterial
  dark: THREE.MeshStandardMaterial
  glass: THREE.MeshStandardMaterial
  mat: (color: string, metal?: number, rough?: number) => THREE.MeshStandardMaterial
}

function mesh(geometry: THREE.BufferGeometry, material: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
  const m = new THREE.Mesh(geometry, material)
  m.position.set(x, y, z)
  m.castShadow = true
  m.receiveShadow = true
  return m
}
const box = (w: number, h: number, d: number, material: THREE.Material, x: number, y: number, z: number) =>
  mesh(new THREE.BoxGeometry(w, h, d), material, x, y, z)
// 앞을 보는 원판·원기둥
function disc(r: number, d: number, material: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
  const m = mesh(new THREE.CylinderGeometry(r, r, d, 32), material, x, y, z)
  m.rotation.x = Math.PI / 2
  return m
}
// 무광 도색. 반사를 줄이지 않으면 검정이 회색으로 뜬다
const paint = (color: THREE.ColorRepresentation, rough = 0.5) =>
  new THREE.MeshPhysicalMaterial({ color, roughness: rough, specularIntensity: 0.25 })

// 모서리가 둥근 네모(가운데가 0,0)
function rounded<T extends THREE.Path>(path: T, w: number, h: number, r: number): T {
  const x = w / 2
  const y = h / 2
  path.moveTo(-x + r, -y)
  path.lineTo(x - r, -y)
  path.quadraticCurveTo(x, -y, x, -y + r)
  path.lineTo(x, y - r)
  path.quadraticCurveTo(x, y, x - r, y)
  path.lineTo(-x + r, y)
  path.quadraticCurveTo(-x, y, -x, y - r)
  path.lineTo(-x, -y + r)
  path.quadraticCurveTo(-x, -y, -x + r, -y)
  return path
}
const slab = (shape: THREE.Shape, depth: number, material: THREE.Material, x: number, y: number, z: number) =>
  mesh(new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 6 }), material, x, y, z)

const rod = (r: number, len: number, material: THREE.Material, x: number, y: number, z: number) =>
  mesh(new THREE.CylinderGeometry(r, r, len, 16), material, x, y, z)

function handle(kind: Look['handle'], h: number, kit: Kit): THREE.Group {
  const g = new THREE.Group()
  const steel = kit.mat('#e4e7ea', 0.6, 0.28)
  const [family, tone] = kind.split('_')
  if (family === 'recessed') {
    // 끝이 둥근 납작한 판에 가는 홈 한 줄
    const body = tone === 'black' ? paint('#141516', 0.35) : kit.mat(HANDLE_COLOR[tone] ?? '#aeb4bb', tone === 'white' ? 0 : 0.35, 0.35)
    g.add(slab(rounded(new THREE.Shape(), 4.4, 22, 1.8), 1.4, body, 0, 0, 0))
    g.add(box(0.5, 20, 0.3, kit.mat('#6b7077', 0.3, 0.5), -1.2, 0, 1.5))
  } else if (family === 'knob') {
    const face = kit.mat(HANDLE_COLOR[tone] ?? '#d9dde3', tone === 'gold' || !tone ? 0.55 : 0.2, 0.3)
    g.add(disc(2, 4, face, 0, 0, 2))
    g.add(disc(5.5, 2, face, 0, 0, 4.5))
  } else if (kind === 'wood') {
    const wood = kit.mat('#a87442', 0, 0.55)
    const loop = rounded(new THREE.Shape(), 7.6, 38, 3)
    loop.holes.push(rounded(new THREE.Path(), 3, 32, 1.4))
    g.add(slab(loop, 3, wood, 0, 0, 1.6))
    for (const y of [-17.5, 17.5]) g.add(disc(1.6, 2, wood, 0, y, 0.8))
  } else if (kind === 'acrylic') {
    const clear = new THREE.MeshStandardMaterial({ color: '#eaf6ff', transparent: true, opacity: 0.45, roughness: 0.05, metalness: 0.1 })
    g.add(box(4.5, 62, 2, clear, 0, 0, 5))
    for (const y of [-20, 20]) g.add(disc(2.2, 6, steel, 0, y, 3))
  } else if (kind === 'gs191') {
    const len = h * 0.56
    for (const x of [-2.6, 2.6]) g.add(box(1.8, len, 2.4, steel, x, 0, 5))
    for (const y of [-len / 2, len / 2]) g.add(box(7, 2, 5.5, steel, 0, y, 3))
  } else if (kind === 'gs161') {
    const len = h * 0.66
    for (const x of [-2.4, 2.4]) g.add(rod(0.9, len, steel, x, 0, 5.5))
    for (const y of [-len * 0.36, len * 0.36]) g.add(box(6, 1.6, 5.5, steel, 0, y, 3))
  } else {
    g.add(rod(1.5, 38, steel, 0, 0, 5))
    for (const y of [-14, 14]) g.add(disc(1, 5, steel, 0, y, 2.5))
  }
  return g
}

/** 짝 하나. (0,0,0)은 짝의 왼쪽 아래, z는 두께 가운데 */
function panelLeaf(design: Design, i: number, leaf: Leaf, view: DoorView, kit: Kit): THREE.Group {
  const { w: W, h: H, look } = view
  const lw = leaf.width
  const part = design.leaves[i]
  const from = design.widths.slice(0, i).reduce((a, b) => a + b, 0) * W
  const inner = lw - 2 * STILE
  const tall = H - 2 * RAIL_H
  const gx = (f: number) => STILE + f * inner
  const gy = (f: number) => H - RAIL_H - f * tall
  const floorOfGlass = 1 - (part.panel ?? 0)
  const g = new THREE.Group()

  const points = (d: Design) =>
    glassOutline(d, i, W, H)
      .map(([x, y]) => new THREE.Vector2(gx((x - from) / (d.widths[i] * W)), gy(y / H)))
      .filter((p, k, all) => k === 0 || p.distanceTo(all[k - 1]) > 0.01)
  const hole = points(design)

  const shape = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(lw, 0), new THREE.Vector2(lw, H), new THREE.Vector2(0, H)])
  shape.holes.push(new THREE.Path(hole))
  g.add(mesh(new THREE.ExtrudeGeometry(shape, { depth: DEPTH, bevelEnabled: false, curveSegments: 1 }), kit.frame, 0, 0, -DEPTH / 2))
  const pane = mesh(new THREE.ShapeGeometry(new THREE.Shape(hole)), kit.glass, 0, 0, 0)
  pane.castShadow = false
  g.add(pane)

  // 살과 간살은 문 두께 안에 둔다. 아치처럼 프레임이 덮는 곳에서는 저절로 가려진다
  const bar = (x1: number, y1: number, x2: number, y2: number, thick: number, depth: number) =>
    g.add(box(Math.max(thick, Math.abs(x2 - x1)), Math.max(thick, Math.abs(y2 - y1)), depth, kit.frame, (x1 + x2) / 2, (y1 + y2) / 2, 0))
  for (const y of part.h ?? []) bar(gx(0), gy(y), gx(1), gy(y), 1.8, 4.4)
  for (const x of part.v ?? []) bar(gx(x), gy(0), gx(x), gy(floorOfGlass), 1.8, 4.4)
  for (const [x1, y1, x2, y2] of part.s ?? []) bar(gx(x1), gy(y1), gx(x2), gy(y2), 1.8, 4.4)
  if (part.slats) {
    const [a, b] = part.slats
    const n = Math.max(2, Math.round(((b - a) * inner) / 4))
    for (let k = 0; k < n; k++) {
      const x = gx(a + ((b - a) * (k + 0.5)) / n)
      bar(x, gy(0), x, gy(floorOfGlass), 1.2, 4.8)
    }
  }
  if (part.panel) {
    const height = part.panel * H - RAIL_H - 4
    if (height > 4) g.add(box(inner - 4, height, 1.4, kit.frame, lw / 2, RAIL_H + 2 + height / 2, DEPTH / 2 + 0.4))
  }
  if (design.curve) {
    const path = points({ ...design, span: undefined, leaves: design.leaves.map(() => ({ corners: design.curve })) })
    const curve = new THREE.CatmullRomCurve3(path.map((p) => new THREE.Vector3(p.x, p.y, 0)), true, 'catmullrom', 0)
    g.add(mesh(new THREE.TubeGeometry(curve, 240, 1.1, 8, true), kit.frame, 0, 0, 0))
  }
  const steel = kit.mat('#c3c6c9', 0.75, 0.32)
  if (leaf.hinge) {
    const x = leaf.hinge === 'left' ? 0 : lw
    for (const y of [0.12, 0.5, 0.88]) g.add(rod(1.3, 9, steel, x, H * y, DEPTH / 2))
  }
  if (leaf.handle) {
    const grip = handle(look.handle, H, kit)
    const inset = look.handle.startsWith('recessed') ? 3 : 7
    grip.position.set(leaf.handle === 'left' ? inset : lw - inset, H * 0.48, DEPTH / 2)
    g.add(grip)
  }
  return g
}

/** 문틀·벽·바닥·레일·센서·스위치·문 뒤 공간 */
function room(view: DoorView, kit: Kit): THREE.Group {
  const { w: W, h: H, look } = view
  const g = new THREE.Group()
  const half = W / 2
  const wall = new THREE.Shape([
    new THREE.Vector2(-700, 0),
    new THREE.Vector2(-half - JAMB, 0),
    new THREE.Vector2(-half - JAMB, H + HEAD),
    new THREE.Vector2(half + JAMB, H + HEAD),
    new THREE.Vector2(half + JAMB, 0),
    new THREE.Vector2(700, 0),
    new THREE.Vector2(700, 460),
    new THREE.Vector2(-700, 460),
  ])
  const plaster = kit.mat('#f6e4cb', 0, 0.95)
  // 원슬라이딩은 문이 벽면을 따라 밀리므로 벽을 문짝 바로 뒤까지 내민다
  const wallFront = look.template === 'single_slide' ? 3.5 : -12
  g.add(mesh(new THREE.ExtrudeGeometry(wall, { depth: 6, bevelEnabled: false }), plaster, 0, 0, wallFront - 6))
  g.userData.plaster = plaster
  // 문 뒤: 현관. 유리 종류에 따라 비쳐 보이는 정도가 다르다. 여닫이는 현관쪽으로 연 문짝이 닿지 않게 뒤로 물린다
  const deep = slides(look.template) ? 90 : Math.max(90, W + 30)
  g.add(box(W + 40, H + 20, 1, kit.mat('#ebd3b3', 0, 0.95), 0, (H + 20) / 2, -deep))
  g.add(box(W * 0.46, H * 0.82, 2, kit.mat('#8a5a3b', 0.1, 0.6), W * 0.08, H * 0.41, 2 - deep))
  g.add(box(2, 12, 2, kit.mat('#dcc08a', 0.85, 0.3), W * 0.25, H * 0.42, 4 - deep))
  g.add(box(12, 4, 16, kit.mat('#6d5846', 0, 0.8), -W * 0.24, 2, 30 - deep))
  for (const x of [-half - JAMB, half + JAMB]) g.add(box(2, H + HEAD, deep - 18, plaster, x + Math.sign(x), (H + HEAD) / 2, -(deep + 18) / 2))
  const floor = mesh(new THREE.PlaneGeometry(1400, 520), kit.mat('#cfa77a', 0, 0.85), 0, -0.1, 60)
  floor.rotation.x = -Math.PI / 2
  g.add(floor)

  for (const x of [-half - JAMB / 2, half + JAMB / 2]) g.add(box(JAMB, H + HEAD, 28, kit.frame, x, (H + HEAD) / 2, -4))
  g.add(box(W + 2 * JAMB, HEAD, 28, kit.frame, 0, H + HEAD / 2, -4))

  // 원슬라이딩은 문이 밀려갈 자리까지 뻗고(상부·하부 같은 길이), 3연동은 문틀 폭
  const over = look.template === 'single_slide' ? W : 0
  const span = W + 2 * JAMB + over
  const mid = view.side === 'left' ? -over / 2 : over / 2

  // 하부: 3연동은 3선 레일, 원슬라이딩은 1선 레일, 여닫이는 레일 없이 색을 고른 때만 문턱
  const track = kit.mat(RAIL[look.rail ?? 'nickel'], 0.75, 0.32)
  if (look.template === 'triple') {
    g.add(box(W, 1.2, 24, track, 0, 0.6, 1))
    for (const z of [-7, 0, 7]) g.add(box(W, 1, 1.4, kit.dark, 0, 1.3, z))
  } else if (look.template === 'single_slide') {
    g.add(box(span, 1.2, 9, track, mid, 0.6, 7))
    g.add(box(span, 1, 1.4, kit.dark, mid, 1.3, 7))
  } else if (look.rail) {
    g.add(box(W, 1.6, 20, track, 0, 0.8, 0))
  }

  // 상부. 자동문은 구동부: 3연동은 문틀과 거의 같은 면의 바, 원슬라이딩은 벽에 덧댄 긴 함
  let face = 10
  if (view.auto) {
    const [depth, z] = over ? [12, wallFront + 6] : [16, 3]
    face = z + depth / 2
    g.add(box(span, 11, depth, kit.frame, mid, H + 5.5, z))
    g.add(box(span, 0.6, 0.4, kit.dark, mid, H + 9.5, face + 0.1))
  } else if (look.template === 'single_slide') {
    // 벽에 붙는 덮개 함. 바퀴와 걸이는 함 안에 숨는다
    face = wallFront + 9
    g.add(box(span, 9, 9, look.rail ? track : kit.frame, mid, H + 4.5, wallFront + 4.5))
    for (const x of [mid - span / 2, mid + span / 2]) g.add(box(1, 9.4, 9.4, kit.dark, x, H + 4.5, wallFront + 4.5))
  } else if (look.template === 'triple') {
    g.add(box(span, 3.6, 3, track, 0, H + 1.8, 11))
    for (const y of [0.8, 1.8, 2.8]) g.add(box(W, 0.4, 0.3, kit.dark, 0, H + y, 12.6))
  }

  // 센서와 스위치는 미는 문에만. 자동문은 센서를 고르지 않아도 기본(노출) 센서를 보인다
  const sensor = slides(look.template) ? (look.sensor ?? (view.auto ? 'exposed' : undefined)) : undefined
  if (sensor === 'exposed') g.add(slab(rounded(new THREE.Shape(), 18, 5, 2.4), 3, paint('#0c0d0f', 0.35), 0, H + (view.auto ? 5 : 2), face))
  if (sensor === 'recessed') {
    const y = H + (view.auto ? 4 : HEAD / 2)
    g.add(disc(2.6, 0.8, kit.mat('#b9bec3', 0.5, 0.4), 0, y, face + 0.4))
    g.add(disc(2.1, 1, kit.mat('#dfe2e5', 0, 0.4), 0, y, face + 0.6))
  }

  if (look.switch && slides(look.template)) {
    const { oval, color } = SWITCH[look.switch]
    // 원슬라이딩은 문이 밀려가지 않는 쪽 벽에 단다
    const x = over && view.side === 'right' ? -half - 20 : half + 20
    const plate = new THREE.Group()
    plate.position.z = wallFront + 12
    g.add(plate)
    const y = H * 0.52
    // 눌러서 여닫는 자리(render가 화면 좌표를 canvas.dataset.switch에 적는다)
    const mark = new THREE.Object3D()
    mark.name = 'switch'
    mark.position.set(x, y, -9)
    plate.add(mark)
    const ring = kit.mat('#cfd4d9', 0.9, 0.25)
    const face = kit.mat(color, 0.2, 0.25)
    if (oval) {
      const capsule = (r: number, len: number, m: THREE.Material, z: number) => {
        const c = mesh(new THREE.CapsuleGeometry(r, len, 8, 24), m, x, y, z)
        c.scale.z = 0.35
        return c
      }
      plate.add(capsule(5, 22, ring, -10.5), capsule(3.9, 22, face, -9.2))
      const label = canvasTexture(128, 32, (c) => {
        c.font = '600 24px sans-serif'
        c.textAlign = 'center'
        c.textBaseline = 'middle'
        c.fillStyle = look.switch === 'oval_black' ? '#e8eaec' : '#3a3f45'
        c.fillText('PUSH', 64, 16)
      })
      plate.add(mesh(new THREE.PlaneGeometry(7, 1.75), new THREE.MeshBasicMaterial({ map: label, transparent: true }), x, y, -7.6))
    } else {
      plate.add(disc(6.5, 2, ring, x, y, -11), disc(5.1, 1.2, kit.mat('#2a2d31', 0.4, 0.4), x, y, -9.9), disc(4.6, 1.2, face, x, y, -9.6))
      plate.add(disc(0.45, 0.4, kit.mat('#8fb4d9', 0.2, 0.3), x, y + 3.2, -8.9))
    }
  }
  return g
}

function release(node: THREE.Object3D): void {
  node.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return
    o.geometry.dispose()
    const m = o.material as THREE.MeshStandardMaterial
    m.map?.dispose()
    m.dispose()
  })
}

export function createScene(canvas: HTMLCanvasElement): DoorScene {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
  // 준비 중에 실패하면 여기서 GPU 자원을 놓는다. 호출자는 아직 dispose를 받지 못했다
  try {
    return setUp(renderer, canvas)
  } catch (e) {
    renderer.dispose()
    renderer.forceContextLoss()
    throw e
  }
}

function setUp(renderer: THREE.WebGLRenderer, canvas: HTMLCanvasElement): DoorScene {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  const scene = new THREE.Scene()
  scene.background = new THREE.Color('#fbecd8')
  let envTarget: THREE.WebGLRenderTarget | null = null
  const surround = () => {
    envTarget?.dispose()
    const pmrem = new THREE.PMREMGenerator(renderer)
    const env = new RoomEnvironment()
    envTarget = pmrem.fromScene(env, 0.04)
    scene.environment = envTarget.texture
    env.dispose()
    pmrem.dispose()
  }
  surround()
  scene.environmentIntensity = 0.45
  scene.add(new THREE.HemisphereLight('#ffffff', '#8a7a68', 1))
  const sun = new THREE.DirectionalLight('#fff6ea', 1.3)
  sun.position.set(90, 320, 260)
  sun.castShadow = true
  sun.shadow.mapSize.set(1024, 1024)
  Object.assign(sun.shadow.camera, { left: -260, right: 260, top: 320, bottom: -120, near: 50, far: 800 })
  sun.shadow.bias = -0.002
  scene.add(sun)
  const camera = new THREE.PerspectiveCamera(30, 1, 10, 3000)
  const world = new THREE.Group()
  scene.add(world)

  let built = ''
  let pivots: { group: THREE.Group; offset: number; width: number }[] = []
  let frame = 0
  let walls: THREE.MeshStandardMaterial
  // 움직이는 중인 자세와, 그리는 데 쓸 마지막 값
  let moving = ''
  let latest: DoorView

  // 지금 자세: 각 짝의 x, 앞뒤, 각도와 문 전체의 가로 이동
  const pose = (view: DoorView) => {
    const list = leaves(view.look.template, view.side, view.open, view.w, view.small, view.hall, view.smallHall)
    const shift = view.look.template === 'single_slide' && view.open ? (view.side === 'left' ? 0.5 : -0.5) * view.w : 0
    return {
      shift,
      leaves: list.map((l, i) => {
        const offset = pivots[i].offset
        return { x: -view.w / 2 + l.x + offset, z: l.z, rot: rad(l.rotate) }
      }),
    }
  }

  // 지난 장면은 새 장면을 그린 뒤에 버린다. 먼저 버리면 셰이더까지 지워져 옵션을 바꿀 때마다 다시 컴파일한다
  let stale: THREE.Object3D[] = []
  const drop = () => {
    stale.forEach(release)
    stale = []
  }

  function build(view: DoorView): void {
    stale.push(...world.children)
    world.clear()
    const { look } = view
    const mat = (color: string, metal = 0, rough = 0.6) => new THREE.MeshStandardMaterial({ color, metalness: metal, roughness: rough })
    const spec = GLASS[look.glass]
    const glass = new THREE.MeshStandardMaterial({
      color: spec.tex ? '#ffffff' : spec.color,
      map: spec.tex ? glassTexture(spec) : null,
      opacity: spec.tex ? 1 : spec.opacity,
      transparent: true,
      depthWrite: false,
      roughness: spec.rough,
      metalness: 0.05,
      side: THREE.DoubleSide,
    })
    const skin = look.grain ? paint('#ffffff', 0.6) : paint(look.frame, 0.5)
    if (look.grain) skin.map = woodTexture(look.frame)
    // 조명을 합치면 1보다 밝아 견본 색보다 뜬다. measure로 맞춘 값
    skin.color.multiplyScalar(0.82)
    const kit: Kit = { frame: skin, dark: mat('#2c2e31', 0.4, 0.5), glass, mat }

    const design = facing(look, view.side)
    const shell = room(view, kit)
    walls = shell.userData.plaster
    world.add(shell)
    const closed = leaves(look.template, view.side, false, view.w)
    pivots = closed.map((leaf, i) => {
      const offset = leaf.hinge === 'right' ? leaf.width : 0
      const group = new THREE.Group()
      const body = panelLeaf(design, i, leaf, view, kit)
      body.position.x = -offset
      group.add(body)
      world.add(group)
      return { group, offset, width: leaf.width }
    })
  }

  let last = { w: 0, h: 0 }
  // 컨텍스트를 잃었다 되찾으면(앱 전환 등) three.js는 상태만 되돌리므로 비워진 주변광을 다시 만들고 마지막 모습을 그린다
  let shown: DoorView | null = null
  const redraw = () => {
    surround()
    if (shown) render(shown)
  }
  canvas.addEventListener('webglcontextrestored', redraw)
  function render(view: DoorView): void {
    shown = view
    const cw = canvas.clientWidth
    const ch = canvas.clientHeight
    // 그리지 못해도 지난 장면은 버린다. 안 그러면 안 보이는 동안 쌓인다
    if (cw === 0 || ch === 0) return drop()
    if (cw !== last.w || ch !== last.h) {
      renderer.setSize(cw, ch, false)
      last = { w: cw, h: ch }
    }
    camera.aspect = cw / ch
    camera.updateProjectionMatrix()
    // 문과 문틀이 높이에 들어오게, 좁은 화면이면 폭에도 들어오게 뒤로 물린다
    const fit = Math.tan(rad(camera.fov / 2))
    // 여닫이가 보는 쪽으로 열리면 그만큼 더 물러난다. 안 그러면 열린 문짝의 위아래가 잘린다
    const reach = Math.max(0, ...pivots.map(({ group, offset, width }) => Math.sin(group.rotation.y) * (offset > 0 ? width : -width)))
    const base = Math.max((view.h * 1.22) / 2 / fit, (view.w * 1.9) / 2 / (fit * camera.aspect)) + reach
    const yaw = rad(view.yaw)
    // 원슬라이딩은 레일이 한쪽으로 문 폭만큼 더 나가고 스위치는 반대쪽 벽에 있다. 세로로 긴 화면에서 다 안 들어오면 둘의 가운데를 보고 물러난다
    const over = view.look.template === 'single_slide' ? view.w : 0
    const rail = view.w / 2 + over + JAMB
    const door = view.w / 2 + (view.look.switch ? SWITCH_REACH : JAMB)
    const center = world.position.x + ((view.side === 'left' ? -1 : 1) * ((rail - door) / 2)) * Math.cos(yaw)
    const half = (rail + door) / 2
    const pan = over > 0 && base * fit * camera.aspect < Math.abs(center) + half
    const x = pan ? center : 0
    const distance = pan ? Math.max(base, (half * 1.1) / (fit * camera.aspect)) : base
    camera.position.set(x, view.h * 0.62, distance)
    camera.lookAt(x, view.h * 0.5, 0)
    world.rotation.y = yaw
    // 현관쪽으로 연 문짝은 벽 뒤로 간다. 그동안만 벽이 비쳐야 문이 사라져 보이지 않는다
    const behind = pivots.some(({ group, offset, width }) => Math.sin(group.rotation.y) * (offset > 0 ? width : -width) < -1)
    if (walls.transparent !== behind) {
      walls.transparent = behind
      walls.depthWrite = !behind
      walls.opacity = behind ? 0.35 : 1
      walls.needsUpdate = true
    }
    renderer.render(scene, camera)
    drop()
    const mark = world.getObjectByName('switch')
    if (mark) {
      const p = mark.getWorldPosition(new THREE.Vector3()).project(camera)
      canvas.dataset.switch = `${Math.round(((p.x + 1) / 2) * cw)},${Math.round(((1 - p.y) / 2) * ch)}`
    } else delete canvas.dataset.switch
  }

  function show(view: DoorView, animate: boolean): void {
    const key = JSON.stringify([view.look, view.side, view.auto, view.w, view.h])
    const goal = JSON.stringify([key, view.open, view.small, view.hall, view.smallHall])
    latest = view
    // 움직이는 동안 돌려 보기만 했으면 문은 가던 대로 간다
    if (animate && goal === moving) return
    cancelAnimationFrame(frame)
    moving = ''
    const fresh = key !== built
    if (fresh) {
      build(view)
      built = key
    }
    const to = pose(view)
    const from = {
      shift: fresh ? to.shift : (world.userData.shift as number),
      leaves: pivots.map((p, i) =>
        fresh ? to.leaves[i] : { x: p.group.position.x, z: p.group.position.z, rot: p.group.rotation.y },
      ),
    }
    const mix = (a: number, b: number, t: number) => a + (b - a) * t
    const place = (t: number) => {
      pivots.forEach((p, i) => {
        p.group.position.set(mix(from.leaves[i].x, to.leaves[i].x, t), 0, mix(from.leaves[i].z, to.leaves[i].z, t))
        p.group.rotation.y = mix(from.leaves[i].rot, to.leaves[i].rot, t)
      })
      // 원슬라이딩은 문틀 밖으로 밀리므로 열린 모습이 가운데 오게 옮긴다
      const shift = mix(from.shift, to.shift, t)
      world.userData.shift = shift
      world.position.x = shift * Math.cos(rad(latest.yaw))
      render(latest)
    }
    const moves = !fresh && pivots.some((p, i) => Math.abs(p.group.position.x - to.leaves[i].x) + Math.abs(p.group.rotation.y - to.leaves[i].rot) > 0.01)
    if (!animate || !moves) {
      place(1)
      return
    }
    moving = goal
    const start = performance.now()
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / moveMs(view.open, view.auto))
      if (t === 1) moving = ''
      place(t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)
      if (t < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
  }

  return {
    show,
    dispose() {
      cancelAnimationFrame(frame)
      canvas.removeEventListener('webglcontextrestored', redraw)
      drop()
      release(world)
      envTarget?.dispose()
      renderer.dispose()
      renderer.forceContextLoss()
    },
  }
}
