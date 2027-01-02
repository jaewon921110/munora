<script setup lang="ts">
import { QUOTE_LIMITS, type DoorInput, type QuoteInput } from '@munora/pricing'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import ApprovalPanel from '../components/quote/ApprovalPanel.vue'
import ContractFields from '../components/quote/ContractFields.vue'
import CustomerView from '../components/quote/CustomerView.vue'
import Door3D from '../components/quote/Door3D.vue'
import DoorCard from '../components/quote/DoorCard.vue'
import PickSheet, { type SheetItem } from '../components/quote/PickSheet.vue'
import TotalBar from '../components/quote/TotalBar.vue'
import { lockReason } from '../lib/approval'
import { ask } from '../lib/ask'
import { offline, within } from '../lib/connection'
import { consultAbility } from '../lib/consultAbility'
import { fitDoor, firstProblem, newDoor, removeDoor, restoreDoor, signBlocker } from '../lib/quote'
import { ERROR_MESSAGES, UI } from '../messages'
import { useDrafts } from '../stores/drafts'
import { useQuoteCosts } from '../stores/quoteCosts'
import { useQuoteEditor } from '../stores/quoteEditor'
import { useSession } from '../stores/session'
import { loadOptionImages } from '../lib/optionImages'

const MAX_DOORS = QUOTE_LIMITS.maxDoors
const UNDO_MS = 8000

const route = useRoute()
const router = useRouter()
const store = useQuoteEditor()
const session = useSession()
// 옵션 그림은 없어도 견적을 쓰는 데 지장이 없다
if (session.membership) loadOptionImages(session.membership.tenantId).catch(() => {})
const drafts = useDrafts()
const quoteCosts = useQuoteCosts()
const quoteId = computed(() => String(route.params.id))

// 지금 화면에 보이는 견적이 이 주소의 견적인가. 저장소는 하나라서 이전 견적이 남아 있을 수 있다.
const ready = computed(() => store.quote !== null && store.quote.id === quoteId.value && store.doc !== null)
// 지금 화면이 보여 줄 견적 머리 정보. 다른 견적을 읽는 중이면 null(이전 견적을 보이지 않는다).
const current = computed(() => (store.quote !== null && store.quote.id === quoteId.value ? store.quote : null))
// 입력을 잠그는 조건. change()도 같은 조건에서 버린다.
const locked = computed(() => store.loading || store.repricing || store.readonly || store.state === 'conflict')
// 원가 칸과 마진: 권한을 확인했고 온라인이고 원가를 읽었을 때만
const canCost = computed(() => store.costReady)
// 승인 요청 취소·수정 시작은 상담 쓰기 권한이 있어야 한다(화면 칸만 막는다. 진짜 차단은 서버다)
const canWrite = computed(() => {
  const c = store.consult
  const m = session.membership
  const u = session.user
  if (c === null || m === null || u === null) return false
  return consultAbility(c, { userId: u.id, can: m.can, suspended: m.suspended }).write
})
// 승인 요청 중·수정 요청 중이면 잠긴 이유 문장을 쓴다(서명 받기 옆과 위 안내가 같은 글을 쓴다)
const lockNote = computed(() => (current.value === null ? '' : (lockReason(current.value.status) ?? '')))

// 합계 띠와 고객 보기
// 서명 화면에서 돌아올 때(customer=1)는 첫 그림부터 고객 보기다(원가가 잠깐이라도 보이지 않게)
const customer = ref(route.query.customer === '1')
const customerNotice = ref('')
// 승인 요청 패널
const problem = computed(() => (store.view === null ? null : firstProblem(store.view, store.input.doors)))
const signReason = computed(() =>
  signBlocker({
    dirty: store.state === 'dirty' || store.state === 'saving' || store.state === 'error',
    conflict: store.state === 'conflict',
    view: store.view,
    canSign: session.membership?.can.sign === true,
    readonly: store.readonly,
  }),
)
// 서명을 막는 이유 한 줄. 권한·상태 이유가 먼저, 숫자 칸에 잘못된 글자가 남아 있으면 그 이유(저장되지 않은 값으로 서명하지 않게)
// 서명·승인은 연결돼 있을 때만
const signNote = computed(
  () =>
    (offline.value ? UI.offline.needConnection : '') ||
    lockNote.value ||
    signReason.value ||
    (staleUnit.value ? UI.quote.contract.unitChanged : '') ||
    (hasDraftError.value ? UI.quote.draftInvalidHint : ''),
)

// 새 가격표로 다시 계산해서 금액이 바뀐 문 번호. 견적이 바뀌면 지운다.
const priceChanged = ref<number[]>([])

// 잠긴 이유 한 줄. 견적·상담·업체 정보가 모두 있을 때만 보인다.
const reason = computed(() => {
  const q = current.value
  const c = store.consult
  const m = session.membership
  if (!store.readonly || q === null || c === null || m === null) return null
  if (q.status !== 'draft') return lockReason(q.status) ?? UI.quote.readonly.signed
  if (m.suspended) return UI.quote.readonly.suspended
  if (c.status === 'closed') return UI.quote.readonly.closed
  if (c.status === 'done') return UI.quote.readonly.done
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
// 끊긴 동안 고친 값이 기기에 남아 있는 상태
const savedOnDevice = computed(
  () => offline.value && store.draftSafe && !quoteCosts.has(quoteId.value) && store.state !== 'saved' && store.state !== 'conflict',
)
const statusText = computed(() => {
  if (savedOnDevice.value) return UI.offline.savedOnDevice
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
  // 옵션을 바꾼 문이 3D 미리보기에 보인다
  picked.value = index
  store.change((input) => fn(input.doors[index]))
}

// 펼친 문(한 번에 하나)
const expanded = ref<number | null>(null)
// 3D 미리보기가 보여 주는 문: 펼친 문을 따라가고, 미리보기에서도 고를 수 있다
const picked = ref(0)
watch(expanded, (i) => {
  if (i !== null) picked.value = i
})
// 머리줄 높이는 상태 줄에 따라 달라진다. 3D 문 그림이 그 아래에 붙는다
const topbar = ref<HTMLElement | null>(null)
const topbarHeight = ref(0)
const measure = new ResizeObserver(() => (topbarHeight.value = topbar.value?.offsetHeight ?? 0))
onMounted(() => {
  if (topbar.value) measure.observe(topbar.value)
})
onBeforeUnmount(() => measure.disconnect())
// 자동문 상품의 id. 미리보기의 센서와 문 열기 동작이 다르다
const autos = computed(() => store.doc?.products.filter((p) => p.auto).map((p) => p.id) ?? [])
const previewAt = computed(() => Math.min(picked.value, store.input.doors.length - 1))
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
  clearPriceChanged()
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
  clearPriceChanged()
  expanded.value = u.index
  void nextTick(() => focusDoor(u.index))
}

// 계약 항목 편집: 문 편집과 같이 잠금을 보고, 되돌리기 기록을 버린다.
function editContract(fn: (input: QuoteInput) => void): void {
  if (locked.value) return
  dropUndo()
  store.change(fn)
}

// 고객 보기로 바꾼다. 숫자 칸 글자가 남아 있으면 바꾸지 않는다(문 카드가 사라지면 글자가 사라진다). 바꾸기 전에 저장한다.
async function openCustomer(): Promise<void> {
  if (hasDraftError.value) {
    customerNotice.value = UI.quote.customerBlocked
    return
  }
  customerNotice.value = ''
  await store.flush()
  customer.value = true
}
function closeCustomer(): void {
  customer.value = false
  // 주소에 남은 customer=1이 다시 읽을 때 고객 보기를 열지 않게 지운다
  if (route.query.customer !== undefined) void router.replace({ query: {} })
}

// 서명 받기: 고객 보기였다면 주소에 customer=1을 남겨 돌아올 때 같은 보기로 연다. 저장이 끝나야 서명 화면으로 간다.
async function goSign(): Promise<void> {
  if (signNote.value !== '') return
  if (store.draftUnread && !(await ask(UI.quote.confirmUnreadDraft))) return
  if (!(await store.flush())) return
  // 어느 보기에서 왔든 뒤로 가기·되돌리기는 고객 보기로 간다
  await router.replace({ query: { customer: '1' } })
  void router.push({ name: 'quote-sign', params: { id: quoteId.value } })
}

// 승인 요청을 되돌린 뒤 다시 읽는 동안 패널 버튼을 막는다.
const approvalBusy = ref(false)
async function withApprovalBusy(task: () => Promise<void>): Promise<void> {
  if (approvalBusy.value) return
  approvalBusy.value = true
  try {
    await task()
  } finally {
    approvalBusy.value = false
  }
}

// 패널이 상태를 바꾼 뒤 견적을 다시 읽는다(잠금·버전·합계 반영).
function onApprovalChanged(): Promise<void> {
  return withApprovalBusy(() => store.load(quoteId.value))
}

// 새 가격표로 다시 계산한다. 금액이 바뀐 문 번호를 기억해 표시한다.
async function reprice(): Promise<void> {
  if (locked.value || offline.value || !(await ask(UI.quote.reprice.confirm))) return
  // 기다리는 동안 견적이 바뀔 수 있다. 같은 견적일 때만 결과(문 번호)를 쓴다.
  const before = store.quote?.id
  const changed = await store.reprice()
  if (store.quote?.id === before) priceChanged.value = changed
}

// 문 목록 순서·개수가 바뀌면 문 번호로 붙인 '가격표 변경' 표시와 안내를 지운다
function clearPriceChanged(): void {
  priceChanged.value = []
}

// 첫 문제로 간다: 문 문제면 그 문을 펴고 위치 칸으로, 계약 항목 문제면 계약 항목 머리로
function goProblem(): void {
  const p = problem.value
  if (p === null) return
  if (p.door === null) {
    focusId('contract-title')
    return
  }
  expanded.value = p.door
  void nextTick(() => focusId(`door-${p.door}-label`))
}

function moveAt(index: number, dir: -1 | 1): void {
  const target = index + dir
  if (locked.value || target < 0 || target >= store.input.doors.length) return
  store.change((input) => {
    const d = input.doors
    ;[d[index], d[target]] = [d[target], d[index]]
  })
  dropUndo()
  clearPriceChanged()
  expanded.value = target
  void nextTick(() => focusId(`door-${target}-${dir < 0 ? 'up' : 'down'}`))
}

// 상품 고르기 시트: 문 추가(add)와 상품 바꾸기(product) 두 가지가 쓴다.
type SheetMode = { kind: 'add' } | { kind: 'product'; index: number }
const sheet = ref<SheetMode | null>(null)
let sheetOpener: HTMLElement | null = null
let focusAfterClose: string | null = null

const productItems = computed<SheetItem[]>(() =>
  (store.doc?.products ?? []).map((p) => ({ id: p.id, name: p.name, note: `${p.price.toLocaleString('ko-KR')}${UI.pricing.unitWon}` })),
)
const selectedProduct = computed<string[]>(() => {
  const m = sheet.value
  if (m === null || m.kind === 'add') return []
  const id = store.input.doors[m.index]?.productId
  return id === undefined ? [] : [id]
})

// 숫자 칸에 숫자가 아닌 글자가 남아 있는 문이 있는지(카드가 알려 준다). 떠나기 전에 확인한다.
const draftBad = ref<Record<number, boolean>>({})
// 계약 항목의 숫자 칸도 같은 방식으로 알린다
const contractBad = ref(false)
// 단위가 바뀐 청구 줄(계약 항목이 알린다)
const staleUnit = ref(false)
const hasDraftError = computed(() => Object.values(draftBad.value).some(Boolean) || contractBad.value)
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
  clearPriceChanged()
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
    // 여닫이 방식은 상품이 바뀌면 다시 고른다(미닫이에는 없다)
    delete d.swing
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

// 충돌 뒤 고르기. 되돌릴 수 없는 쪽은 먼저 묻는다.
const conflictText = computed(() => {
  if (store.conflictKind === 'old') return UI.offline.oldDraft
  if (store.conflictKind !== 'locked') return store.error || ERROR_MESSAGES.conflict
  const status = store.consult?.status
  return status === 'done' || status === 'closed' ? UI.offline.consultShut : UI.offline.locked
})
async function keepMine(): Promise<void> {
  if (await ask(UI.offline.confirmKeepMine)) await store.resolveMine()
}
async function useServer(): Promise<void> {
  // 기기에 초안이 없으면 버릴 것이 없다
  if (!drafts.list.some((d) => d.head.id === quoteId.value)) await store.load(quoteId.value)
  else if (await ask(UI.offline.confirmTheirs)) await store.resolveTheirs()
}
async function discardLocked(): Promise<void> {
  if (await ask(UI.offline.confirmDiscard)) await store.resolveTheirs()
}

// 나가기 전에 저장을 보낸다. 서버에도 기기에도 남지 않은 값이 있을 때만 확인한다.
async function confirmLeave(): Promise<boolean> {
  if (!hasDraftError.value) {
    if (offline.value && store.draftSafe) return true
    const sent = await within(store.flush()).catch(() => false)
    if (sent || store.draftSafe) return true
  }
  return ask(UI.quote.confirmLeave)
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
    priceChanged.value = []
    customer.value = route.query.customer === '1'
    customerNotice.value = ''
  },
)

// 탭을 숨길 때 저장한다(연결이 돌아올 때의 재전송은 App이 맡는다). 저장 안 된 값이 있으면 탭 닫기에서 경고한다.
function onVisibility(): void {
  if (document.visibilityState === 'hidden') void store.flush()
}
function onBeforeUnload(e: BeforeUnloadEvent): void {
  if (store.state === 'saved' && !hasDraftError.value) return
  e.preventDefault()
  e.returnValue = ''
}
onMounted(() => {
  document.addEventListener('visibilitychange', onVisibility)
  window.addEventListener('beforeunload', onBeforeUnload)
  void store.load(quoteId.value)
})
onBeforeUnmount(() => {
  document.removeEventListener('visibilitychange', onVisibility)
  window.removeEventListener('beforeunload', onBeforeUnload)
  dropUndo()
})
</script>

<template>
  <main
    class="quote-page"
    :style="{ '--topbar-h': `${topbarHeight}px` }"
  >
    <header
      ref="topbar"
      class="topbar"
    >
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
        <button
          v-if="ready && !customer"
          type="button"
          class="secondary inline"
          @click="openCustomer"
        >
          {{ UI.quote.customerOpen }}
        </button>
      </div>
      <div
        v-if="current !== null"
        class="bar-row"
      >
        <p
          role="status"
          class="status"
          :class="{ failed: (store.state === 'error' && !savedOnDevice) || store.state === 'conflict' }"
        >
          {{ statusText }}
        </p>
        <button
          v-if="store.state === 'error' && !savedOnDevice"
          type="button"
          class="secondary inline"
          @click="store.retry()"
        >
          {{ UI.quote.saveRetry }}
        </button>
      </div>
    </header>

    <div
      v-if="customer"
      class="customer-band"
    >
      <p>
        {{ UI.quote.customerBand }} ·
        <button
          type="button"
          class="band-exit"
          @click="closeCustomer"
        >
          {{ UI.quote.customerExit }}
        </button>
      </p>
    </div>

    <h1 tabindex="-1">
      {{ UI.quote.heading }}
    </h1>

    <p
      v-if="savedOnDevice"
      class="notice"
    >
      {{ UI.offline.pendingNotice }}
    </p>
    <p
      v-if="offline && !drafts.available"
      class="notice"
    >
      {{ UI.offline.unavailable }}
    </p>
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
        {{ conflictText }}
      </p>
      <button
        v-if="store.conflictKind === 'locked'"
        type="button"
        class="secondary inline"
        :disabled="store.loading || offline"
        @click="discardLocked"
      >
        {{ UI.offline.discard }}
      </button>
      <template v-else>
        <button
          v-if="store.canKeepMine"
          type="button"
          class="secondary inline"
          :disabled="store.loading || offline"
          @click="keepMine"
        >
          {{ UI.offline.keepMine }}
        </button>
        <button
          type="button"
          class="secondary inline"
          :disabled="store.loading || offline"
          @click="useServer"
        >
          {{ UI.quote.reload }}
        </button>
      </template>
    </div>
    <p
      v-if="store.state === 'error' && store.error !== '' && !savedOnDevice"
      class="notice"
    >
      {{ store.error }}
    </p>
    <p
      v-if="reason !== null && !customer"
      class="notice"
    >
      {{ reason }}
    </p>
    <RouterLink
      v-if="current !== null && current.status === 'signed'"
      :to="{ name: 'quote-signed', params: { id: quoteId } }"
      class="signed-link"
    >
      {{ UI.quote.viewSigned }}
    </RouterLink>
    <p
      v-if="customerNotice !== ''"
      class="notice"
    >
      {{ customerNotice }}
    </p>
    <div
      v-if="ready && store.newerPriceList && !store.readonly && !customer"
      class="reprice"
    >
      <button
        type="button"
        class="primary"
        :disabled="locked || offline"
        @click="reprice"
      >
        {{ UI.quote.reprice.offer }}
      </button>
    </div>
    <div
      v-if="ready && priceChanged.length > 0 && !customer"
      class="reprice-done"
      aria-live="polite"
    >
      <p>{{ UI.quote.reprice.changed(priceChanged.length) }}</p>
      <button
        type="button"
        class="secondary inline"
        @click="priceChanged = []"
      >
        {{ UI.quote.reprice.ack }}
      </button>
    </div>

    <Door3D
      v-if="ready && store.input.doors.length > 0"
      :doors="store.input.doors"
      :at="previewAt"
      :customer="customer"
      :locked="locked"
      :autos="autos"
      :price-list="store.doc"
      @pick="(i) => (picked = i)"
      @side="(i, side) => editDoor(i, (d) => (d.openSide = side))"
      @swing="(i, swing) => editDoor(i, (d) => (d.swing = swing))"
    />

    <!-- 고객에게 보여 줄 때는 직원용 승인 패널을 감춘다 -->
    <div v-show="!customer">
      <ApprovalPanel
        v-if="ready && current !== null"
        :quote-id="quoteId"
        :status="current.status"
        :can-write="canWrite && !offline"
        :pending="approvalBusy"
        @changed="onApprovalChanged"
      />
    </div>

    <div
      v-if="ready"
      class="quote-body"
    >
      <template v-if="!customer">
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
              :changed="priceChanged.includes(i)"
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
        <!-- 편집 열: 펼친 문의 편집 칸이 768px 이상에서 여기로 옮겨 온다(빈 목적지로 둔다). 계약 항목과 합계 띠가 열 아래에 붙는다. -->
        <div class="editor-col">
          <div id="quote-editor" />
          <ContractFields
            :input="store.input"
            :costs="store.costs"
            :doc="store.doc!"
            :readonly="locked"
            :can-cost="canCost"
            :notice="store.state === 'error' ? '' : quoteCosts.notice"
            @edit="editContract"
            @cost="(key, value) => store.setCost(key, value)"
            @flush="store.flush()"
            @draft="(bad) => (contractBad = bad)"
            @stale="(stale) => (staleUnit = stale)"
          />
          <TotalBar
            :view="store.view!"
            :doc="store.doc!"
            :can-cost="canCost"
            :customer="false"
            :sign-note="signNote"
            :problem="problem"
            @problem="goProblem"
            @sign="goSign"
          />
        </div>
      </template>
      <div
        v-else
        class="customer-col"
      >
        <CustomerView
          :doc="store.doc!"
          :input="store.input"
          :view="store.view!"
        />
        <TotalBar
          :view="store.view!"
          :doc="store.doc!"
          :can-cost="false"
          :customer="true"
          :sign-note="signNote"
          :problem="null"
          @sign="goSign"
        />
      </div>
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
  font-size: 27px;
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
  background: var(--card);
  border-bottom: 1px solid var(--line);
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
  color: var(--main);
  font-weight: 600;
}

.quote-no {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.status {
  margin: 0;
  font-size: 14px;
  color: var(--mut);
}

.status.failed {
  color: var(--bad);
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
  color: var(--mut);
}

.signed-link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  margin-bottom: 12px;
  color: var(--main);
  font-weight: 600;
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
  color: var(--bad);
  font-weight: 600;
}

/* 휴대폰은 아래 고정 합계 띠(접힌 높이 = 줄 72px + 테두리 1px) 높이만큼 여백을 둔다. 띠 높이는 --total-band-h 한 곳에서 정한다 */
.quote-body {
  --total-band-h: 121px;
  display: grid;
  gap: 24px;
  padding-bottom: calc(var(--total-band-h) + env(safe-area-inset-bottom));
}

.editor-col {
  min-width: 0;
}

.customer-col {
  min-width: 0;
}

.customer-band {
  margin: 0 -16px;
  padding: 12px 16px;
  color: #fff;
  background: var(--main);
}

.customer-band p {
  margin: 0;
  font-weight: 600;
}

.band-exit {
  width: auto;
  min-height: 44px;
  margin-top: 0;
  padding: 0 4px;
  border: 0;
  color: #fff;
  background: none;
  font: inherit;
  font-weight: 600;
  text-decoration: underline;
  cursor: pointer;
}

.reprice,
.reprice-done {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
  margin-bottom: 12px;
}

.reprice-done p {
  margin: 0;
  color: var(--ink);
  font-weight: 600;
}

.reprice button.primary {
  min-height: 48px;
  width: 100%;
  margin-top: 0;
}

@media (min-width: 768px) {
  .quote-body {
    grid-template-columns: 264px minmax(0, 1fr);
    align-items: start;
    padding-bottom: 0;
  }

  .customer-col {
    grid-column: 1 / -1;
  }

  .customer-band {
    margin: 0 -24px;
    padding: 12px 24px;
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
  bottom: calc(var(--total-band-h) + env(safe-area-inset-bottom));
  z-index: 5;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 12px;
  padding: 12px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
}

.undo p {
  margin: 0;
}

.undo button {
  width: auto;
  min-width: 96px;
  margin-top: 0;
}

@media (min-width: 768px) {
  .undo {
    bottom: 0;
  }
}
</style>
