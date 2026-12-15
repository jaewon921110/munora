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
  refreshVersions,
  savedOf,
  stageMatrix,
  toPixels,
  type DoorRow,
  type Placement,
} from '../../lib/compositeEdit'
import type { CompositeCatalog, Look } from '../../lib/doorLook'
import { DOOR_SIZE } from '../../lib/doorShape'
import { toMatrix3d, type Point, type Quad } from '../../lib/perspective'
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
  consultId: string
  signedQuoteId: string | null
  canWrite: boolean
}>()
const emit = defineEmits<{
  close: []
  saved: []
  'image-failed': []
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
    const look = lookFor(p, q, cat)
    if (look === null) continue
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
  const cw = Math.max(0, el.clientWidth - 2 * PAD)
  const ch = Math.max(0, el.clientHeight - 2 * PAD)
  const f = fitBox(props.photo.width, props.photo.height, cw, ch)
  box.value = f
  offset.value = { x: PAD + (cw - f.width) / 2, y: PAD + (ch - f.height) / 2 }
}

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
  // 저장 중에는 배치를 옮기지 않는다(저장이 쓴 값을 덮지 않게)
  if (busy.value) return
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
  if (busy.value) return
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
  if (a === null || !editable.value || busy.value) return
  nudge(a.key, a.part, dx * 0.005, dy * 0.005)
}

function placeNew(doorNo: number): void {
  const q = currentQuote.value
  const cat = catalog.value
  if (!editable.value || busy.value || q === null || cat === null) return
  const p = newPlacement(q, doorNo, cat, props.photo)
  if (p === null) return
  placements.value = [...placements.value, p]
  select(p.key, 'h')
}

// 짝 없는 배치를 배치 안 한 문에 연결한다
function onLink(key: string, e: Event): void {
  const value = (e.target as HTMLSelectElement).value
  // 저장 중에 연결하면 저장이 쓴 배치 값으로 되돌아가므로 막는다
  if (value === '' || !editable.value || busy.value) return
  patch(key, { doorNo: Number(value), orphan: false, dirty: true })
  select(key, 'h')
}

async function removePlacement(key: string): Promise<void> {
  const p = findP(key)
  if (p === null || !editable.value || busy.value) return
  if (!window.confirm(UI.composite.confirmRemove)) return
  if (selected.value === key) {
    selected.value = null
    active.value = null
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
    // 새 배치: 넣은 행의 id를 결과로 받는다. 실패하면 새 배치인 채로 남는다(추측해서 붙이지 않는다).
    if (!conflict.value) {
      for (const p of inserts) {
        const draft = draftOf(p, props.photo.id, q, cat)
        const r = await saveComposite(draft)
        wrote = true
        patch(p.key, { key: r.result === 'ok' ? r.id : p.key, dirty: false, saved: r.result === 'ok' ? savedOf(draft, r) : p.saved })
        if (selected.value === p.key && r.result === 'ok') select(r.id, active.value?.part ?? 'h')
      }
    }
  } catch (e) {
    saveError.value = photoErrorText(e)
  }
  try {
    rows.value = await listComposites(props.photo.id)
    placements.value = refreshVersions(placements.value, rows.value)
  } catch (e) {
    saveError.value = saveError.value || photoErrorText(e)
  }
  busy.value = false
  if (wrote) {
    announce.value = saveError.value ? '' : UI.composite.saved
    emit('saved')
  }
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
})
</script>

<template>
  <dialog
    ref="dlg"
    class="composite"
    aria-labelledby="composite-title"
    @cancel.prevent="requestClose"
    @close="emit('close')"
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
          v-if="editable"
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
          @click="load"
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

      <div class="body">
        <div
          ref="wrapEl"
          class="stage-wrap"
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
            <p
              v-else-if="imgFailed"
              class="notice"
            >
              {{ UI.composite.imageFailed }}
            </p>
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
                :open="0"
                :handle-at="d.handleAt"
              />
            </div>
          </div>
          <div
            v-if="editable && drawReady"
            ref="overlayEl"
            class="overlay"
            :style="stageStyle"
          >
            <template v-if="selectedDrawn">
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

        <aside class="panel">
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
              <label class="field">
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
                v-if="!editable"
                class="notice"
              >
                {{ UI.composite.readOnly }}
              </p>
              <p
                v-if="rowsView.length === 0"
                class="notice"
              >
                {{ UI.composite.needQuote }}
              </p>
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
                      @click="select(row.placement.key, 'h')"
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

              <div
                v-if="editable"
                class="pad"
                role="group"
                :aria-label="UI.composite.padLabel"
              >
                <button
                  type="button"
                  class="btn pad-btn up"
                  :disabled="!active"
                  :aria-label="UI.composite.moveUp"
                  @click="moveActive(0, -1)"
                >
                  ↑
                </button>
                <button
                  type="button"
                  class="btn pad-btn left"
                  :disabled="!active"
                  :aria-label="UI.composite.moveLeft"
                  @click="moveActive(-1, 0)"
                >
                  ←
                </button>
                <button
                  type="button"
                  class="btn pad-btn right"
                  :disabled="!active"
                  :aria-label="UI.composite.moveRight"
                  @click="moveActive(1, 0)"
                >
                  →
                </button>
                <button
                  type="button"
                  class="btn pad-btn down"
                  :disabled="!active"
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
  color: #101c2e;
  background: #fff;
  overscroll-behavior: contain;
}

.composite::backdrop {
  background: rgb(16 28 46 / 0.6);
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
    border: 1px solid #6b7280;
    border-radius: 16px;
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
  color: #4a5568;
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
  color: #b42318;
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
  background: #e5e7eb;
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
  outline: 3px solid #7d6451;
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
  background: #fff;
  border: 1px solid #101c2e;
  box-shadow: 0 0 0 2px #7d6451, 0 1px 3px rgb(0 0 0 / 0.35);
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
  border: 1px solid #6b7280;
  border-radius: 10px;
  color: #101c2e;
  background: #fff;
}

.heading {
  margin: 0;
  font-size: 15px;
  font-weight: 600;
}

.notice {
  margin: 0;
  color: #4a5568;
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
  color: #4a5568;
  font-size: 14px;
}

.row-status[data-status='stale'] {
  color: #b42318;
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
  border: 1px solid #6b7280;
  border-radius: 10px;
  color: #101c2e;
  background: #fff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.btn.small {
  min-height: 44px;
}

.btn.primary {
  border-color: #101c2e;
  background: #101c2e;
  color: #fff;
}

.btn.danger {
  color: #b42318;
  border-color: #b42318;
}

.btn[aria-pressed='true'] {
  border-color: #7d6451;
  box-shadow: inset 0 0 0 1px #7d6451;
}

.btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.btn:focus-visible,
.input:focus-visible {
  outline: 3px solid #7d6451;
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
