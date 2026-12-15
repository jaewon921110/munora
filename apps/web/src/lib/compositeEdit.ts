// 합성 화면의 판단: 견적 문과 저장된 배치를 맞추고, 모서리·손잡이 좌표를 계산하고, 저장할 것을 고른다.
// 화면(CompositeEditor.vue)은 이 함수들을 부르기만 한다.

import type { Composite, CompositeDraft, CompositeQuote } from './composites'
import { lookOf, matchDoors, type CompositeCatalog, type Look, type Template } from './doorLook'
import { DOOR_SIZE, defaultHandle } from './doorShape'
import { applyH, defaultQuad, homography, invertH, isValidQuad, type Homography, type Point, type Quad } from './perspective'

// 화면에서 한 문의 배치. saved가 null이면 아직 저장 안 한 새 배치다.
export interface Placement {
  key: string
  saved: Composite | null
  doorNo: number
  corners: Quad
  handleAt: Point
  dirty: boolean
  orphan: boolean
}

export type DoorRow = {
  key: string
  status: 'placed' | 'stale' | 'unplaced' | 'nolook'
  doorNo: number
  label: string
  placement: Placement | null
}

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n))

// 저장된 배치를 이 견적의 문에 붙인다. 다른 견적의 배치는 뺀다. 문을 못 찾은 배치는 orphan이다.
export function placementsOf(quote: CompositeQuote, saved: Composite[], catalog: CompositeCatalog): Placement[] {
  const mine = saved.filter((c) => c.quoteId === quote.id)
  const at = matchDoors(
    quote.doors.map((d) => ({ label: d.label, productId: d.productId })),
    mine.map((c) => ({ doorNo: c.doorNo, doorLabel: c.doorLabel, productId: c.productId, updatedAt: c.updatedAt })),
  )
  return mine.map((c, i) => {
    const found = at[i]
    const orphan = found === -1
    const look = orphan ? c.look : (lookOf(catalog, quote.doors[found], c.look) ?? c.look)
    return {
      key: c.id,
      saved: c,
      doorNo: orphan ? c.doorNo : found,
      corners: c.corners,
      handleAt: c.handleAt ?? defaultHandle(look.template),
      dirty: false,
      orphan,
    }
  })
}

// 모서리 하나를 옮긴다. 0~1로 자르고, 꼬이면 원래 사각형을 그대로 돌려준다.
export function moveCorner(q: Quad, i: number, to: Point): Quad {
  const next = q.map((p) => [p[0], p[1]] as Point) as Quad
  next[i] = [clamp01(to[0]), clamp01(to[1])]
  return isValidQuad(next) ? next : q
}

// 0~1 사각형을 표시 픽셀로 바꾼다. 입력은 바꾸지 않는다.
export function toPixels(q: Quad, width: number, height: number): Quad {
  return q.map(([x, y]) => [x * width, y * height] as Point) as Quad
}

// 배치 하나의 모양: 못 찾은 문이면 저장된 모양, 찾았으면 견적의 옵션으로 만든 모양(없으면 저장된 모양).
export function lookFor(p: Placement, quote: CompositeQuote, catalog: CompositeCatalog): Look | null {
  if (p.orphan) return p.saved?.look ?? null
  const door = quote.doors[p.doorNo]
  if (!door) return p.saved?.look ?? null
  return lookOf(catalog, door, p.saved?.look ?? null) ?? p.saved?.look ?? null
}

// 저장 요청 본문. look은 견적 문의 옵션으로 만든 값이다(미리 보기 선택은 들어가지 않는다).
export function draftOf(p: Placement, photoId: string, quote: CompositeQuote, catalog: CompositeCatalog): CompositeDraft {
  const look = lookFor(p, quote, catalog)
  if (look === null) throw new Error('composite look missing')
  const door = p.orphan ? undefined : quote.doors[p.doorNo]
  const base = {
    photoId,
    quoteId: quote.id,
    doorNo: door ? p.doorNo : (p.saved?.doorNo ?? p.doorNo),
    doorLabel: door ? door.label : (p.saved?.doorLabel ?? ''),
    productId: door ? door.productId : (p.saved?.productId ?? ''),
    corners: p.corners,
    handleAt: p.handleAt,
    look,
  }
  return p.saved ? { ...base, id: p.saved.id, version: p.saved.version } : { ...base, id: null, version: null }
}

// 문 하나의 새 배치(가운데, 문 비율). 모양을 정할 수 없는 문이면 null.
export function newPlacement(
  quote: CompositeQuote,
  doorNo: number,
  catalog: CompositeCatalog,
  photo: { width: number; height: number },
): Placement | null {
  const door = quote.doors[doorNo]
  if (!door) return null
  const look = lookOf(catalog, door, null)
  if (look === null) return null
  const size = DOOR_SIZE[look.template]
  return {
    key: `new-${doorNo}`,
    saved: null,
    doorNo,
    corners: defaultQuad(photo.width, photo.height, size.w, size.h),
    handleAt: defaultHandle(look.template),
    dirty: true,
    orphan: false,
  }
}

// 사진 비율을 지키며 상자 안에 가장 크게 맞춘다.
export function fitBox(w: number, h: number, maxW: number, maxH: number): { width: number; height: number } {
  if (w <= 0 || h <= 0 || maxW <= 0 || maxH <= 0) return { width: 0, height: 0 }
  const s = Math.min(maxW / w, maxH / h)
  return { width: w * s, height: h * s }
}

// 문 그림(문 픽셀) → 표시 사진(픽셀) 변환
export function stageMatrix(corners: Quad, template: Template, sw: number, sh: number): Homography {
  const size = DOOR_SIZE[template]
  return homography(size.w, size.h, toPixels(corners, sw, sh))
}

// 손잡이(문 0~1)의 화면 위치
export function handleOnScreen(m: Homography, template: Template, handleAt: Point): Point {
  const size = DOOR_SIZE[template]
  return applyH(m, [handleAt[0] * size.w, handleAt[1] * size.h])
}

// 화면 위치 → 손잡이(문 0~1). 문 밖은 가장자리로 자른다.
export function handleFromScreen(m: Homography, template: Template, screen: Point): Point {
  const size = DOOR_SIZE[template]
  const d = applyH(invertH(m), screen)
  return [clamp01(d[0] / size.w), clamp01(d[1] / size.h)]
}

// 견적의 문마다 한 줄(배치함·배치 안 함·그림 없음·견적에서 바뀐 문), 짝 없는 배치는 뒤에 붙인다.
export function doorRowsOf(quote: CompositeQuote, placements: Placement[], catalog: CompositeCatalog): DoorRow[] {
  const rows: DoorRow[] = quote.doors.map((door, i) => {
    const p = placements.find((x) => !x.orphan && x.doorNo === i) ?? null
    if (p) {
      const stale = lookOf(catalog, door, p.saved?.look ?? null) === null
      return { key: `door-${i}`, status: stale ? 'stale' : 'placed', doorNo: i, label: door.label, placement: p }
    }
    const hasLook = lookOf(catalog, door, null) !== null
    return { key: `door-${i}`, status: hasLook ? 'unplaced' : 'nolook', doorNo: i, label: door.label, placement: null }
  })
  for (const p of placements) {
    if (p.orphan) rows.push({ key: p.key, status: 'stale', doorNo: p.doorNo, label: p.saved?.doorLabel ?? '', placement: p })
  }
  return rows
}

// 저장할 것: 고칠 배치(이미 저장된 것)와 새로 넣을 배치
export function pendingWrites(ps: Placement[]): { updates: Placement[]; inserts: Placement[] } {
  const dirty = ps.filter((p) => p.dirty)
  return { updates: dirty.filter((p) => p.saved !== null), inserts: dirty.filter((p) => p.saved === null) }
}

// 넣기 뒤 다시 읽은 목록에서, 전에 없던 id 가운데 이 견적·문 번호의 행을 찾는다.
export function newRowOf(fresh: Composite[], known: ReadonlySet<string>, quoteId: string, doorNo: number): Composite | null {
  return fresh.find((c) => !known.has(c.id) && c.quoteId === quoteId && c.doorNo === doorNo) ?? null
}

// 저장을 마친 배치의 버전을 다시 읽은 값으로 맞춘다. 고칠 것이 남은 배치는 옛 버전을 둬서 다음 저장이 충돌을 보게 한다.
export function refreshVersions(ps: Placement[], fresh: Composite[]): Placement[] {
  return ps.map((p) => {
    if (p.dirty || p.saved === null) return p
    const row = fresh.find((c) => c.id === p.saved?.id)
    return row ? { ...p, saved: row } : p
  })
}

// 화면에 쓰는 문 이름: 짝 있는 배치는 지금 견적의 문 이름, 짝 없는 배치는 저장된 이름
export function labelOf(p: Placement, quote: CompositeQuote): string {
  if (p.orphan) return p.saved?.doorLabel ?? ''
  return quote.doors[p.doorNo]?.label ?? p.saved?.doorLabel ?? ''
}
