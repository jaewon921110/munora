// 업체 도면(디자인 번호)의 모양. 좌표는 유리 영역의 비율이고 왼위가 0이다. 그리기는 doorScene.ts가 한다.

import { NARROW } from './door3d'
import type { Look, Template } from './doorLook'

// 모서리 둥글기: 폭 비율(원호) 또는 [폭 비율, 높이 비율](타원호)
export type Corner = number | [number, number]
export interface Corners { tl?: Corner; tr?: Corner; br?: Corner; bl?: Corner }
export type Segment = [x1: number, y1: number, x2: number, y2: number]

export interface LeafDesign {
  // 가로·세로 살의 위치, 짧게 끊긴 살
  h?: number[]
  v?: number[]
  s?: Segment[]
  // 세로 간살이 들어가는 구간
  slats?: [from: number, to: number]
  // 하부고시 높이(문 높이 비율)
  panel?: number
  corners?: Corners
}

export interface Design {
  template: Template
  // 도면에 손잡이가 그려진 쪽. 문의 손잡이가 반대편이면 뒤집어 그린다
  handle: 'left' | 'right'
  // 짝 폭의 비율(왼쪽부터)
  widths: number[]
  leaves: LeafDesign[]
  // 문 전체에 걸친 둥글기(3연동 큰 아치 등)
  span?: Corners
  // 파내지 않고 선으로만 그리는 곡선(ONE-14)
  curve?: Corners
}

const ARCH: Corners = { tl: 0.5, tr: 0.5 }
const pill = (r: number): Corners => ({ tl: r, tr: r, br: r, bl: r })
const FULL: [number, number] = [0, 1]

// 원슬라이딩(ONE-01~23)
const ONE: (LeafDesign & { curve?: Corners })[] = [
  {},
  { v: [0.35], h: [0.8] },
  { h: [0.48, 0.58] },
  { h: [0.33, 0.66] },
  { h: [0.17, 0.83], s: [[0.78, 0.17, 0.78, 0.83]] },
  { v: [0.15, 0.38], h: [0.48, 0.6] },
  { h: [0.33, 0.66], s: [[0.5, 0, 0.5, 0.33], [0.5, 0.66, 0.5, 1]] },
  { h: [0.33, 0.66], s: [[0.66, 0, 0.66, 0.33], [0.33, 0.66, 0.33, 1]] },
  { h: [0.33, 0.66], s: [[0.66, 0, 0.66, 0.33], [0.33, 0.33, 0.33, 0.66], [0.66, 0.66, 0.66, 1]] },
  // 왼쪽 세로 프레임이 두껍고 그쪽 모서리만 둥글다
  { s: [[0, 0, 0.06, 1]], corners: { tl: 0.16, bl: 0.16 } },
  { corners: ARCH },
  { corners: ARCH, h: [0.79] },
  { corners: pill(0.5) },
  { curve: { tl: [1, 0.5], br: [1, 0.5] } },
  { corners: { tl: [1, 0.5], br: [1, 0.5] } },
  { corners: { tl: [1, 0.5], bl: [1, 0.5] } },
  { corners: ARCH, panel: 0.22 },
  { corners: { tl: 0.48, br: 0.48 } },
  { slats: [0, 0.28] },
  { slats: [0, 0.28], h: [0.8] },
  { slats: FULL },
  { slats: FULL, h: [0.8] },
  { slats: FULL, h: [0.24, 0.8] },
]

// 외도어(여닫이 한 짝)
const SOLO: LeafDesign[] = [
  {},
  { h: [0.78] },
  { h: [0.78], v: [0.78] },
  { panel: 0.24 },
  { corners: ARCH },
  { corners: ARCH, h: [0.77] },
  { corners: ARCH, panel: 0.24 },
  { slats: [0.76, 1] },
  { slats: [0.76, 1], h: [0.77] },
  { slats: FULL },
  { slats: FULL, h: [0.77] },
  { slats: FULL, h: [0.28, 0.77] },
]

// 비대칭 양개: [좁은 짝, 넓은 짝]
const two = (l: LeafDesign, r: LeafDesign = l, span?: Corners) => ({ leaves: [l, r], span })
const ASYM = [
  two({}),
  two({ h: [0.78] }),
  two({ h: [0.78] }, { h: [0.78], v: [0.85] }),
  two({ panel: 0.24 }),
  two({ h: [0.78] }, { h: [0.78] }, ARCH),
  two({ corners: ARCH }, { corners: { tl: 0.17 } }),
  two({}, {}, { tl: [0.5, 0.35], br: [0.5, 0.35] }),
  two({}, {}, pill(0.5)),
  two({ corners: pill(0.35) }, { corners: pill(0.12) }),
  two({ corners: { tr: 0.35, br: 0.35 } }, { corners: { tl: 0.15, bl: 0.15 } }),
  two({}, { slats: [0.78, 1] }),
  two({ slats: FULL }, {}),
  two({ h: [0.78] }, { h: [0.78], slats: [0.78, 1] }),
  two({ slats: FULL }),
  two({ slats: FULL, h: [0.78] }),
]

// 3연동
const three = (l: LeafDesign, m: LeafDesign = l, r: LeafDesign = l, span?: Corners) => ({ leaves: [l, m, r], span })
const TRIPLE = [
  three({}),
  three({ h: [0.8] }),
  three({ h: [0.8] }, { h: [0.55] }, { h: [0.28] }),
  three({ h: [0.55] }, { h: [0.28, 0.8] }, { h: [0.55] }),
  three({ h: [0.28, 0.8] }, { h: [0.55] }, { h: [0.28, 0.8] }),
  three({ h: [0.45, 0.58] }),
  three({ h: [0.33, 0.66] }),
  three({ h: [0.25, 0.78] }),
  three({ panel: 0.2 }),
  three({}, {}, {}, ARCH),
  three({ h: [0.78] }, { h: [0.78] }, { h: [0.78] }, ARCH),
  three({ panel: 0.2 }, { panel: 0.2 }, { panel: 0.2 }, ARCH),
  three({ corners: pill(0.5) }),
  three({ corners: pill(0.2) }),
  three({}, {}, { slats: [0.7, 1] }),
  three({ slats: [0.75, 1] }),
  three({}, {}, { slats: FULL }),
  three({ h: [0.8] }, { h: [0.8] }, { h: [0.8], slats: FULL }),
  three({ slats: FULL }),
  three({ slats: FULL, h: [0.8] }),
  three({ slats: FULL, h: [0.25, 0.8] }),
]

// 정대칭 양개
const EDGE_L: [number, number] = [0, 0.25]
const EDGE_R: [number, number] = [0.75, 1]
const PAIR = [
  two({}),
  two({ h: [0.78] }),
  two({ h: [0.35, 0.72] }),
  two({ panel: 0.25 }),
  two({ panel: 0.25 }, { panel: 0.25 }, ARCH),
  two({ slats: EDGE_L }, { slats: EDGE_R }),
  two({ slats: EDGE_L, panel: 0.25 }, { slats: EDGE_R, panel: 0.25 }),
  two({ slats: EDGE_L, h: [0.75] }, { slats: EDGE_R, h: [0.75] }),
  two({ slats: FULL }),
  two({ slats: FULL, panel: 0.25 }),
  two({ slats: FULL, h: [0.78] }),
]

const code = (prefix: string, i: number) => `${prefix}-${String(i + 1).padStart(2, '0')}`
const single = (template: Template, prefix: string, list: (LeafDesign & { curve?: Corners })[]) =>
  list.map(({ curve, ...leaf }, i): [string, Design] => [
    code(prefix, i),
    { template, handle: prefix === 'ONE' ? 'right' : 'left', widths: [1], leaves: [leaf], curve },
  ])
const multi = (template: Template, prefix: string, widths: number[], list: { leaves: LeafDesign[]; span?: Corners }[]) =>
  list.map((d, i): [string, Design] => [code(prefix, i), { template, handle: 'left', widths, ...d }])

const DESIGNS = new Map<string, Design>([
  ...single('single_slide', 'ONE', ONE),
  ...single('swing', 'SOLO', SOLO),
  ...multi('swing_unequal', 'ASYM', [NARROW, 1 - NARROW], ASYM),
  ...multi('triple', 'TRIPLE', [1 / 3, 1 / 3, 1 / 3], TRIPLE),
  ...multi('swing_pair', 'PAIR', [0.5, 0.5], PAIR),
])

export const DESIGN_CODES: readonly string[] = [...DESIGNS.keys()]
export const designOf = (name: string): Design | null => DESIGNS.get(name) ?? null

const WIDTHS: Record<Template, number[]> = {
  single_slide: [1],
  swing: [1],
  triple: [1 / 3, 1 / 3, 1 / 3],
  swing_pair: [0.5, 0.5],
  swing_unequal: [NARROW, 1 - NARROW],
}
const HALF_ARCH: Corners = { tl: [1, 0.5], bl: [1, 0.5] }

/** 그릴 도면: 고른 도면 번호(없으면 민무늬) 위에 간살·부품 옵션을 겹친다. 도면에 이미 있는 것은 그대로 둔다 */
export function drawingOf(look: Look): Design {
  const widths = WIDTHS[look.template]
  const base: Design = (look.design ? designOf(look.design) : null) ?? { template: look.template, handle: 'left', widths, leaves: widths.map(() => ({})) }
  const has = (p: string) => look.parts?.some((x) => x === p) ?? false
  const lines = [
    ...(look.bars === 'grid' ? [0.2, 0.4, 0.6, 0.8] : []),
    ...(has('split') ? [0.44] : []),
    ...(has('band') ? [0.56, 0.6] : []),
  ]
  // 부분 간살은 손잡이 반대쪽 끝의 짝에만 둔다
  const [edge, partial]: [number, [number, number]] = base.handle === 'left' ? [base.leaves.length - 1, [0.7, 1]] : [0, [0, 0.3]]
  // 반달아치는 돈을 내는 선택이라 도면의 곡선을 대신한다
  const half = has('half_arch')
  const leaves = base.leaves.map(({ corners, ...leaf }, i): LeafDesign => {
    const h = [...(leaf.h ?? []), ...lines]
    const slats = leaf.slats ?? (look.bars === 'vertical' ? FULL : look.bars === 'partial' && i === edge ? partial : undefined)
    const panel = leaf.panel ?? (has('panel') ? 0.25 : undefined)
    return {
      ...leaf,
      ...(corners && !half ? { corners } : {}),
      ...(h.length > 0 ? { h } : {}),
      ...(look.bars === 'grid' ? { v: [...(leaf.v ?? []), 1 / 3, 2 / 3] } : {}),
      ...(slats ? { slats } : {}),
      ...(panel ? { panel } : {}),
    }
  })
  // 아치는 짝을 가리지 않고 문 전체에 걸친다. 상부아치는 도면에 곡선이 이미 있으면 도면을 따른다
  const curved = base.span ?? base.curve ?? base.leaves.find((l) => l.corners)
  const span = half ? HALF_ARCH : curved ? base.span : has('arch') ? ARCH : undefined
  return { ...base, leaves, span, curve: half ? undefined : base.curve }
}

/** 좌우를 뒤집은 도면(비대칭의 좁은 짝을 오른쪽에 둘 때) */
export function mirror(d: Design): Design {
  const corners = (c?: Corners): Corners | undefined => c && { tl: c.tr, tr: c.tl, br: c.bl, bl: c.br }
  return {
    ...d,
    widths: [...d.widths].reverse(),
    span: corners(d.span),
    curve: corners(d.curve),
    leaves: [...d.leaves].reverse().map((l) => ({
      ...l,
      v: l.v?.map((x) => 1 - x),
      s: l.s?.map(([x1, y1, x2, y2]): Segment => [1 - x2, y1, 1 - x1, y2]),
      slats: l.slats && [1 - l.slats[1], 1 - l.slats[0]],
      corners: corners(l.corners),
    })),
  }
}

/** 보는 사람 기준 도면: 도면의 손잡이 쪽과 문의 손잡이 쪽(side의 반대)이 다르면 뒤집는다 */
export function facing(look: Look, side: 'left' | 'right'): Design {
  const base = drawingOf(look)
  return side === base.handle ? mirror(base) : base
}

// 모서리에서 가로로 d만큼 떨어진 곳에서 곡선이 파고드는 깊이
function dip(corner: Corner | undefined, d: number, width: number, height: number): number {
  if (!corner) return 0
  const rx = (typeof corner === 'number' ? corner : corner[0]) * width
  const ry = typeof corner === 'number' ? Math.min(rx, height / 2) : corner[1] * height
  if (d >= rx) return 0
  return ry * (1 - Math.sqrt(Math.max(0, 1 - ((rx - d) / rx) ** 2)))
}

const STEPS = 48

/** 짝 하나의 유리 윤곽: 위쪽을 왼→오, 아래쪽을 오→왼. 좌표는 문 전체 유리 영역(폭 w, 높이 h) */
export function glassOutline(d: Design, leaf: number, w: number, h: number): [number, number][] {
  const from = d.widths.slice(0, leaf).reduce((a, b) => a + b, 0) * w
  const width = d.widths[leaf] * w
  const height = h * (1 - (d.leaves[leaf].panel ?? 0))
  const [c, left, total] = d.span ? [d.span, 0, w] : [d.leaves[leaf].corners ?? {}, from, width]
  const xs = Array.from({ length: STEPS + 1 }, (_, i) => from + (width * i) / STEPS)
  const top = (x: number) => Math.max(dip(c.tl, x - left, total, height), dip(c.tr, left + total - x, total, height))
  const bottom = (x: number) => height - Math.max(dip(c.bl, x - left, total, height), dip(c.br, left + total - x, total, height))
  return [...xs.map((x): [number, number] => [x, top(x)]), ...xs.reverse().map((x): [number, number] => [x, bottom(x)])]
}
