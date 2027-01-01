// 문 그림의 모양(look)을 정하는 규칙: 견적의 고른 옵션 → 모양 값, 견적의 문 찾기.

import type { PriceList } from '@munora/pricing'
import { designOf } from './doorDesign'

export type Template = 'triple' | 'single_slide' | 'swing' | 'swing_pair' | 'swing_unequal'
// 값 목록은 DB의 private.composite_option_look(0044)과 같아야 한다
const GLASS = [
  'clear', 'frosted', 'bronze', 'gray', 'aqua', 'reeded', 'fluted', 'bronze_wire', 'titanium_wire',
  'satin', 'bronze_satin', 'gray_satin', 'white', 'bp', 'bp_beige', 'reeded_gray', 'reeded_bronze', 'fabric', 'fabric_brown',
] as const
const BARS = ['none', 'vertical', 'grid', 'partial'] as const
// 겹쳐 그리는 부품. 다른 효과와 달리 서로 덮지 않고 모두 그린다
const PARTS = ['arch', 'half_arch', 'panel', 'split', 'band'] as const
const HANDLE = [
  'bar', 'knob', 'recessed', 'recessed_black', 'recessed_white', 'recessed_gold',
  'knob_white', 'knob_black', 'knob_gold', 'gs191', 'gs161', 'acrylic', 'wood',
] as const
const RAIL = ['nickel', 'black', 'white', 'gold', 'gray'] as const
const SWITCH = ['oval_black', 'oval_white', 'round_white', 'round_gray', 'round_black'] as const
const SENSOR = ['exposed', 'recessed'] as const
export type Glass = (typeof GLASS)[number]
export type Bars = (typeof BARS)[number]
export type Part = (typeof PARTS)[number]
export type Handle = (typeof HANDLE)[number]
export type Rail = (typeof RAIL)[number]
export type Switch = (typeof SWITCH)[number]
export type Sensor = (typeof SENSOR)[number]

export interface Look {
  template: Template
  frame: string
  glass: Glass
  bars: Bars
  handle: Handle
  // 아래는 고른 것이 있을 때만 있다
  grain?: boolean
  design?: string
  rail?: Rail
  switch?: Switch
  sensor?: Sensor
  parts?: Part[]
}

export type Effect =
  | { frame: string }
  | { wood: string }
  | { glass: Glass }
  | { bars: Bars }
  | { handle: Handle }
  | { part: Part }
  | { design: string }
  | { rail: Rail }
  | { switch: Switch }
  | { sensor: Sensor }

export interface DoorCatalog {
  products: { id: string; name: string; template: string | null; hidden: boolean; groupIds: string[]; disabledOptionIds: string[] }[]
  groups: { id: string; name: string; select: 'single' | 'multi'; sort: number; hidden: boolean }[]
  options: { id: string; groupId: string; name: string; look: Effect | null; sort: number; hidden: boolean }[]
}

// 견적이 고정한 게시본에 문 모양이 있으면 그것으로 그린다. 그 전에 게시한 가격표는 지금 카탈로그(live)를 쓴다.
export function catalogFor(doc: PriceList | null, live: DoorCatalog | null): DoorCatalog | null {
  if (!doc?.looks) return live
  // 게시본에는 숨긴 행이 없고, 배열 순서가 정렬 순서다
  return {
    products: doc.products.map((p) => ({ id: p.id, name: p.name, template: p.template ?? null, hidden: false, groupIds: p.groupIds, disabledOptionIds: p.disabledOptionIds })),
    groups: doc.groups.map((g, sort) => ({ id: g.id, name: g.name, select: g.select, sort, hidden: false })),
    options: doc.options.map((o, sort) => ({ id: o.id, groupId: o.groupId, name: o.name, look: parseEffect(o.look), sort, hidden: false })),
  }
}

type Core = Pick<Look, 'frame' | 'glass' | 'bars' | 'handle'>
export const DEFAULT_LOOK: Core = { frame: '#C8C8C8', glass: 'clear', bars: 'none', handle: 'bar' }

const TEMPLATES: readonly string[] = ['triple', 'single_slide', 'swing', 'swing_pair', 'swing_unequal']
const within = (list: readonly string[], value: string) => list.includes(value)
const FRAME = /^#[0-9A-Fa-f]{6}$/

/** 옵션의 look 값. 키가 하나이고 값이 목록 안일 때만 받는다. */
export function parseEffect(raw: unknown): Effect | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const entries = Object.entries(raw)
  if (entries.length !== 1) return null
  const [key, value] = entries[0]
  if (typeof value !== 'string') return null
  switch (key) {
    case 'frame':
      return FRAME.test(value) ? { frame: value } : null
    case 'wood':
      return FRAME.test(value) ? { wood: value } : null
    case 'glass':
      return within(GLASS, value) ? { glass: value as Glass } : null
    case 'bars':
      return within(BARS, value) ? { bars: value as Bars } : null
    case 'handle':
      return within(HANDLE, value) ? { handle: value as Handle } : null
    case 'part':
      return within(PARTS, value) ? { part: value as Part } : null
    case 'design':
      return designOf(value) ? { design: value } : null
    case 'rail':
      return within(RAIL, value) ? { rail: value as Rail } : null
    case 'switch':
      return within(SWITCH, value) ? { switch: value as Switch } : null
    case 'sensor':
      return within(SENSOR, value) ? { sensor: value as Sensor } : null
    default:
      return null
  }
}

const ARCHES: readonly string[] = ['arch', 'half_arch']

// 아치는 한 문에 하나다. 옵션 그룹을 어떻게 나눴든 새로 고른 아치만 남기고 다른 아치는 뺀다
export function oneArch(
  catalog: DoorCatalog,
  options: Record<string, string[]>,
  groupId: string,
  ids: string[],
): Record<string, string[]> {
  const arches = new Set(
    catalog.options
      .filter((o) => {
        const effect = parseEffect(o.look)
        return effect !== null && 'part' in effect && ARCHES.includes(effect.part)
      })
      .map((o) => o.id),
  )
  const next = { ...options, [groupId]: ids }
  const before = options[groupId] ?? []
  const added = ids.filter((id) => arches.has(id) && !before.includes(id)).pop()
  if (added === undefined) return next
  return Object.fromEntries(Object.entries(next).map(([g, list]) => [g, list.filter((id) => id === added || !arches.has(id))]))
}

export function lookOf(
  catalog: DoorCatalog,
  door: { productId: string; options: Record<string, string[]> },
  saved: Look | null,
): Look | null {
  const product = catalog.products.find((p) => p.id === door.productId)
  const template: Template | null = product
    ? product.template !== null && TEMPLATES.includes(product.template)
      ? (product.template as Template)
      : null
    : saved
      ? saved.template
      : null
  if (template === null) return null

  const selected = new Set(Object.values(door.options).flat())
  const known = new Set(catalog.options.map((o) => o.id))
  const someGone = [...selected].some((id) => !known.has(id))

  // 카탈로그 배열 순서로 훑어 뒤에 있는 것이 이긴다.
  let picked: Partial<Omit<Look, 'template' | 'parts'>> = {}
  const parts = new Set<Part>()
  for (const o of catalog.options) {
    if (!selected.has(o.id) || !o.look) continue
    if ('part' in o.look) parts.add(o.look.part)
    else if ('wood' in o.look) picked = { ...picked, frame: o.look.wood, grain: true }
    else if ('frame' in o.look) picked = { ...picked, ...o.look, grain: false }
    else picked = { ...picked, ...o.look }
  }

  // 지운 옵션이 있으면 그 속성만 저장된 값을 쓴다(살아 있는 옵션이 정한 속성은 위에서 이미 골랐다)
  const fromSaved = <K extends keyof Core>(k: K): Core[K] => (someGone && saved ? saved[k] : DEFAULT_LOOK[k])
  const grain = picked.grain ?? (someGone && saved ? saved.grain : false)
  const design = picked.design && designOf(picked.design)?.template === template ? picked.design : undefined
  return {
    template,
    frame: picked.frame ?? fromSaved('frame'),
    glass: picked.glass ?? fromSaved('glass'),
    bars: picked.bars ?? fromSaved('bars'),
    handle: picked.handle ?? fromSaved('handle'),
    ...(grain ? { grain } : {}),
    ...(design ? { design } : {}),
    ...(picked.rail ? { rail: picked.rail } : {}),
    ...(picked.switch ? { switch: picked.switch } : {}),
    ...(picked.sensor ? { sensor: picked.sensor } : {}),
    ...(parts.size > 0 ? { parts: [...parts] } : {}),
  }
}
