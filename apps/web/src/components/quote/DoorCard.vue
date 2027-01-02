<script setup lang="ts">
import { QUOTE_LIMITS, type DoorInput, type PriceList, type QtyBasis } from '@munora/pricing'
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from 'vue'
import PickSheet, { type SheetItem } from './PickSheet.vue'
import { doorCatalog } from '../../lib/doorCatalog'
import { catalogFor, oneArch } from '../../lib/doorLook'
import { optionImages } from '../../lib/optionImages'
import { doorChoices, parseCount, parseQtyDraft, parseSizeDraft, type DoorView } from '../../lib/quote'
import { useMedia } from '../../lib/useMedia'
import { UI } from '../../messages'

// 문 한 개. 편집은 모두 page에 올린다(edit에 문을 바꾸는 함수를 넘긴다). 칸의 글자는 이 카드가 들고, 모양이 바뀌면 다시 맞춘다.
const props = defineProps<{
  index: number
  door: DoorInput
  view: DoorView
  doc: PriceList
  readonly: boolean
  expanded: boolean
  first: boolean
  last: boolean
  // 새 가격표로 다시 계산해서 금액이 바뀐 문
  changed?: boolean
}>()
const emit = defineEmits<{
  toggle: []
  edit: [fn: (d: DoorInput) => void]
  remove: []
  move: [dir: -1 | 1]
  'open-product': [el: HTMLElement]
  flush: []
  draft: [bad: boolean]
}>()

const uid = useId()
const wide = useMedia('(min-width: 768px)')
const choices = computed(() => doorChoices(props.doc, props.door.productId))
const productName = computed(() => props.doc.products.find((p) => p.id === props.door.productId)?.name ?? UI.quote.noProduct)
const fmt = (n: number) => `${n.toLocaleString('ko-KR')}${UI.pricing.unitWon}`
const selectedFlags = computed(() => props.door.context.flags)
// 고른 옵션 가운데 그림이 있는 것
const pictured = (groupId: string, options: { id: string; name: string }[]) =>
  options.filter((o) => (props.door.options[groupId] ?? []).includes(o.id) && optionImages.value[o.id])

// 숫자 칸 글자. 0은 빈 칸으로 보인다(새 문, 미입력).
function numText(n: number): string {
  return n === 0 ? '' : String(n)
}
const widthText = ref('')
const heightText = ref('')
const qtyDraft = ref<Partial<Record<QtyBasis, string>>>({})

function syncDrafts(): void {
  widthText.value = numText(props.door.context.widthMm)
  heightText.value = numText(props.door.context.heightMm)
  qtyDraft.value = {}
}
syncDrafts()

// 문이 바뀌면(순서·삭제 되돌리기·다시 계산) 칸 글자와 오류를 버린다
watch(() => props.door, syncDrafts)
watch(
  () => props.door.context.widthMm,
  (v) => {
    if (parseSizeDraft(widthText.value) !== v) widthText.value = numText(v)
  },
)
watch(
  () => props.door.context.heightMm,
  (v) => {
    if (parseSizeDraft(heightText.value) !== v) heightText.value = numText(v)
  },
)

function qtyValue(b: QtyBasis): string {
  const draft = qtyDraft.value[b]
  if (draft !== undefined) return draft
  const v = props.door.context.qty[b]
  return v === undefined ? '' : String(v)
}

// 숫자가 아닌 글자는 오류이고, 그동안 적용된 값(마지막으로 유효했던 값)은 그대로 둔다(R12)
const widthBad = computed(() => parseSizeDraft(widthText.value) === null)
const heightBad = computed(() => parseSizeDraft(heightText.value) === null)
const qtyBad = (b: QtyBasis) => parseQtyDraft(qtyValue(b)) === null
const widthKept = computed(() => (props.door.context.widthMm === 0 ? UI.quote.noValue : `${props.door.context.widthMm} ${UI.quote.unitMm}`))
const heightKept = computed(() => (props.door.context.heightMm === 0 ? UI.quote.noValue : `${props.door.context.heightMm} ${UI.quote.unitMm}`))
function sizeOf(n: number): string {
  return n === 0 ? UI.quote.noValue : String(n)
}
// 0(미입력)이면 '지금 적용된 값' 대신 미입력 문장을 쓴다
const widthError = computed(() => (props.door.context.widthMm === 0 ? UI.quote.countInvalidEmpty : UI.quote.countInvalidKept(widthKept.value)))
const heightError = computed(() => (props.door.context.heightMm === 0 ? UI.quote.countInvalidEmpty : UI.quote.countInvalidKept(heightKept.value)))
function qtyError(b: QtyBasis): string {
  return UI.quote.countInvalidKept(qtyKept(b))
}
function qtyKept(b: QtyBasis): string {
  const v = props.door.context.qty[b]
  return v === undefined ? UI.quote.qtyDefault : String(v)
}

// 칸 글자 중 하나라도 숫자가 아니면 참. 페이지가 나가기·닫기 확인에 쓴다.
const draftBad = computed(() => widthBad.value || heightBad.value || choices.value.qtyBases.some((b) => qtyBad(b)))
watch(draftBad, (bad) => emit('draft', bad), { immediate: true })
onBeforeUnmount(() => emit('draft', false))

function setSize(key: 'widthMm' | 'heightMm', text: string): void {
  const n = parseSizeDraft(text)
  if (n === null) return
  emit('edit', (d) => {
    d.context[key] = n
  })
}

function onWidth(e: Event): void {
  widthText.value = (e.target as HTMLInputElement).value
  setSize('widthMm', widthText.value)
}
function onHeight(e: Event): void {
  heightText.value = (e.target as HTMLInputElement).value
  setSize('heightMm', heightText.value)
}
function onQty(b: QtyBasis, e: Event): void {
  const text = (e.target as HTMLInputElement).value
  qtyDraft.value = { ...qtyDraft.value, [b]: text }
  const q = parseQtyDraft(text)
  if (q === null) return
  if (q === 'clear') {
    // 빈 칸은 키를 지운다(상품 문짝 수를 쓴다)
    emit('edit', (d) => {
      d.context.qty = Object.fromEntries(Object.entries(d.context.qty).filter(([k]) => k !== b)) as typeof d.context.qty
    })
    return
  }
  emit('edit', (d) => {
    d.context.qty = { ...d.context.qty, [b]: q }
  })
}
function onLabel(e: Event): void {
  const text = (e.target as HTMLInputElement).value
  emit('edit', (d) => {
    d.label = text
  })
}

function selectedOf(groupId: string): string[] {
  return props.door.options[groupId] ?? []
}
function setOptions(groupId: string, ids: string[]): void {
  emit('edit', (d) => {
    // 모양 정보를 아직 못 읽었으면(끊김) 고른 대로 둔다
    const catalog = catalogFor(props.doc, doorCatalog.value)
    if (catalog) d.options = oneArch(catalog, d.options, groupId, ids)
    else d.options[groupId] = ids
  })
}
// 개수 입력 옵션(per_count): 1~999만 반영하고, 그 밖의 글자는 칸을 떠날 때 적용된 값으로 되돌린다
function countOf(optionId: string): number {
  return props.door.counts?.[optionId] ?? 1
}
function onCount(optionId: string, e: Event): void {
  const n = parseCount((e.target as HTMLInputElement).value, QUOTE_LIMITS.maxCount)
  if (n === null || n < 1) return
  emit('edit', (d) => {
    d.counts = { ...d.counts, [optionId]: n }
  })
}
function onCountLeave(optionId: string, e: Event): void {
  ;(e.target as HTMLInputElement).value = String(countOf(optionId))
  emit('flush')
}
function toggleChip(groupId: string, optionId: string, single: boolean): void {
  const cur = selectedOf(groupId)
  const on = cur.includes(optionId)
  const next = single ? (on ? [] : [optionId]) : on ? cur.filter((x) => x !== optionId) : [...cur, optionId]
  setOptions(groupId, next)
  emit('flush')
}
function onSelectOption(groupId: string, e: Event): void {
  const v = (e.target as HTMLSelectElement).value
  setOptions(groupId, v === '' ? [] : [v])
  emit('flush')
}

function toggleFlag(flag: string): void {
  const cur = selectedFlags.value
  const next = cur.includes(flag) ? cur.filter((x) => x !== flag) : [...cur, flag]
  emit('edit', (d) => {
    d.context.flags = next
  })
  emit('flush')
}

// 옵션 고르기 방식: 768px 이상 한 개 고르기는 select, 여러 개 고르기는 칩. 768px 미만은 4개 이하 칩, 5개 이상 시트.
function modeOf(select: string, n: number): 'select' | 'chips' | 'sheet' {
  if (wide.value && select === 'single') return 'select'
  if (wide.value || n <= 4) return 'chips'
  return 'sheet'
}

const sheetGroup = ref<string | null>(null)
let sheetOpener: HTMLElement | null = null
const sheetItems = computed<SheetItem[]>(() => {
  const g = choices.value.groups.find((x) => x.group.id === sheetGroup.value)
  return (g?.options ?? []).map((o) => ({ id: o.id, name: o.name, note: fmt(o.price) }))
})
const sheetGroupInfo = computed(() => choices.value.groups.find((x) => x.group.id === sheetGroup.value)?.group ?? null)

function openSheet(groupId: string, e: Event): void {
  sheetOpener = e.currentTarget as HTMLElement
  sheetGroup.value = groupId
}
function onSheetPick(ids: string[]): void {
  if (sheetGroup.value !== null) setOptions(sheetGroup.value, ids)
  emit('flush')
}
function onSheetClose(): void {
  sheetGroup.value = null
  const el = sheetOpener
  sheetOpener = null
  void nextTick(() => el?.focus())
}

function moveBy(dir: -1 | 1): void {
  if ((dir < 0 && props.first) || (dir > 0 && props.last)) return
  emit('move', dir)
}
</script>

<template>
  <li
    class="door"
    :class="{ open: expanded, repriced: changed }"
  >
    <button
      :id="`door-${index}-head`"
      type="button"
      class="head"
      :aria-expanded="expanded ? 'true' : 'false'"
      :aria-controls="`${uid}-body`"
      @click="emit('toggle')"
    >
      <span class="title">{{ UI.quote.headTitle(index + 1, door.label) }}<span
        v-if="changed"
        class="sr-only"
      > {{ UI.quote.reprice.repricedTag }}</span></span>
      <span class="sub">{{ productName }} · {{ UI.quote.sizeText(sizeOf(door.context.widthMm), sizeOf(door.context.heightMm)) }} {{ UI.quote.unitMm }}</span>
      <span class="sum">{{ view.result ? fmt(view.result.subtotal) : UI.quote.noPrice }}</span>
      <span
        v-if="draftBad"
        class="draft-hint"
      >{{ UI.quote.draftInvalidHint }}</span>
    </button>

    <!-- 768px 이상은 펼친 편집 칸을 오른쪽 편집 열로 옮긴다(문 목록 열은 머리 줄만 남는다) -->
    <Teleport
      defer
      to="#quote-editor"
      :disabled="!wide"
    >
      <div
        v-if="expanded"
        :id="`${uid}-body`"
        class="body"
        :class="{ panel: wide }"
      >
        <label class="field">
          <span>{{ UI.quote.fields.label }}</span>
          <input
            :id="`door-${index}-label`"
            type="text"
            inputmode="text"
            maxlength="40"
            :value="door.label"
            :disabled="readonly"
            @input="onLabel"
            @blur="emit('flush')"
          >
        </label>

        <div class="field">
          <span>{{ UI.quote.fields.product }}</span>
          <button
            type="button"
            class="secondary"
            :disabled="readonly"
            @click="emit('open-product', $event.currentTarget as HTMLElement)"
          >
            {{ productName }}
          </button>
        </div>

        <template
          v-for="{ group, options } in choices.groups"
          :key="group.id"
        >
          <div class="field">
            <span>
              {{ group.name }}
              <em
                v-if="group.required"
                class="req"
              >{{ UI.quote.required }}</em>
            </span>
            <select
              v-if="modeOf(group.select, options.length) === 'select'"
              :value="selectedOf(group.id)[0] ?? ''"
              :disabled="readonly"
              :aria-label="group.name"
              @change="onSelectOption(group.id, $event)"
            >
              <option value="">
                {{ UI.quote.unselected }}
              </option>
              <option
                v-for="o in options"
                :key="o.id"
                :value="o.id"
              >
                {{ o.name }}
              </option>
            </select>
            <div
              v-else-if="modeOf(group.select, options.length) === 'chips'"
              class="chips"
            >
              <button
                v-for="o in options"
                :key="o.id"
                type="button"
                class="chip"
                :aria-pressed="selectedOf(group.id).includes(o.id) ? 'true' : 'false'"
                :disabled="readonly"
                @click="toggleChip(group.id, o.id, group.select === 'single')"
              >
                <span
                  v-if="selectedOf(group.id).includes(o.id)"
                  aria-hidden="true"
                >✓</span>
                {{ o.name }}
              </button>
            </div>
            <button
              v-else
              type="button"
              class="secondary"
              :disabled="readonly"
              @click="openSheet(group.id, $event)"
            >
              {{ selectedOf(group.id).length === 0 ? UI.quote.openSheet : options.filter((o) => selectedOf(group.id).includes(o.id)).map((o) => o.name).join(', ') }}
            </button>
            <ul
              v-if="pictured(group.id, options).length > 0"
              class="picked"
            >
              <li
                v-for="o in pictured(group.id, options)"
                :key="o.id"
              >
                <img
                  :src="optionImages[o.id]"
                  :alt="UI.pricing.optionImage(o.name)"
                >
                {{ o.name }}
              </li>
            </ul>
          </div>
          <template v-if="group.unit === 'per_count'">
            <label
              v-for="o in options.filter((x) => selectedOf(group.id).includes(x.id))"
              :key="o.id"
              class="field"
            >
              <span>{{ UI.quote.countOf(o.name) }}</span>
              <input
                type="text"
                inputmode="numeric"
                maxlength="3"
                :value="countOf(o.id)"
                :disabled="readonly"
                @input="onCount(o.id, $event)"
                @blur="onCountLeave(o.id, $event)"
              >
            </label>
          </template>
        </template>

        <fieldset
          v-if="choices.flags.length > 0"
          class="field"
        >
          <legend>{{ UI.quote.fields.flags }}</legend>
          <div class="chips">
            <label
              v-for="f in choices.flags"
              :key="f"
              class="chip"
            >
              <input
                type="checkbox"
                :checked="selectedFlags.includes(f)"
                :disabled="readonly"
                @change="toggleFlag(f)"
              >
              {{ f }}
            </label>
          </div>
        </fieldset>

        <div class="sizes">
          <div class="field">
            <label :for="`door-${index}-width`">{{ UI.quote.fields.width }}</label>
            <span class="unit-row">
              <input
                :id="`door-${index}-width`"
                type="text"
                inputmode="numeric"
                :value="widthText"
                :disabled="readonly"
                :aria-invalid="widthBad ? 'true' : undefined"
                :aria-describedby="widthBad ? `door-${index}-width-err` : undefined"
                @input="onWidth"
                @blur="emit('flush')"
              ><span class="unit">{{ UI.quote.unitMm }}</span>
            </span>
            <p
              v-if="widthBad"
              :id="`door-${index}-width-err`"
              class="err"
            >
              {{ widthError }}
            </p>
          </div>
          <div class="field">
            <label :for="`door-${index}-height`">{{ UI.quote.fields.height }}</label>
            <span class="unit-row">
              <input
                :id="`door-${index}-height`"
                type="text"
                inputmode="numeric"
                :value="heightText"
                :disabled="readonly"
                :aria-invalid="heightBad ? 'true' : undefined"
                :aria-describedby="heightBad ? `door-${index}-height-err` : undefined"
                @input="onHeight"
                @blur="emit('flush')"
              ><span class="unit">{{ UI.quote.unitMm }}</span>
            </span>
            <p
              v-if="heightBad"
              :id="`door-${index}-height-err`"
              class="err"
            >
              {{ heightError }}
            </p>
          </div>
        </div>

        <div
          v-for="b in choices.qtyBases"
          :key="b"
          class="field"
        >
          <label :for="`door-${index}-qty-${b}`">{{ UI.quote.fields.qty }} ({{ UI.pricing.basis[b] }})</label>
          <input
            :id="`door-${index}-qty-${b}`"
            type="text"
            inputmode="numeric"
            :value="qtyValue(b)"
            :disabled="readonly"
            :aria-invalid="qtyBad(b) ? 'true' : undefined"
            :aria-describedby="qtyBad(b) ? `door-${index}-qty-${b}-err` : `door-${index}-qty-${b}-hint`"
            @input="onQty(b, $event)"
            @blur="emit('flush')"
          >
          <p
            v-if="qtyBad(b)"
            :id="`door-${index}-qty-${b}-err`"
            class="err"
          >
            {{ qtyError(b) }}
          </p>
          <p
            v-else
            :id="`door-${index}-qty-${b}-hint`"
            class="hint"
          >
            {{ UI.quote.qtyHint }}
          </p>
        </div>

        <dl
          v-if="view.result"
          class="money"
        >
          <!-- 실측 추가금은 왜 올랐는지 보이게 소계 위에 적는다 -->
          <template
            v-for="(l, k) in view.result.items.filter((i) => i.kind === 'auto' && i.refId === door.productId)"
            :key="`size-${k}`"
          >
            <dt>{{ l.name }} × {{ l.quantity }}</dt>
            <dd>{{ fmt(l.amount) }}</dd>
          </template>
          <dt>{{ UI.quote.subtotal }}</dt>
          <dd>{{ fmt(view.result.subtotal) }}</dd>
          <template
            v-for="(p, k) in view.result.promos"
            :key="k"
          >
            <dt>{{ p.name }}</dt>
            <dd>{{ fmt(p.amount) }}</dd>
          </template>
          <dt>{{ UI.quote.net }}</dt>
          <dd>{{ fmt(view.result.net) }}</dd>
        </dl>

        <ul
          v-if="view.issues.length > 0"
          class="issues"
        >
          <li
            v-for="(issue, k) in view.issues"
            :key="k"
            class="err"
          >
            {{ issue.message }}
          </li>
        </ul>

        <div class="door-actions">
          <button
            :id="`door-${index}-up`"
            type="button"
            class="secondary"
            :aria-disabled="first ? 'true' : undefined"
            :aria-label="UI.quote.moveUpLabel(UI.quote.headTitle(index + 1, door.label))"
            :disabled="readonly"
            @click="moveBy(-1)"
          >
            {{ UI.quote.moveUp }}
          </button>
          <button
            :id="`door-${index}-down`"
            type="button"
            class="secondary"
            :aria-disabled="last ? 'true' : undefined"
            :aria-label="UI.quote.moveDownLabel(UI.quote.headTitle(index + 1, door.label))"
            :disabled="readonly"
            @click="moveBy(1)"
          >
            {{ UI.quote.moveDown }}
          </button>
          <button
            type="button"
            class="secondary danger"
            :disabled="readonly"
            @click="emit('remove')"
          >
            {{ UI.quote.remove }}
          </button>
        </div>
      </div>
    </Teleport>

    <PickSheet
      v-if="sheetGroupInfo !== null"
      :title="UI.quote.pickOption(sheetGroupInfo.name)"
      :items="sheetItems"
      :selected="selectedOf(sheetGroupInfo.id)"
      :multi="sheetGroupInfo.select === 'multi'"
      @pick="onSheetPick"
      @close="onSheetClose"
    />
  </li>
</template>

<style scoped>
.picked {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
}

.picked li {
  display: flex;
  align-items: center;
  gap: 6px;
}

.picked img {
  width: 40px;
  height: 40px;
  object-fit: cover;
  border-radius: 6px;
  border: 1px solid var(--edge);
}

.door {
  box-sizing: border-box;
  border: 1px solid var(--edge);
  border-radius: 20px;
  background: var(--card);
  overflow: hidden;
}

.door + .door {
  margin-top: 8px;
}

.head {
  box-sizing: border-box;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 4px 8px;
  width: 100%;
  min-height: 56px;
  margin: 0;
  padding: 12px 16px;
  border: 0;
  border-radius: 0;
  color: var(--ink);
  background: none;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.title {
  font-size: 18px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.sub {
  grid-column: 1 / -1;
  color: var(--mut);
  font-size: 14px;
  overflow-wrap: anywhere;
}

.draft-hint {
  grid-column: 1 / -1;
  margin: 0;
  color: var(--bad);
  font-size: 14px;
  font-weight: 600;
}

.sum {
  grid-column: 2;
  grid-row: 1;
  align-self: center;
  font-size: 16px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 0 16px 16px;
}

/* 편집 열로 옮겨 가면 카드 모양으로 감싼다 */
.body.panel {
  padding: 16px;
  border: 1px solid var(--edge);
  border-radius: 20px;
  background: var(--card);
}

.door.open {
  border-color: var(--main);
}

/* 새 가격표로 금액이 바뀐 문: 배경과 왼쪽 선으로 표시한다(글자는 낭독용 문장이 맡는다) */
.door.repriced {
  background: var(--soft);
  box-shadow: inset 3px 0 0 var(--main);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}

.field > span,
.field > label,
legend {
  font-size: 14px;
  color: var(--mut);
}

.req {
  margin-left: 6px;
  font-style: normal;
  color: var(--main);
  font-weight: 600;
}

input[type='text'],
select,
.secondary {
  box-sizing: border-box;
  width: 100%;
  min-height: 44px;
  margin: 0;
  padding: 0 12px;
  font: inherit;
  font-size: 16px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
}

input[aria-invalid='true'] {
  border-color: var(--bad);
}

input:focus-visible,
select:focus-visible {
  outline: 2px solid var(--main);
  outline-offset: 2px;
}

.secondary {
  text-align: left;
  font-weight: 600;
  cursor: pointer;
}

.sizes {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.unit-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.unit {
  color: var(--mut);
  white-space: nowrap;
}

input[inputmode='numeric'] {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  margin: 0;
  padding: 0 12px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
  font: inherit;
  cursor: pointer;
}

.chip[aria-pressed='true'],
.chip:has(input:checked) {
  background: var(--main);
  border-color: var(--main);
  color: #fff;
}

.chip input {
  width: 18px;
  height: 18px;
  margin: 0;
}

.chip:disabled,
.secondary:disabled,
input:disabled,
select:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.money {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 4px 12px;
  margin: 0;
}

.money dt {
  color: var(--mut);
}

.money dd {
  margin: 0;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.money dt:last-of-type,
.money dd:last-of-type {
  font-size: 18px;
  font-weight: 600;
  color: var(--ink);
}

.err {
  margin: 0;
  color: var(--bad);
  font-size: 14px;
}

.issues {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.hint {
  margin: 0;
  color: var(--mut);
  font-size: 14px;
}

.door-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.door-actions button {
  width: auto;
  min-width: 56px;
  min-height: 48px;
  padding: 0 16px;
  text-align: center;
}

.danger {
  color: var(--bad);
  border-color: var(--bad);
}
</style>
