<script setup lang="ts">
import { QUOTE_LIMITS, type DoorInput } from '@munora/pricing'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, onBeforeRouteLeave, onBeforeRouteUpdate, useRoute } from 'vue-router'
import DoorCard from '../components/quote/DoorCard.vue'
import PickSheet, { type SheetItem } from '../components/quote/PickSheet.vue'
import { fitDoor, newDoor, removeDoor, restoreDoor } from '../lib/quote'
import { ERROR_MESSAGES, UI } from '../messages'
import { useQuoteEditor } from '../stores/quoteEditor'
import { useSession } from '../stores/session'

const MAX_DOORS = QUOTE_LIMITS.maxDoors
const UNDO_MS = 8000

const route = useRoute()
const store = useQuoteEditor()
const session = useSession()
const quoteId = computed(() => String(route.params.id))

// 지금 화면에 보이는 견적이 이 주소의 견적인가. 저장소는 하나라서 이전 견적이 남아 있을 수 있다.
const ready = computed(() => store.quote !== null && store.quote.id === quoteId.value && store.doc !== null)
// 지금 화면이 보여 줄 견적 머리 정보. 다른 견적을 읽는 중이면 null(이전 견적을 보이지 않는다).
const current = computed(() => (store.quote !== null && store.quote.id === quoteId.value ? store.quote : null))
// 입력을 잠그는 조건. change()도 같은 조건에서 버린다.
const locked = computed(() => store.loading || store.repricing || store.readonly || store.state === 'conflict')

// 잠긴 이유 한 줄. 견적·상담·업체 정보가 모두 있을 때만 보인다.
const reason = computed(() => {
  const q = current.value
  const c = store.consult
  const m = session.membership
  if (!store.readonly || q === null || c === null || m === null) return null
  if (q.status !== 'draft') return UI.quote.readonly.signed
  if (m.suspended) return UI.quote.readonly.suspended
  if (c.status === 'closed') return UI.quote.readonly.closed
  return UI.quote.readonly.noPermission
})

const backTo = computed(() =>
  current.value !== null ? { name: 'consult', params: { id: current.value.consultId } } : { name: 'consults' },
)

// 저장 상태 글자(상단 바 한 곳). 대기 중인 저장은 '저장 중'으로 본다.
function hhmm(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const statusText = computed(() => {
  switch (store.state) {
    case 'saving':
    case 'dirty':
      return UI.quote.status.saving
    case 'conflict':
      return UI.quote.status.conflict
    case 'saved':
      return store.savedAt === null ? UI.quote.status.saved : UI.quote.status.savedAt(hhmm(store.savedAt))
    default:
      return UI.quote.status.failed
  }
})

// 편집: 문 하나를 바꾼다. 다음 편집이 있으면 삭제 되돌리기 기록을 버린다.
const undo = ref<{ door: DoorInput; index: number } | null>(null)
let undoTimer: ReturnType<typeof setTimeout> | null = null
function dropUndo(): void {
  if (undoTimer !== null) clearTimeout(undoTimer)
  undoTimer = null
  undo.value = null
}
function setUndo(u: { door: DoorInput; index: number }): void {
  dropUndo()
  undo.value = u
  undoTimer = setTimeout(dropUndo, UNDO_MS)
}
function editDoor(index: number, fn: (d: DoorInput) => void): void {
  if (locked.value) return
  dropUndo()
  store.change((input) => fn(input.doors[index]))
}

// 펼친 문(한 번에 하나)
const expanded = ref<number | null>(null)
function toggle(index: number): void {
  expanded.value = expanded.value === index ? null : index
}

// 포커스 옮기기: 문 머리 줄, 문 추가 버튼, 특정 id
function focusId(id: string): void {
  document.getElementById(id)?.focus()
}
function focusDoor(index: number | null): void {
  if (index === null) focusId('quote-add-door')
  else focusId(`door-${index}-head`)
}

function removeAt(index: number): void {
  if (locked.value) return
  const r = removeDoor(store.input.doors, index)
  store.change((input) => {
    input.doors = r.doors
  })
  setUndo({ door: r.removed.door, index: r.removed.index })
  expanded.value = r.focus
  void nextTick(() => focusDoor(r.focus))
}

function restore(): void {
  const u = undo.value
  if (u === null || locked.value) return
  store.change((input) => {
    input.doors = restoreDoor(input.doors, u)
  })
  dropUndo()
  expanded.value = u.index
  void nextTick(() => focusDoor(u.index))
}

function moveAt(index: number, dir: -1 | 1): void {
  const target = index + dir
  if (locked.value || target < 0 || target >= store.input.doors.length) return
  store.change((input) => {
    const d = input.doors
    ;[d[index], d[target]] = [d[target], d[index]]
  })
  dropUndo()
  expanded.value = target
  void nextTick(() => focusId(`door-${target}-${dir < 0 ? 'up' : 'down'}`))
}

// 상품 고르기 시트: 문 추가(add)와 상품 바꾸기(product) 두 가지가 쓴다.
type SheetMode = { kind: 'add' } | { kind: 'product'; index: number }
const sheet = ref<SheetMode | null>(null)
let sheetOpener: HTMLElement | null = null
let focusAfterClose: string | null = null

const productItems = computed<SheetItem[]>(() =>
  (store.doc?.products ?? [])
    .filter((p) => !p.auto)
    .map((p) => ({ id: p.id, name: p.name, note: `${p.price.toLocaleString('ko-KR')}${UI.pricing.unitWon}` })),
)
const selectedProduct = computed<string[]>(() => {
  const m = sheet.value
  if (m === null || m.kind === 'add') return []
  const id = store.input.doors[m.index]?.productId
  return id === undefined ? [] : [id]
})

// 숫자 칸에 숫자가 아닌 글자가 남아 있는 문이 있는지(카드가 알려 준다). 떠나기 전에 확인한다.
const draftBad = ref<Record<number, boolean>>({})
const hasDraftError = computed(() => Object.values(draftBad.value).some(Boolean))
function setDraftBad(index: number, bad: boolean): void {
  draftBad.value = { ...draftBad.value, [index]: bad }
}

const canAdd = computed(() => !locked.value && store.input.doors.length < MAX_DOORS)

function openAdd(e: Event): void {
  if (!canAdd.value) return
  sheetOpener = e.currentTarget as HTMLElement
  sheet.value = { kind: 'add' }
}
function openProduct(index: number, el: HTMLElement): void {
  sheetOpener = el
  sheet.value = { kind: 'product', index }
}

function addDoor(productId: string): boolean {
  const n = store.input.doors.length
  if (locked.value || n >= MAX_DOORS) return false
  dropUndo()
  store.change((input) => {
    input.doors.push(newDoor(productId, n + 1))
  })
  if (store.input.doors.length !== n + 1) return false
  expanded.value = n
  return true
}

function onPick(ids: string[]): void {
  const m = sheet.value
  const id = ids[0]
  if (m === null || id === undefined) return
  if (m.kind === 'add') {
    // 추가에 성공하면 닫은 뒤 새 문의 위치 칸으로 간다
    if (addDoor(id)) focusAfterClose = `door-${store.input.doors.length - 1}-label`
    return
  }
  const doc = store.doc
  if (doc === null) return
  editDoor(m.index, (d) => {
    const fit = fitDoor(doc, d, id)
    d.productId = fit.productId
    d.options = fit.options
  })
}

function onSheetClose(): void {
  const target = focusAfterClose
  const el = sheetOpener
  sheet.value = null
  sheetOpener = null
  focusAfterClose = null
  void nextTick(() => (target !== null ? focusId(target) : el?.focus()))
}

// 나가기 전에 저장을 보낸다. 저장이 안 되면(실패·충돌·대기 중 오류) 확인한다.
async function confirmLeave(): Promise<boolean> {
  if ((await store.flush()) && !hasDraftError.value) return true
  return window.confirm(UI.quote.confirmLeave)
}
onBeforeRouteLeave(async () => confirmLeave())
onBeforeRouteUpdate(async (to, from) => {
  if (to.params.id === from.params.id) return true
  if (!(await confirmLeave())) return false
  // 읽기는 기다리지 않는다. 읽는 동안 입력은 잠긴다.
  void store.load(String(to.params.id))
  return true
})

// 견적이 바뀌면 펼침과 되돌리기 기록을 버린다
watch(
  () => store.quote?.id,
  () => {
    expanded.value = null
    dropUndo()
  },
)

// 탭 숨김·복구 때 저장하고, 연결이 돌아오면 저장 실패를 다시 보낸다. 저장 안 된 값이 있으면 탭 닫기에서 경고한다.
function onVisibility(): void {
  if (document.visibilityState === 'hidden') void store.flush()
}
function onOnline(): void {
  if (store.state === 'error') void store.flush()
}
function onBeforeUnload(e: BeforeUnloadEvent): void {
  if (store.state === 'saved' && !hasDraftError.value) return
  e.preventDefault()
  e.returnValue = ''
}
onMounted(() => {
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('online', onOnline)
  window.addEventListener('beforeunload', onBeforeUnload)
  void store.load(quoteId.value)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener('online', onOnline)
  window.removeEventListener('beforeunload', onBeforeUnload)
  dropUndo()
})
</script>

<template>
  <main class="quote-page">
    <header class="topbar">
      <div class="bar-row">
        <RouterLink
          :to="backTo"
          class="back"
        >
          {{ UI.quote.back }}
        </RouterLink>
        <span
          v-if="current !== null"
          class="quote-no"
        >{{ current.quoteNo }}</span>
      </div>
      <div
        v-if="current !== null"
        class="bar-row"
      >
        <p
          role="status"
          class="status"
          :class="{ failed: store.state === 'error' || store.state === 'conflict' }"
        >
          {{ statusText }}
        </p>
        <button
          v-if="store.state === 'error'"
          type="button"
          class="secondary inline"
          @click="store.flush()"
        >
          {{ UI.quote.saveRetry }}
        </button>
      </div>
    </header>

    <h1 tabindex="-1">
      {{ UI.quote.heading }}
    </h1>

    <p
      v-if="store.loading"
      class="notice"
    >
      {{ UI.quote.loading }}
    </p>
    <div
      v-else-if="store.error !== '' && store.quote === null"
      class="alert-box"
    >
      <p
        role="alert"
        class="alert"
      >
        {{ store.error }}
      </p>
      <button
        type="button"
        class="secondary inline"
        @click="store.load(quoteId)"
      >
        {{ UI.quote.retry }}
      </button>
    </div>
    <div
      v-if="store.state === 'conflict' && current !== null"
      class="alert-box"
    >
      <p
        role="alert"
        class="alert"
      >
        {{ ERROR_MESSAGES.conflict }}
      </p>
      <button
        type="button"
        class="secondary inline"
        :disabled="store.loading"
        @click="store.load(quoteId)"
      >
        {{ UI.quote.reload }}
      </button>
    </div>
    <p
      v-if="store.state === 'error' && store.error !== ''"
      class="notice"
    >
      {{ store.error }}
    </p>
    <p
      v-if="reason !== null"
      class="notice"
    >
      {{ reason }}
    </p>

    <div
      v-if="ready"
      class="quote-body"
    >
      <section
        class="doors-col"
        aria-labelledby="quote-doors-title"
      >
        <h2 id="quote-doors-title">
          {{ UI.quote.doorsTitle }}
        </h2>
        <p
          v-if="store.input.doors.length === 0"
          class="notice"
        >
          {{ UI.quote.emptyDoors }}
        </p>
        <ol class="doors">
          <DoorCard
            v-for="(door, i) in store.input.doors"
            :key="i"
            :index="i"
            :door="door"
            :view="store.view!.doors[i]"
            :doc="store.doc!"
            :readonly="locked"
            :expanded="expanded === i"
            :first="i === 0"
            :last="i === store.input.doors.length - 1"
            @toggle="toggle(i)"
            @edit="(fn) => editDoor(i, fn)"
            @remove="removeAt(i)"
            @move="(dir) => moveAt(i, dir)"
            @open-product="(el) => openProduct(i, el)"
            @flush="store.flush()"
            @draft="(bad) => setDraftBad(i, bad)"
          />
        </ol>
        <button
          id="quote-add-door"
          type="button"
          class="primary"
          :disabled="!canAdd"
          @click="openAdd"
        >
          {{ UI.quote.addDoor }}
        </button>
        <div aria-live="polite">
          <div
            v-if="undo !== null"
            class="undo"
          >
            <p>{{ UI.quote.removed(undo.index + 1, undo.door.label) }}</p>
            <button
              type="button"
              class="secondary inline"
              :disabled="locked"
              @click="restore"
            >
              {{ UI.quote.undo }}
            </button>
          </div>
        </div>
      </section>
      <!-- 편집 열: 펼친 문의 편집 칸이 768px 이상에서 여기로 옮겨 온다. 계약 항목·합계도 이 열에 들어간다. -->
      <div
        id="quote-editor"
        class="editor-col"
      />
    </div>

    <PickSheet
      v-if="sheet !== null"
      :title="UI.quote.pickProduct"
      :items="productItems"
      :selected="selectedProduct"
      :multi="false"
      @pick="onPick"
      @close="onSheetClose"
    />
  </main>
</template>

<style scoped>
h1 {
  margin: 16px 0;
  font-size: 22px;
  line-height: 1.3;
}

h2 {
  margin: 0 0 12px;
  font-size: 18px;
  line-height: 1.3;
}

/* 휴대폰은 두 줄(뒤로·번호 / 저장 상태), 태블릿 이상은 한 줄 */
.topbar {
  position: sticky;
  top: 0;
  z-index: 10;
  box-sizing: border-box;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  min-height: 56px;
  margin: 0 -16px;
  padding: 8px 16px;
  background: #fff;
  border-bottom: 1px solid #e5e7eb;
}

@media (min-width: 768px) {
  .topbar {
    flex-wrap: nowrap;
    justify-content: space-between;
    gap: 12px;
    margin: 0 -24px;
    padding: 8px 24px;
  }
}

.bar-row {
  display: flex;
  flex: 0 0 100%;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
  min-height: 40px;
}

@media (min-width: 768px) {
  .bar-row {
    flex: 0 1 auto;
    flex-wrap: nowrap;
  }
}

.back {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: #7d6451;
  font-weight: 600;
}

.quote-no {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.status {
  margin: 0;
  font-size: 14px;
  color: #4a5568;
}

.status.failed {
  color: #b42318;
  font-weight: 600;
}

.inline {
  width: auto;
  min-width: 96px;
  margin-top: 0;
  min-height: 44px;
  padding: 0 16px;
}

.notice {
  margin: 0 0 12px;
  color: #4a5568;
}

.alert-box {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 12px;
}

.alert {
  margin: 0;
  color: #b42318;
  font-weight: 600;
}

.quote-body {
  display: grid;
  gap: 24px;
}

@media (min-width: 768px) {
  .quote-body {
    grid-template-columns: 264px minmax(0, 1fr);
    align-items: start;
  }
}

.doors {
  list-style: none;
  margin: 0 0 12px;
  padding: 0;
}

.doors-col > .primary {
  width: 100%;
  min-height: 48px;
  margin-top: 0;
}

/* 되돌리기 줄은 긴 문 목록에서도 화면 아래에 붙어 있는다 */
.undo {
  position: sticky;
  bottom: 0;
  z-index: 5;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 12px;
  padding: 12px;
  border: 1px solid #6b7280;
  border-radius: 10px;
  background: #fff;
}

.undo p {
  margin: 0;
}

.undo button {
  width: auto;
  min-width: 96px;
  margin-top: 0;
}
</style>
