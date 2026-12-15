// 문 그림의 모양(look)을 정하는 규칙: 견적의 고른 옵션 → 모양 값, 견적의 문 찾기.

export type Template = 'triple' | 'single_slide' | 'swing'
export type Glass = 'clear' | 'frosted' | 'bronze' | 'gray'
export type Bars = 'none' | 'vertical' | 'grid'
export type Handle = 'bar' | 'knob' | 'recessed'

export interface Look {
  template: Template
  frame: string
  glass: Glass
  bars: Bars
  handle: Handle
}

export type Effect = { frame: string } | { glass: Glass } | { bars: Bars } | { handle: Handle }

export interface CompositeCatalog {
  products: { id: string; name: string; template: string | null; hidden: boolean; groupIds: string[]; disabledOptionIds: string[] }[]
  groups: { id: string; name: string; select: 'single' | 'multi'; sort: number; hidden: boolean }[]
  options: { id: string; groupId: string; name: string; look: Effect | null; sort: number; hidden: boolean }[]
}

export const DEFAULT_LOOK: Omit<Look, 'template'> = { frame: '#C8C8C8', glass: 'clear', bars: 'none', handle: 'bar' }

const TEMPLATES: readonly string[] = ['triple', 'single_slide', 'swing']
const GLASS: readonly string[] = ['clear', 'frosted', 'bronze', 'gray']
const BARS: readonly string[] = ['none', 'vertical', 'grid']
const HANDLE: readonly string[] = ['bar', 'knob', 'recessed']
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
    case 'glass':
      return GLASS.includes(value) ? { glass: value as Glass } : null
    case 'bars':
      return BARS.includes(value) ? { bars: value as Bars } : null
    case 'handle':
      return HANDLE.includes(value) ? { handle: value as Handle } : null
    default:
      return null
  }
}

export function lookOf(
  catalog: CompositeCatalog,
  door: { productId: string; options: Record<string, string[]> },
  saved: Look | null,
): Look | null {
  const product = catalog.products.find((p) => p.id === door.productId)
  let template: Template | null = null
  if (product) {
    template = product.template !== null && TEMPLATES.includes(product.template) ? (product.template as Template) : null
  } else {
    template = saved ? saved.template : null
  }
  if (template === null) return null

  const selected = new Set(Object.values(door.options).flat())
  const known = new Set(catalog.options.map((o) => o.id))
  const someGone = [...selected].some((id) => !known.has(id))

  // 카탈로그 배열 순서로 훑어 뒤에 있는 것이 이긴다.
  let picked: Partial<Omit<Look, 'template'>> = {}
  for (const o of catalog.options) {
    if (selected.has(o.id) && o.look) picked = { ...picked, ...o.look }
  }

  // 지운 옵션이 있으면 그 속성만 저장된 값을 쓴다(살아 있는 옵션이 정한 속성은 위에서 이미 골랐다)
  const fromSaved = <K extends keyof Omit<Look, 'template'>>(k: K): Omit<Look, 'template'>[K] =>
    someGone && saved ? saved[k] : DEFAULT_LOOK[k]
  return {
    template,
    frame: picked.frame ?? fromSaved('frame'),
    glass: picked.glass ?? fromSaved('glass'),
    bars: picked.bars ?? fromSaved('bars'),
    handle: picked.handle ?? fromSaved('handle'),
  }
}

export interface DoorRef {
  doorNo: number
  doorLabel: string
  productId: string
  updatedAt: string
}

/**
 * 저장된 문 참조를 견적의 문(index)에 붙인다. 네 단계를 단계별로 모든 ref에 적용하고,
 * 문 하나는 ref 하나만 갖는다. 같은 단계에서 겹치면 updatedAt이 늦은 쪽이 가진다.
 * 결과는 refs 순서대로의 문 index, 못 찾으면 -1.
 */
export function matchDoors(doors: { label: string; productId: string }[], refs: DoorRef[]): number[] {
  const out: number[] = refs.map(() => -1)
  const taken = new Set<number>()

  const atSlot = (r: DoorRef) => (r.doorNo >= 0 && r.doorNo < doors.length ? r.doorNo : undefined)
  const stages: ((r: DoorRef) => number | undefined)[] = [
    // ① doorNo 자리의 이름이 같다
    (r) => {
      const i = atSlot(r)
      return i !== undefined && doors[i].label === r.doorLabel ? i : undefined
    },
    // ② 그 이름의 문이 하나뿐이다
    (r) => {
      const same = doors.flatMap((d, i) => (d.label === r.doorLabel ? [i] : []))
      return same.length === 1 ? same[0] : undefined
    },
    // ③ doorNo 자리의 상품이 같다
    (r) => {
      const i = atSlot(r)
      return i !== undefined && doors[i].productId === r.productId ? i : undefined
    },
  ]

  for (const pick of stages) {
    const order = refs
      .map((_, i) => i)
      .filter((i) => out[i] === -1)
      .sort((a, b) => (refs[a].updatedAt === refs[b].updatedAt ? a - b : refs[a].updatedAt < refs[b].updatedAt ? 1 : -1))
    for (const i of order) {
      const d = pick(refs[i])
      if (d !== undefined && !taken.has(d)) {
        out[i] = d
        taken.add(d)
      }
    }
  }
  return out
}
