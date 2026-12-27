<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  defaultQuoteId,
  deleteComposite,
  listComposites,
  listCompositeQuotes,
  loadCatalog,
  saveComposite,
  type Composite,
  type CompositeQuote,
} from '../../lib/composites'
import {
  alreadyPlaced,
  doorRowsOf,
  draftOf,
  fitBox,
  handleFromScreen,
  handleOnScreen,
  labelOf,
  lookFor,
  moveCorner,
  newPlacement,
  pendingWrites,
  placementsOf,
  previewGroups,
  previewLookFor,
  refreshVersions,
  savedOf,
  stageMatrix,
  toPixels,
  TWEEN_MS,
  tween,
  type DoorRow,
  type Placement,
} from '../../lib/compositeEdit'
import type { CompositeCatalog, Look } from '../../lib/doorLook'
import { DOOR_SIZE } from '../../lib/doorShape'
import { toMatrix3d, type Point, type Quad } from '../../lib/perspective'
import { renderComposite } from '../../lib/compositeImage'
import { shareImage } from '../../lib/platform'
import type { Photo } from '../../lib/photos'
import { photoErrorText } from '../../lib/photoView'
import { UI } from '../../messages'
import DoorDrawing from './DoorDrawing.vue'

// 사진 위에 견적의 문을 올려 모서리를 맞추고 저장하는 화면. 판단은 lib/compositeEdit.ts에 있고 여기서는 화면만 다룬다.
// 손잡이·모서리는 변환 밖의 겹침 층에 둔다(44px 누르는 칸이 문 변환을 따라 커지거나 작아지지 않게).
const props = defineProps<{
  photo: Photo
  // 화면에 읽히는 사진 설명(뷰어·타일과 같은 문구)
  label: string
  src: string | undefined
  // 사진 주소를 받지 못했는가(주소가 없으면 그림 대신 오류와 다시 받기를 보인다)
  broken: boolean
  consultId: string
  signedQuoteId: string | null
  canWrite: boolean
}>()
const emit = defineEmits<{
  close: []
  saved: []
  'image-failed': []
  'retry-image': []
  dirty: [value: boolean]
}>()

type Part = 'h' | 0 | 1 | 2 | 3
const CORNER_KEYS = ['tl', 'tr', 'br', 'bl'] as const
// 겹침 층 둘레 여백. 가장자리 손잡이가 잘리지 않게 하고, 누르는 칸 44px의 반지름과 같다.
const PAD = 22

const dlg = ref<HTMLDialogElement | null>(null)
const quoteSel = ref<HTMLSelectElement | null>(null)
const wrapEl = ref<HTMLElement | null>(null)
const overlayEl = ref<HTMLElement | null>(null)

const loading = ref(true)
const error = ref('')
const catalog = ref<CompositeCatalog | null>(null)
const quotes = ref<CompositeQuote[]>([])
const rows = ref<Composite[]>([])
const quoteId = ref<string | null>(null)
const placements = ref<Placement[]>([])
const selected = ref<string | null>(null)
const active = ref<{ key: string; part: Part } | null>(null)
const busy = ref(false)
const saveError = ref('')
const conflict = ref(false)
const announce = ref('')
const imgLoaded = ref(false)
const imgFailed = ref(false)
const box = ref({ width: 0, height: 0 })
const offset = ref({ x: 0, y: 0 })
// 보여 주기 모드: 편집 칸을 숨기고 사진과 미리 보기·열기만 남긴다
const showMode = ref(false)
const modeBtn = ref<HTMLButtonElement | null>(null)
// 문마다 지금 열림 값(0..1)과 가려는 상태(열기면 1). 저장하지 않는다.
const opens = ref<Record<string, number>>({})
const wants = ref<Record<string, 0 | 1>>({})
// 옵션 미리 보기: 그룹 id → 고른 옵션 id 목록. 없는 그룹은 견적대로. 저장하지 않는다.
const picks = ref<Record<string, string[]>>({})

const editable = computed(() => props.canWrite)
const currentQuote = computed(() => quotes.value.find((q) => q.id === quoteId.value) ?? null)
const dirty = computed(() => placements.value.some((p) => p.dirty))
watch(dirty, (v) => emit('dirty', v), { immediate: true })
watch(
  () => props.src,
  () => {
    imgLoaded.value = false
    imgFailed.value = false
  },
)

const rowsView = computed<DoorRow[]>(() => {
  const q = currentQuote.value
  const cat = catalog.value
  return q && cat ? doorRowsOf(q, placements.value, cat) : []
})
const unplacedDoors = computed(() => rowsView.value.filter((r) => r.status === 'unplaced'))

// 문 그림을 그릴 수 있는가: 사진이 불려 있고 표시 크기가 잡혔을 때
const drawReady = computed(
  () =>
    imgLoaded.value &&
    !imgFailed.value &&
    box.value.width > 0 &&
    box.value.height > 0 &&
    currentQuote.value !== null &&
    catalog.value !== null,
)

interface Drawn {
  key: string
  look: Look
  css: string
  w: number
  h: number
  corners: Quad
  handle: Point
  handleAt: Point
  selected: boolean
  name: string
}

// 배치한 문은 모두 그린다. 표시 픽셀은 사진의 표시 크기(box)로 계산한다.
const drawn = computed<Drawn[]>(() => {
  const q = currentQuote.value
  const cat = catalog.value
  if (!drawReady.value || q === null || cat === null) return []
  const sw = box.value.width
  const sh = box.value.height
  const out: Drawn[] = []
  for (const p of placements.value) {
    const base = lookFor(p, q, cat)
    if (base === null) continue
    // 고른 문만 미리 본 옵션을 얹는다(저장 값은 placements에 없다)
    const look = p.key === selected.value ? (previewLookFor(p, q, cat, picks.value) ?? base) : base
    const m = stageMatrix(p.corners, look.template, sw, sh)
    const size = DOOR_SIZE[look.template]
    out.push({
      key: p.key,
      look,
      css: toMatrix3d(m),
      w: size.w,
      h: size.h,
      corners: toPixels(p.corners, sw, sh),
      handle: handleOnScreen(m, look.template, p.handleAt),
      handleAt: p.handleAt,
      selected: p.key === selected.value,
      name: labelOf(p, q),
    })
  }
  return out
})
const selectedDrawn = computed(() => drawn.value.find((d) => d.selected) ?? null)

// 열기·닫기 대상: 고른 문, 문이 하나뿐이면 그 문
const openTarget = computed(() => selectedDrawn.value ?? (drawn.value.length === 1 ? drawn.value[0] : null))
const allWanted = computed(() => drawn.value.length > 0 && drawn.value.every((d) => wantOf(d.key) === 1))

// 미리 보기 대상: 고른 문의 견적 문과 상품 그룹
const previewDoor = computed(() => {
  const key = selected.value
  const p = key === null ? null : (placements.value.find((x) => x.key === key) ?? null)
  const q = currentQuote.value
  if (p === null || p.orphan || q === null) return null
  return q.doors[p.doorNo] ?? null
})
const previewList = computed(() => {
  const d = previewDoor.value
  const cat = catalog.value
  return d && cat ? previewGroups(cat, d.productId) : []
})

const stageStyle = computed(() => ({
  left: `${offset.value.x}px`,
  top: `${offset.value.y}px`,
  width: `${box.value.width}px`,
  height: `${box.value.height}px`,
}))

// 사진 표시 크기를 잡는다. 겹침 층 둘레 여백을 빼고 사진 비율로 가장 크게 맞춘다.
function measure(): void {
  const el = wrapEl.value
  if (el === null) return
  // 보여 주기에서는 겹침 층이 없어 여백을 두지 않고 사진을 가장 크게 한다
  const pad = showMode.value ? 0 : PAD
  const cw = Math.max(0, el.clientWidth - 2 * pad)
  const ch = Math.max(0, el.clientHeight - 2 * pad)
  const f = fitBox(props.photo.width, props.photo.height, cw, ch)
  box.value = f
  offset.value = { x: pad + (cw - f.width) / 2, y: pad + (ch - f.height) / 2 }
}

watch(showMode, () => void nextTick(measure))

let ro: ResizeObserver | null = null

async function load(): Promise<void> {
  // 저장·지우기 중에는 다시 읽지 않는다(사용자가 고친 값을 덮지 않게)
  if (busy.value) return
  loading.value = true
  error.value = ''
  try {
    const [cat, qs, rs] = await Promise.all([
      loadCatalog(),
      listCompositeQuotes(props.consultId),
      listComposites(props.photo.id),
    ])
    catalog.value = cat
    quotes.value = qs
    rows.value = rs
    const keep = quoteId.value !== null && qs.some((q) => q.id === quoteId.value)
    if (!keep) quoteId.value = defaultQuoteId(qs, props.signedQuoteId)
    rebuild()
  } catch (e) {
    error.value = photoErrorText(e)
  } finally {
    loading.value = false
  }
}

// 저장된 배치에서 화면 배치를 다시 만든다(고치던 값은 버린다)
function rebuild(): void {
  const q = currentQuote.value
  const cat = catalog.value
  placements.value = q && cat ? placementsOf(q, rows.value, cat) : []
  selected.value = null
  active.value = null
  conflict.value = false
  saveError.value = ''
  announce.value = ''
  resetAnimation()
  resetPreview()
}

function findP(key: string): Placement | null {
  return placements.value.find((p) => p.key === key) ?? null
}

function patch(key: string, change: Partial<Placement>): void {
  placements.value = placements.value.map((p) => (p.key === key ? { ...p, ...change } : p))
}

function select(key: string, part: Part): void {
  selected.value = key
  active.value = { key, part }
}

// 열림·닫힘: 문마다 열림 값을 rAF로 옮긴다. 같은 문을 다시 누르면 지금 값에서 출발한다.
interface Anim {
  from: number
  to: number
  start: number
}
const anims = new Map<string, Anim>()
let raf: number | null = null

function openOf(key: string): number {
  return opens.value[key] ?? 0
}
function wantOf(key: string): 0 | 1 {
  return wants.value[key] ?? 0
}
function isOpen(key: string): boolean {
  return openOf(key) > 0
}

function frame(now: number): void {
  raf = null
  const next = { ...opens.value }
  for (const [k, a] of anims) {
    const elapsed = now - a.start
    const done = elapsed >= TWEEN_MS
    next[k] = done ? a.to : tween(elapsed, a.from, a.to, false)
    if (done) anims.delete(k)
  }
  opens.value = next
  if (anims.size > 0) raf = requestAnimationFrame(frame)
}

// 저장으로 새 배치의 키가 바뀌면 열림 상태와 진행 중인 움직임을 새 키로 옮긴다(열린 문이 닫혀 보이지 않게)
function rekeyOpen(from: string, to: string): void {
  if (from === to) return
  const move = <T,>(rec: Record<string, T>): Record<string, T> => {
    if (!(from in rec)) return rec
    return { ...Object.fromEntries(Object.entries(rec).filter(([k]) => k !== from)), [to]: rec[from] }
  }
  const a = anims.get(from)
  if (a) {
    anims.delete(from)
    anims.set(to, a)
  }
  opens.value = move(opens.value)
  wants.value = move(wants.value)
}

function resetAnimation(): void {
  if (raf !== null) cancelAnimationFrame(raf)
  raf = null
  anims.clear()
  opens.value = {}
  wants.value = {}
}

function animateOpen(keys: string[], to: 0 | 1): void {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const now = performance.now()
  const nextWants = { ...wants.value }
  const nextOpens = { ...opens.value }
  for (const k of keys) {
    const from = openOf(k)
    nextWants[k] = to
    if (reduced || from === to) {
      anims.delete(k)
      nextOpens[k] = to
    } else {
      anims.set(k, { from, to, start: now })
    }
  }
  wants.value = nextWants
  opens.value = nextOpens
  if (anims.size > 0 && raf === null) raf = requestAnimationFrame(frame)
}

function toggleDoor(key: string): void {
  const to: 0 | 1 = wantOf(key) === 1 ? 0 : 1
  animateOpen([key], to)
  announce.value = to === 1 ? UI.composite.opened : UI.composite.closed
}

function toggleAll(): void {
  const to: 0 | 1 = allWanted.value ? 0 : 1
  animateOpen(
    drawn.value.map((d) => d.key),
    to,
  )
  announce.value = to === 1 ? UI.composite.opened : UI.composite.closed
}

// 옵션 미리 보기: 문을 바꾸거나 닫거나 견적을 바꾸면 고른 것을 버린다
function resetPreview(): void {
  picks.value = {}
}

function chooseDoor(key: string): void {
  if (key !== selected.value) resetPreview()
  select(key, 'h')
}

function hasPick(groupId: string): boolean {
  return Object.prototype.hasOwnProperty.call(picks.value, groupId)
}

// 그룹에서 지금 그려지는 선택: 미리 고른 것이 있으면 그것, 없으면 견적 선택
function effectiveIds(groupId: string): string[] {
  if (hasPick(groupId)) return picks.value[groupId]
  return previewDoor.value?.options[groupId] ?? []
}

// 한 칸(단일 선택): 빈 값은 견적대로 돌아간다
function pickOne(groupId: string, optionId: string): void {
  if (optionId === '') {
    picks.value = Object.fromEntries(Object.entries(picks.value).filter(([g]) => g !== groupId))
    return
  }
  picks.value = { ...picks.value, [groupId]: [optionId] }
}

// 견적대로 줄의 글: 견적이 고른 옵션이 있으면 그 이름을 붙인다(이름만, 가격 없음)
function keepLabel(groupId: string): string {
  const id = previewDoor.value?.options[groupId]?.[0]
  const name = id === undefined ? undefined : catalog.value?.options.find((o) => o.id === id)?.name
  return name ? UI.composite.previewKeepNamed(name) : UI.composite.previewKeep
}

function toggleMulti(groupId: string, optionId: string): void {
  const cur = effectiveIds(groupId)
  const nextIds = cur.includes(optionId) ? cur.filter((x) => x !== optionId) : [...cur, optionId]
  picks.value = { ...picks.value, [groupId]: nextIds }
}

// 보여 주기: 전환하면 전환 단추에 포커스를 둔다. Esc는 보여 주기이면 편집으로 먼저 돌아온다.
function setShowMode(on: boolean): void {
  showMode.value = on
  announce.value = on ? UI.composite.showOn : UI.composite.showOff
  void nextTick(() => modeBtn.value?.focus())
}

// 지금 보이는 문(미리 본 옵션·열림 상태 포함)을 사진에 얹어 보낸다. 견적이나 배치는 바꾸지 않는다
const sending = ref(false)
const sendError = ref('')
async function send(): Promise<void> {
  if (sending.value || props.src === undefined) return
  sending.value = true
  sendError.value = ''
  try {
    const doors = drawn.value.map((d) => ({
      corners: d.corners.map(([x, y]) => [x / box.value.width, y / box.value.height]) as Quad,
      look: d.look,
      open: openOf(d.key),
      handleAt: d.handleAt,
    }))
    await shareImage('munora-composite.jpg', await renderComposite(props.src, doors, UI.composite.disclaimer))
  } catch {
    sendError.value = UI.composite.sendFailed
  } finally {
    sending.value = false
  }
}

function onCancel(): void {
  if (showMode.value) {
    setShowMode(false)
    return
  }
  requestClose()
}

// 닫힌 뒤: 미리 보기와 열림 상태는 남기지 않는다(다시 열면 견적 모양이다)
function closed(): void {
  resetPreview()
  resetAnimation()
  emit('close')
}

// 모서리가 옮겨지지 않는 상태를 한 번만 알린다(같은 상태가 이어지면 다시 읽히지 않게)
let blocked = false
function refuse(): void {
  if (!blocked) announce.value = UI.composite.unmovable
  blocked = true
}
function accept(): void {
  blocked = false
}

const pct = (v: number): number => Math.round(v * 100)
const clamp01 = (n: number): number => Math.min(1, Math.max(0, n))

// 화면 이름: "{문 이름} 손잡이" 또는 "{문 이름} 왼위 모서리" 식
function nameOf(key: string, part: Part): string {
  const p = findP(key)
  const q = currentQuote.value
  const base = p !== null && q !== null ? labelOf(p, q) : ''
  return part === 'h' ? `${base} ${UI.composite.handleName}` : `${base} ${UI.composite.cornerNames[CORNER_KEYS[part]]}`
}

function announcePlacement(key: string, part: Part): void {
  const p = findP(key)
  if (p === null) return
  if (part === 'h') {
    announce.value = UI.composite.announceHandle(nameOf(key, 'h'), pct(p.handleAt[0]), pct(p.handleAt[1]))
    return
  }
  const c = p.corners[part]
  announce.value = UI.composite.announceCorner(nameOf(key, part), pct(c[0]), pct(c[1]))
}

// 표시 칸의 화면 좌표(겹침 층 기준). 끌기 시작점을 잡을 때 쓴다.
function overlayPoint(e: PointerEvent): Point {
  const r = overlayEl.value?.getBoundingClientRect()
  return r ? [e.clientX - r.left, e.clientY - r.top] : [0, 0]
}

// 화면 점으로 옮긴다. 모서리는 사진 기준, 손잡이는 문 기준. 꼬이는 모서리는 옮기지 않는다.
function moveTo(key: string, part: Part, pt: Point): void {
  // 저장 중에는 배치를 옮기지 않는다(저장이 쓴 값을 덮지 않게). 열린 문은 옮기지 않는다.
  if (busy.value || isOpen(key)) return
  const p = findP(key)
  const q = currentQuote.value
  const cat = catalog.value
  if (p === null || q === null || cat === null) return
  const sw = box.value.width
  const sh = box.value.height
  if (part === 'h') {
    const look = lookFor(p, q, cat)
    if (look === null) return
    const m = stageMatrix(p.corners, look.template, sw, sh)
    accept()
    patch(key, { handleAt: handleFromScreen(m, look.template, pt), dirty: true })
    return
  }
  const next = moveCorner(p.corners, part, [pt[0] / sw, pt[1] / sh])
  if (next === p.corners) {
    refuse()
    return
  }
  accept()
  if (sameCorner(next[part], p.corners[part])) return
  patch(key, { corners: next, dirty: true })
}

function sameCorner(a: Point, b: Point): boolean {
  return a[0] === b[0] && a[1] === b[1]
}

interface Drag {
  key: string
  part: Part
  grab: Point
  id: number
}
let drag: Drag | null = null

function onPointerDown(e: PointerEvent, key: string, part: Part): void {
  if (!editable.value || busy.value) return
  const el = e.currentTarget as HTMLElement
  el.setPointerCapture(e.pointerId)
  blocked = false
  select(key, part)
  const d = drawn.value.find((x) => x.key === key)
  const c: Point = d ? (part === 'h' ? d.handle : d.corners[part]) : [0, 0]
  const pt = overlayPoint(e)
  drag = { key, part, grab: [pt[0] - c[0], pt[1] - c[1]], id: e.pointerId }
}

function onPointerMove(e: PointerEvent): void {
  if (drag === null || e.pointerId !== drag.id) return
  const pt = overlayPoint(e)
  moveTo(drag.key, drag.part, [pt[0] - drag.grab[0], pt[1] - drag.grab[1]])
}

function onPointerUp(e: PointerEvent): void {
  if (drag === null || e.pointerId !== drag.id) return
  const d = drag
  drag = null
  announcePlacement(d.key, d.part)
}

function onLostCapture(): void {
  drag = null
}

// 방향키: 손잡이·모서리를 0.5%, Shift면 5% 옮긴다. 옮길 수 없으면 알린다.
function nudge(key: string, part: Part, dx: number, dy: number): void {
  if (busy.value || isOpen(key)) return
  const p = findP(key)
  if (p === null) return
  // 움직이지 않는 칸(모서리·손잡이가 이미 끝에 있음)은 조용히 넘긴다. 못 옮기는 꼬임만 알린다.
  if (part === 'h') {
    const next: Point = [clamp01(p.handleAt[0] + dx), clamp01(p.handleAt[1] + dy)]
    if (sameCorner(next, p.handleAt)) return
    patch(key, { handleAt: next, dirty: true })
    announcePlacement(key, part)
    return
  }
  const c = p.corners[part]
  const next = moveCorner(p.corners, part, [c[0] + dx, c[1] + dy])
  if (next === p.corners) {
    refuse()
    return
  }
  accept()
  if (sameCorner(next[part], c)) return
  patch(key, { corners: next, dirty: true })
  announcePlacement(key, part)
}

function onKey(e: KeyboardEvent, key: string, part: Part): void {
  const dirs: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }
  const dir = dirs[e.key]
  if (!dir) return
  e.preventDefault()
  if (!editable.value || busy.value) return
  const step = e.shiftKey ? 0.05 : 0.005
  nudge(key, part, dir[0] * step, dir[1] * step)
}

// 끌지 않고 옮기기(방향 버튼 4개): 고른 손잡이·모서리를 방향키와 같은 함수로 옮긴다.
function moveActive(dx: number, dy: number): void {
  const a = active.value
  if (a === null || !editable.value || busy.value || isOpen(a.key)) return
  nudge(a.key, a.part, dx * 0.005, dy * 0.005)
}

function placeNew(doorNo: number): void {
  const q = currentQuote.value
  const cat = catalog.value
  if (!editable.value || busy.value || q === null || cat === null) return
  const p = newPlacement(q, doorNo, cat, props.photo)
  if (p === null) return
  placements.value = [...placements.value, p]
  resetPreview()
  select(p.key, 'h')
}

// 짝 없는 배치를 배치 안 한 문에 연결한다
function onLink(key: string, e: Event): void {
  const value = (e.target as HTMLSelectElement).value
  // 저장 중에 연결하면 저장이 쓴 배치 값으로 되돌아가므로 막는다
  if (value === '' || !editable.value || busy.value) return
  patch(key, { doorNo: Number(value), orphan: false, dirty: true })
  resetPreview()
  select(key, 'h')
}

async function removePlacement(key: string): Promise<void> {
  const p = findP(key)
  if (p === null || !editable.value || busy.value) return
  if (!window.confirm(UI.composite.confirmRemove)) return
  if (selected.value === key) {
    selected.value = null
    active.value = null
    resetPreview()
  }
  if (p.saved === null) {
    placements.value = placements.value.filter((x) => x.key !== key)
    return
  }
  busy.value = true
  saveError.value = ''
  const savedId = p.saved.id
  try {
    await deleteComposite(savedId)
    rows.value = await listComposites(props.photo.id)
    placements.value = refreshVersions(
      placements.value.filter((x) => x.key !== key),
      rows.value,
    )
    emit('saved')
  } catch (e) {
    saveError.value = photoErrorText(e)
    // 실패하면 목록을 다시 읽는다. 이미 없는 행이면 배치도 뺀다.
    try {
      rows.value = await listComposites(props.photo.id)
      if (!rows.value.some((c) => c.id === savedId)) {
        placements.value = placements.value.filter((x) => x.key !== key)
        saveError.value = UI.composite.gone
      }
      placements.value = refreshVersions(placements.value, rows.value)
    } catch {
      // 다시 읽기도 실패하면 처음 오류 문구를 둔다
    }
  } finally {
    busy.value = false
  }
}

// 저장할 것만 쓴다: 고칠 배치는 저장, 새 배치는 넣고 나서 새로 생긴 행을 찾아 붙인다.
// 충돌이면 쓰기를 멈추고 편집 값을 남긴다. 어느 경우든 마지막에 목록을 다시 읽는다.
async function save(): Promise<void> {
  const q = currentQuote.value
  const cat = catalog.value
  if (q === null || cat === null || busy.value || !editable.value) return
  const { updates, inserts } = pendingWrites(placements.value)
  if (updates.length + inserts.length === 0) return
  busy.value = true
  saveError.value = ''
  conflict.value = false
  let wrote = false
  try {
    // 고칠 배치: 결과의 새 버전을 바로 화면 값에 넣는다(뒤의 다시 읽기가 실패해도 다음 저장이 충돌하지 않게)
    for (const p of updates) {
      const draft = draftOf(p, props.photo.id, q, cat)
      const r = await saveComposite(draft)
      if (r.result === 'conflict') {
        conflict.value = true
        break
      }
      wrote = true
      patch(p.key, { dirty: false, saved: savedOf(draft, r) })
    }
    // 새 배치 전에 다시 읽어, 다른 사람이 같은 견적의 같은 문에 먼저 넣었는지 본다(중복 행을 만들지 않게). 있으면 충돌로 두고 넣기를 멈춘다.
    if (!conflict.value && inserts.length > 0) {
      const fresh = await listComposites(props.photo.id)
      rows.value = fresh
      if (inserts.some((p) => alreadyPlaced(fresh, q, cat, p))) conflict.value = true
    }
    // 새 배치: 넣은 행의 id를 결과로 받는다. 실패하면 새 배치인 채로 남는다(추측해서 붙이지 않는다).
    if (!conflict.value) {
      for (const p of inserts) {
        const draft = draftOf(p, props.photo.id, q, cat)
        const r = await saveComposite(draft)
        wrote = true
        patch(p.key, { key: r.result === 'ok' ? r.id : p.key, dirty: false, saved: r.result === 'ok' ? savedOf(draft, r) : p.saved })
        if (r.result === 'ok') rekeyOpen(p.key, r.id)
        if (selected.value === p.key && r.result === 'ok') select(r.id, active.value?.part ?? 'h')
      }
    }
  } catch (e) {
    saveError.value = photoErrorText(e)
  }
  try {
    rows.value = await listComposites(props.photo.id)
    placements.value = refreshVersions(placements.value, rows.value)
    // 실패했으면 견적 목록도 다시 읽는다(지워진 견적이 선택에서 사라지게)
    if (saveError.value !== '') await reloadQuotes()
  } catch (e) {
    saveError.value = saveError.value || photoErrorText(e)
  }
  busy.value = false
  if (wrote) {
    announce.value = saveError.value ? '' : UI.composite.saved
    emit('saved')
  }
}

// 견적 목록만 다시 읽는다. 고르던 견적이 사라졌으면 기본 견적으로 바꾸고 그 견적의 배치를 만든다.
async function reloadQuotes(): Promise<void> {
  const qs = await listCompositeQuotes(props.consultId)
  quotes.value = qs
  if (quoteId.value !== null && qs.some((q) => q.id === quoteId.value)) return
  quoteId.value = defaultQuoteId(qs, props.signedQuoteId)
  const q = currentQuote.value
  const cat = catalog.value
  placements.value = q && cat ? placementsOf(q, rows.value, cat) : []
  selected.value = null
  active.value = null
}

// 다시 불러오기: 저장하지 않은 편집이 있으면 먼저 묻는다
function reloadAll(): void {
  if (busy.value) return
  if (dirty.value && !window.confirm(UI.composite.confirmReload)) return
  void load()
}

function chooseQuote(e: Event): void {
  const target = e.target as HTMLSelectElement
  const next = target.value
  if (next === quoteId.value) return
  // 저장 중에는 견적을 바꾸지 않는다(화면 기준이 바뀌지 않게)
  if (busy.value) {
    target.value = quoteId.value ?? ''
    return
  }
  if (dirty.value && !window.confirm(UI.composite.confirmQuote)) {
    target.value = quoteId.value ?? ''
    return
  }
  quoteId.value = next
  rebuild()
}

function requestClose(): void {
  if (dirty.value && !window.confirm(UI.composite.confirmClose)) return
  dlg.value?.close()
}

function statusText(s: DoorRow['status']): string {
  switch (s) {
    case 'placed':
      return UI.composite.statusPlaced
    case 'unplaced':
      return UI.composite.statusUnplaced
    case 'stale':
      return UI.composite.statusStale
    case 'nolook':
      return UI.composite.statusNoLook
  }
}

function onImgError(): void {
  imgFailed.value = true
  emit('image-failed')
}

// 사진 주소를 다시 받는다(사진 주소 실패 또는 그림 오류 뒤)
function retryImage(): void {
  imgFailed.value = false
  emit('retry-image')
}

onMounted(() => {
  dlg.value?.showModal()
  if (wrapEl.value) {
    ro = new ResizeObserver(measure)
    ro.observe(wrapEl.value)
  }
  measure()
  // 견적 선택은 읽기가 끝나야 그려진다. 그 뒤에 처음 포커스를 준다.
  void load().then(() => nextTick(() => quoteSel.value?.focus()))
})

onUnmounted(() => {
  ro?.disconnect()
  ro = null
  resetAnimation()
})
</script>

<template>
  <dialog
    ref="dlg"
    class="composite"
    aria-labelledby="composite-title"
    @cancel.prevent="onCancel"
    @keydown.esc.prevent="onCancel"
    @close="closed"
  >
    <div class="shell">
      <header class="head">
        <button
          type="button"
          class="btn"
          @click="requestClose"
        >
          {{ UI.composite.close }}
        </button>
        <h2
          id="composite-title"
          class="title"
        >
          {{ UI.composite.title }}
        </h2>
        <button
          ref="modeBtn"
          type="button"
          class="btn"
          @click="setShowMode(!showMode)"
        >
          {{ showMode ? UI.composite.showExit : UI.composite.showToggle }}
        </button>
        <button
          v-if="editable && !showMode"
          type="button"
          class="btn primary"
          :disabled="busy || !dirty"
          :aria-busy="busy"
          @click="save"
        >
          {{ busy ? UI.composite.saving : UI.composite.save }}
        </button>
      </header>

      <p
        class="status"
        role="status"
        aria-live="polite"
      >
        {{ announce }}
      </p>
      <div class="notice-row">
        <p class="disclaimer">
          {{ UI.composite.disclaimer }}
        </p>
        <button
          type="button"
          class="btn send"
          :disabled="sending || !imgLoaded || drawn.length === 0"
          :aria-busy="sending"
          @click="send"
        >
          {{ sending ? UI.composite.sending : UI.composite.send }}
        </button>
      </div>
      <p
        v-if="sendError"
        role="alert"
        class="alert"
      >
        {{ sendError }}
      </p>
      <div
        v-if="conflict"
        class="alert-row"
      >
        <p
          role="alert"
          class="alert"
        >
          {{ UI.composite.conflict }}
        </p>
        <button
          type="button"
          class="btn"
          :disabled="busy"
          @click="reloadAll"
        >
          {{ UI.composite.reload }}
        </button>
      </div>
      <p
        v-else-if="saveError"
        role="alert"
        class="alert"
      >
        {{ saveError }}
      </p>
      <p
        v-if="!editable"
        role="status"
        class="status"
      >
        {{ UI.composite.readOnly }}
      </p>

      <div class="body">
        <div
          ref="wrapEl"
          class="stage-wrap"
          :class="{ show: showMode }"
        >
          <div
            v-if="box.width > 0"
            class="stage"
            :style="stageStyle"
          >
            <img
              v-if="src && !imgFailed"
              :src="src"
              :alt="label"
              draggable="false"
              @load="imgLoaded = true"
              @error="onImgError"
            >
            <div
              v-else-if="imgFailed || broken"
              class="image-error"
            >
              <p class="notice">
                {{ UI.composite.imageFailed }}
              </p>
              <button
                type="button"
                class="btn"
                @click="retryImage"
              >
                {{ UI.composite.reload }}
              </button>
            </div>
            <p
              v-else
              class="notice"
            >
              {{ UI.composite.loading }}
            </p>
            <div
              v-for="d in drawn"
              :key="d.key"
              class="door"
              :style="{ width: `${d.w}px`, height: `${d.h}px`, transform: d.css }"
            >
              <DoorDrawing
                :look="d.look"
                :open="openOf(d.key)"
                :handle-at="d.handleAt"
              />
            </div>
          </div>
          <div
            v-if="editable && drawReady && !showMode"
            ref="overlayEl"
            class="overlay"
            :style="stageStyle"
          >
            <!-- 열린 문은 모서리·손잡이를 보이지 않게 한다(옮기지 않는다) -->
            <template v-if="selectedDrawn && !isOpen(selectedDrawn.key)">
              <button
                v-for="(c, i) in selectedDrawn.corners"
                :key="`c${i}`"
                type="button"
                class="pt"
                :style="{ left: `${c[0] - PAD}px`, top: `${c[1] - PAD}px` }"
                :aria-label="nameOf(selectedDrawn.key, i as 0 | 1 | 2 | 3)"
                @pointerdown="onPointerDown($event, selectedDrawn.key, i as 0 | 1 | 2 | 3)"
                @pointermove="onPointerMove"
                @pointerup="onPointerUp"
                @lostpointercapture="onLostCapture"
                @keydown="onKey($event, selectedDrawn.key, i as 0 | 1 | 2 | 3)"
                @focus="select(selectedDrawn.key, i as 0 | 1 | 2 | 3)"
              >
                <span class="dot" />
              </button>
              <button
                type="button"
                class="pt handle"
                :style="{ left: `${selectedDrawn.handle[0] - PAD}px`, top: `${selectedDrawn.handle[1] - PAD}px` }"
                :aria-label="nameOf(selectedDrawn.key, 'h')"
                @pointerdown="onPointerDown($event, selectedDrawn.key, 'h')"
                @pointermove="onPointerMove"
                @pointerup="onPointerUp"
                @lostpointercapture="onLostCapture"
                @keydown="onKey($event, selectedDrawn.key, 'h')"
                @focus="select(selectedDrawn.key, 'h')"
              >
                <span class="dot handle-dot" />
              </button>
            </template>
          </div>
        </div>

        <aside
          class="panel"
          :class="{ compact: showMode }"
        >
          <p
            v-if="loading"
            class="notice"
          >
            {{ UI.composite.loading }}
          </p>
          <p
            v-else-if="error"
            role="alert"
            class="alert"
          >
            {{ error || UI.composite.loadFailed }}
          </p>
          <template v-else>
            <p
              v-if="quotes.length === 0"
              class="notice"
            >
              {{ UI.composite.needQuote }}
            </p>
            <template v-else>
              <label
                v-if="!showMode"
                class="field"
              >
                <span>{{ UI.composite.quoteLabel }}</span>
                <select
                  ref="quoteSel"
                  :value="quoteId"
                  class="input"
                  :disabled="busy"
                  @change="chooseQuote"
                >
                  <option
                    v-for="q in quotes"
                    :key="q.id"
                    :value="q.id"
                  >
                    {{ q.quoteNo }}
                  </option>
                </select>
              </label>
              <p
                v-if="rowsView.length === 0 && !showMode"
                class="notice"
              >
                {{ UI.composite.needQuote }}
              </p>
              <template v-if="!showMode">
                <h3 class="heading">
                  {{ UI.composite.doorsHeading }}
                </h3>
                <ul class="rows">
                  <li
                    v-for="row in rowsView"
                    :key="row.key"
                    class="row"
                  >
                    <span class="row-name">{{ row.label }}</span>
                    <span
                      class="row-status"
                      :data-status="row.status"
                    >{{ statusText(row.status) }}</span>
                    <div class="row-actions">
                      <button
                        v-if="row.placement"
                        type="button"
                        class="btn small"
                        :aria-label="UI.composite.selectLabel(row.label)"
                        :aria-pressed="selected === row.placement.key"
                        @click="chooseDoor(row.placement.key)"
                      >
                        {{ UI.composite.select }}
                      </button>
                      <button
                        v-if="row.status === 'unplaced' && editable"
                        type="button"
                        class="btn small"
                        :aria-label="UI.composite.placeLabel(row.label)"
                        @click="placeNew(row.doorNo)"
                      >
                        {{ UI.composite.place }}
                      </button>
                      <button
                        v-if="row.placement && editable"
                        type="button"
                        class="btn small danger"
                        :aria-label="UI.composite.removeLabel(row.label)"
                        @click="removePlacement(row.placement.key)"
                      >
                        {{ UI.composite.remove }}
                      </button>
                      <p
                        v-if="row.placement && row.placement.orphan && editable && unplacedDoors.length === 0"
                        class="notice"
                      >
                        {{ UI.composite.linkNone }}
                      </p>
                      <select
                        v-if="row.placement && row.placement.orphan && editable && unplacedDoors.length > 0"
                        class="input"
                        :disabled="busy"
                        :aria-label="UI.composite.link"
                        @change="onLink(row.placement.key, $event)"
                      >
                        <option value="">
                          {{ UI.composite.link }}
                        </option>
                        <option
                          v-for="u in unplacedDoors"
                          :key="u.key"
                          :value="u.doorNo"
                          :aria-label="UI.composite.linkChoose(u.label)"
                        >
                          {{ u.label }}
                        </option>
                      </select>
                    </div>
                  </li>
                </ul>
              </template>

              <div
                v-if="openTarget || drawn.length >= 2"
                class="open-row"
              >
                <button
                  v-if="openTarget"
                  type="button"
                  class="btn"
                  :aria-label="wantOf(openTarget.key) === 1 ? UI.composite.doorCloseLabel(openTarget.name) : UI.composite.doorOpenLabel(openTarget.name)"
                  @click="toggleDoor(openTarget.key)"
                >
                  {{ wantOf(openTarget.key) === 1 ? UI.composite.doorClose : UI.composite.doorOpen }}
                </button>
                <button
                  v-if="drawn.length >= 2"
                  type="button"
                  class="btn"
                  @click="toggleAll"
                >
                  {{ allWanted ? UI.composite.closeAll : UI.composite.openAll }}
                </button>
              </div>

              <section
                v-if="selectedDrawn && previewList.length > 0"
                class="preview"
              >
                <h3 class="heading">
                  {{ UI.composite.previewHeading }}
                </h3>
                <p class="notice">
                  {{ UI.composite.previewNote }}
                </p>
                <fieldset
                  v-for="pg in previewList"
                  :key="pg.group.id"
                  class="group"
                >
                  <legend>{{ pg.group.name }}</legend>
                  <div class="opts">
                    <template v-if="pg.group.select === 'single'">
                      <label class="opt">
                        <input
                          type="radio"
                          :name="`pv-${pg.group.id}`"
                          :checked="!hasPick(pg.group.id)"
                          @change="pickOne(pg.group.id, '')"
                        >
                        <span>{{ keepLabel(pg.group.id) }}</span>
                      </label>
                      <label
                        v-for="o in pg.options"
                        :key="o.id"
                        class="opt"
                      >
                        <input
                          type="radio"
                          :name="`pv-${pg.group.id}`"
                          :checked="hasPick(pg.group.id) && effectiveIds(pg.group.id).includes(o.id)"
                          @change="pickOne(pg.group.id, o.id)"
                        >
                        <span>{{ o.name }}</span>
                      </label>
                    </template>
                    <template v-else>
                      <label
                        v-for="o in pg.options"
                        :key="o.id"
                        class="opt"
                      >
                        <input
                          type="checkbox"
                          :checked="effectiveIds(pg.group.id).includes(o.id)"
                          @change="toggleMulti(pg.group.id, o.id)"
                        >
                        <span>{{ o.name }}</span>
                      </label>
                    </template>
                  </div>
                </fieldset>
                <button
                  v-if="Object.keys(picks).length > 0"
                  type="button"
                  class="btn"
                  @click="resetPreview"
                >
                  {{ UI.composite.previewReset }}
                </button>
              </section>
              <p
                v-else-if="selectedDrawn"
                class="notice"
              >
                {{ UI.composite.previewNone }}
              </p>
              <p
                v-else
                class="notice"
              >
                {{ UI.composite.noDoor }}
              </p>

              <div
                v-if="editable && !showMode"
                class="pad"
                role="group"
                :aria-label="UI.composite.padLabel"
              >
                <button
                  type="button"
                  class="btn pad-btn up"
                  :disabled="!active || isOpen(active.key)"
                  :aria-label="UI.composite.moveUp"
                  @click="moveActive(0, -1)"
                >
                  ↑
                </button>
                <button
                  type="button"
                  class="btn pad-btn left"
                  :disabled="!active || isOpen(active.key)"
                  :aria-label="UI.composite.moveLeft"
                  @click="moveActive(-1, 0)"
                >
                  ←
                </button>
                <button
                  type="button"
                  class="btn pad-btn right"
                  :disabled="!active || isOpen(active.key)"
                  :aria-label="UI.composite.moveRight"
                  @click="moveActive(1, 0)"
                >
                  →
                </button>
                <button
                  type="button"
                  class="btn pad-btn down"
                  :disabled="!active || isOpen(active.key)"
                  :aria-label="UI.composite.moveDown"
                  @click="moveActive(0, 1)"
                >
                  ↓
                </button>
              </div>
            </template>
          </template>
        </aside>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.composite {
  box-sizing: border-box;
  width: 100vw;
  max-width: 100vw;
  height: 100dvh;
  max-height: 100dvh;
  margin: 0;
  padding: 0;
  border: 0;
  color: var(--ink);
  background: var(--card);
  overscroll-behavior: contain;
}

.composite::backdrop {
  background: rgb(59 43 33 / 0.6);
  overflow: hidden;
  overscroll-behavior: contain;
}

@media (min-width: 768px) {
  .composite {
    width: min(1100px, calc(100vw - 32px));
    max-width: min(1100px, calc(100vw - 32px));
    height: min(900px, calc(100dvh - 32px));
    max-height: calc(100dvh - 32px);
    margin: auto;
    border: 1px solid var(--edge);
    border-radius: 20px;
  }
}

.shell {
  display: flex;
  flex-direction: column;
  box-sizing: border-box;
  height: 100%;
  padding: 12px;
  gap: 8px;
}

.head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.head .btn {
  flex: none;
  width: auto;
}

.title {
  flex: 1 1 auto;
  margin: 0;
  font-size: 16px;
  line-height: 1.3;
  text-align: center;
}

.status {
  min-height: 1.3em;
  margin: 0;
  color: var(--mut);
  font-size: 14px;
}

.alert-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.alert {
  margin: 0;
  color: var(--bad);
}

.notice-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.notice-row .send {
  flex: none;
  width: auto;
}

.body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 12px;
  min-height: 0;
  overflow: auto;
}

.stage-wrap {
  position: relative;
  flex: 1 1 320px;
  min-height: 320px;
  padding: 22px;
  box-sizing: border-box;
}

.stage,
.overlay {
  position: absolute;
  box-sizing: border-box;
}

.stage {
  overflow: hidden;
  background: var(--line);
}

.stage img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: fill;
  user-select: none;
  -webkit-user-select: none;
}

.door {
  position: absolute;
  top: 0;
  left: 0;
  transform-origin: 0 0;
  pointer-events: none;
}

.overlay {
  pointer-events: none;
}

.pt {
  position: absolute;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: 44px;
  height: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  pointer-events: auto;
  cursor: grab;
}

.pt:focus-visible {
  outline: 3px solid var(--main);
  outline-offset: 2px;
  border-radius: 50%;
}

.pt:active {
  cursor: grabbing;
}

.dot {
  display: block;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: var(--card);
  border: 1px solid var(--main);
  box-shadow: 0 0 0 2px var(--main), 0 1px 3px rgb(0 0 0 / 0.35);
  transition: transform 120ms ease-out;
}

.pt:active .dot {
  transform: scale(1.15);
}

.handle-dot {
  border-radius: 4px;
}

.panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  flex: 0 0 auto;
}

@media (min-width: 768px) {
  .body {
    flex-direction: row;
    overflow: hidden;
  }
  .stage-wrap {
    flex: 1 1 auto;
    min-height: 0;
  }
  .panel {
    width: 300px;
    overflow: auto;
  }
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.input {
  box-sizing: border-box;
  min-height: 44px;
  padding: 0 8px;
  font: inherit;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
}

.heading {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

.notice {
  margin: 0;
  color: var(--mut);
}

.disclaimer {
  margin: 0;
  color: var(--mut);
  font-size: 14px;
}

.open-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.preview {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.group {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.group legend {
  padding: 0;
  font-weight: 600;
}

.opt {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  cursor: pointer;
}

.opt input {
  width: 20px;
  height: 20px;
  margin: 0;
}

/* 보여 주기: 사진이 우선이다. 폰에서는 화면의 큰 부분을 사진에 주고, 조작부는 아래에서 스크롤한다 */
.stage-wrap.show {
  flex: 0 0 auto;
  height: 62dvh;
  min-height: 240px;
  padding: 0;
}

@media (min-width: 768px) {
  .stage-wrap.show {
    flex: 1 1 auto;
    height: auto;
    min-height: 0;
  }
}

/* 보여 주기의 미리 보기·열기/닫기는 작게: 간격을 줄이고 옵션은 줄바꿈으로 나란히 둔다(칸은 44px 유지) */
.compact {
  gap: 8px;
}

.compact .preview {
  gap: 6px;
}

.compact .group {
  gap: 2px;
}

.compact .opts {
  flex-direction: row;
  flex-wrap: wrap;
  gap: 0 12px;
}

.opts {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

@media (prefers-reduced-motion: reduce) {
  .dot {
    transition: none;
  }
}

.rows {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 8px;
}

.row-name {
  font-weight: 600;
}

.row-status {
  color: var(--mut);
  font-size: 14px;
}

.row-status[data-status='stale'] {
  color: var(--bad);
}

.row-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  width: 100%;
}

.btn {
  box-sizing: border-box;
  min-width: 44px;
  min-height: 44px;
  margin-top: 0;
  padding: 0 12px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.btn.small {
  min-height: 44px;
}

.btn.primary {
  border-color: var(--main);
  background: var(--main);
  color: #fff;
}

.btn.danger {
  color: var(--bad);
  border-color: var(--bad);
}

.btn[aria-pressed='true'] {
  border-color: var(--main);
  box-shadow: inset 0 0 0 1px var(--main);
}

.btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.btn:focus-visible,
.input:focus-visible {
  outline: 3px solid var(--main);
  outline-offset: 2px;
}

.pad {
  display: grid;
  grid-template-columns: repeat(3, 44px);
  grid-template-rows: repeat(2, 44px);
  gap: 4px;
  justify-content: start;
}

.pad-btn {
  padding: 0;
}

.pad-btn.up {
  grid-column: 2;
  grid-row: 1;
}

.pad-btn.left {
  grid-column: 1;
  grid-row: 2;
}

.pad-btn.right {
  grid-column: 3;
  grid-row: 2;
}

.pad-btn.down {
  grid-column: 2;
  grid-row: 2;
}
</style>
