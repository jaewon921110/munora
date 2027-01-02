<script setup lang="ts">
import { QUOTE_LIMITS, type PriceList, type QuoteInput } from '@munora/pricing'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { ask } from '../../lib/ask'
import { MONEY_MAX, lineKey, newLineId, parseCostDraft, parseCount, parseRange, shiftDrafts, type ItemCosts } from '../../lib/quote'
import { listWorkItems, type WorkItem } from '../../lib/workItems'
import { UI } from '../../messages'

// 계약 항목: 출장 지역, 직접 입력 줄(이름·수량·단가, 원가는 can.cost일 때만), 상담자 할인율.
// 편집은 모두 page에 올린다(edit에 입력을 바꾸는 함수를, cost에 줄 키와 원가를 넘긴다).
// costs는 줄 키 → 원가이고 canCost가 아니면 비어 있다.
const props = defineProps<{
  input: QuoteInput
  costs: ItemCosts
  notice: string
  doc: PriceList
  readonly: boolean
  canCost: boolean
}>()
const emit = defineEmits<{
  edit: [fn: (input: QuoteInput) => void]
  cost: [key: string, value: number | null]
  flush: []
  draft: [bad: boolean]
  // 단위(문당·현장당)가 바뀐 청구 줄이 있다. 서버가 서명을 받지 않는다
  stale: [stale: boolean]
}>()

const MAX_CUSTOM = QUOTE_LIMITS.maxCustom
const fmt = (n: number) => `${n.toLocaleString('ko-KR')}${UI.pricing.unitWon}`

type Field = 'qty' | 'price' | 'cost'

// 칸 글자. 숫자가 아닌 글자는 여기에 남고 오류로 본다. 적용된 값(마지막 유효 값)은 입력에 그대로 있다.
// 키: 'discount' 또는 `${줄 번호}:${필드}`
const drafts = ref<Record<string, string>>({})

function parseField(field: Field, text: string): number | 'clear' | null {
  if (field === 'qty') return parseRange(text, 1, QUOTE_LIMITS.maxMm)
  if (field === 'price') return parseRange(text, 0, MONEY_MAX)
  return parseCostDraft(text)
}

function isBad(key: string): boolean {
  const text = drafts.value[key]
  if (text === undefined) return false
  if (key === 'discount') return parseCount(text, 100) === null
  return parseField(key.split(':')[1] as Field, text) === null
}

function textOf(key: string, applied: string): string {
  return drafts.value[key] ?? applied
}

const discountBad = computed(() => isBad('discount'))
const draftBad = computed(() => Object.keys(drafts.value).some((key) => isBad(key)))
// 입력 객체가 바뀌면(불러오기·다시 계산) 칸 글자를 버린다. 편집은 같은 객체를 고치므로 여기서 지워지지 않는다.
watch(
  () => props.input,
  () => {
    drafts.value = {}
  },
)
// 원가 칸이 사라지면 남은 글자도 버린다
watch(
  () => props.canCost,
  (can) => {
    if (can) return
    drafts.value = Object.fromEntries(Object.entries(drafts.value).filter(([key]) => !key.endsWith(':cost')))
  },
)
watch(draftBad, (bad) => emit('draft', bad), { immediate: true })
onBeforeUnmount(() => emit('draft', false))

// 적용된 값 글자와 오류 문장(빈 원가는 '아직 입력하지 않은 칸')
function qtyError(i: number): string {
  return UI.quote.countInvalidKept(String(props.input.custom[i].qty))
}
function priceError(i: number): string {
  return UI.quote.countInvalidKept(fmt(props.input.custom[i].price))
}
const costOf = (i: number) => props.costs[lineKey(props.input.custom[i])] ?? null
function costError(i: number): string {
  const c = costOf(i)
  return c == null ? UI.quote.countInvalidEmpty : UI.quote.countInvalidKept(fmt(c))
}

function setPay(pay: 'cash' | 'card'): void {
  emit('edit', (input) => {
    input.pay = pay
  })
  emit('flush')
}

function setArea(e: Event): void {
  const v = (e.target as HTMLSelectElement).value
  emit('edit', (input) => {
    input.areaId = v === '' ? null : v
  })
  emit('flush')
}

function setDiscount(e: Event): void {
  const text = (e.target as HTMLInputElement).value
  drafts.value = { ...drafts.value, discount: text }
  const n = parseCount(text, 100)
  if (n === null) return
  emit('edit', (input) => {
    input.discountPct = n
  })
}

function setName(i: number, e: Event): void {
  const text = (e.target as HTMLInputElement).value
  emit('edit', (input) => {
    input.custom[i].name = text
  })
}

// 수량·단가·원가 칸. 맞는 글자만 입력에 넣는다. 원가 빈 칸은 원가 없음(null)이다.
function setNumber(i: number, field: Field, e: Event): void {
  const key = `${i}:${field}`
  const text = (e.target as HTMLInputElement).value
  drafts.value = { ...drafts.value, [key]: text }
  const parsed = parseField(field, text)
  if (parsed === null) return
  if (field === 'cost') {
    emit('cost', lineKey(props.input.custom[i]), parsed === 'clear' ? null : parsed)
    return
  }
  emit('edit', (input) => {
    if (typeof parsed !== 'number') return
    if (field === 'qty') input.custom[i].qty = parsed
    else input.custom[i].price = parsed
  })
}

// 원가 칸을 벗어나면 적은 글자 대신 저장된 값을 보인다(다른 곳에서 고친 값으로 바뀔 수 있다)
function leaveCost(i: number): void {
  const key = `${i}:cost`
  if (!isBad(key)) {
    drafts.value = Object.fromEntries(Object.entries(drafts.value).filter(([k]) => k !== key))
  }
  emit('flush')
}

function addRow(): void {
  emit('edit', (input) => {
    input.custom.push({ id: newLineId(), name: '', qty: 1, price: 0 })
  })
  emit('flush')
}

// 청구 항목(작업 항목 0050). 고르면 직접 입력 줄이 되고, 금액·수량은 그 줄에서 고친다.
const billable = ref<WorkItem[]>([])
const billableFailed = ref(false)
onMounted(async () => {
  try {
    billable.value = (await listWorkItems()).filter((w) => w.billed)
  } catch {
    billableFailed.value = true
  }
})
const picked = (id: string) => props.input.custom.some((c) => c.item === id)
// 고른 뒤에 문당·현장당이 바뀐 줄은 서명할 수 없다
const unitChanged = (line: QuoteInput['custom'][number]) =>
  billable.value.some((w) => w.id === line.item && (w.unit === 'door') !== (line.perDoor === true))
watch(() => props.input.custom.some(unitChanged), (stale) => emit('stale', stale), { immediate: true })

async function toggleItem(item: WorkItem, e: Event): Promise<void> {
  const box = e.target as HTMLInputElement
  if (!box.checked) {
    if (!(await removeRow(props.input.custom.findIndex((c) => c.item === item.id)))) box.checked = true
    return
  }
  const perDoor = item.unit === 'door'
  emit('edit', (input) => {
    const qty = perDoor ? Math.max(1, input.doors.length) : 1
    input.custom.push({ name: item.name, qty, price: item.amount, item: item.id, ...(perDoor ? { perDoor } : {}) })
  })
  emit('flush')
}

// 줄을 지우면 칸 글자도 버린다(줄 번호가 바뀌므로).
async function removeRow(i: number): Promise<boolean> {
  // 적은 것이 있는 줄만 묻는다. 청구 항목을 고른 그대로면 묻지 않는다.
  const line = props.input.custom[i]
  const untouched = billable.value.some((w) => w.id === line.item && w.name === line.name && w.amount === line.price)
  if (!untouched && (line.name !== '' || line.price !== 0) && !(await ask(UI.quote.contract.confirmRemove))) return false
  drafts.value = shiftDrafts(drafts.value, i)
  emit('edit', (input) => {
    input.custom.splice(i, 1)
  })
  emit('flush')
  return true
}
</script>

<template>
  <section
    class="contract"
    aria-labelledby="contract-title"
  >
    <h2
      id="contract-title"
      tabindex="-1"
    >
      {{ UI.quote.contract.title }}
    </h2>

    <div class="field">
      <label for="contract-area">{{ UI.quote.contract.area }}</label>
      <select
        id="contract-area"
        :value="input.areaId ?? ''"
        :disabled="readonly"
        @change="setArea"
      >
        <option value="">
          {{ UI.quote.contract.areaNone }}
        </option>
        <option
          v-for="a in doc.areas"
          :key="a.id"
          :value="a.id"
        >
          {{ a.name }} ({{ fmt(a.fee) }})
        </option>
      </select>
    </div>

    <fieldset
      v-if="billable.length || billableFailed"
      class="billable"
      :disabled="readonly"
    >
      <legend>{{ UI.quote.contract.billed }}</legend>
      <p
        v-if="billableFailed"
        class="notice"
      >
        {{ UI.quote.contract.billedFailed }}
      </p>
      <label
        v-for="item in billable"
        :key="item.id"
        class="check-row"
      >
        <input
          type="checkbox"
          :checked="picked(item.id)"
          :disabled="!picked(item.id) && input.custom.length >= MAX_CUSTOM"
          @change="toggleItem(item, $event)"
        >
        {{ item.name }} ({{ UI.workItems.units[item.unit] }} {{ fmt(item.amount) }})
      </label>
    </fieldset>

    <div class="custom">
      <h3>{{ UI.quote.contract.custom }}</h3>
      <p
        v-if="input.custom.length === 0"
        class="notice"
      >
        {{ UI.quote.contract.customEmpty }}
      </p>
      <ol class="lines">
        <li
          v-for="(line, i) in input.custom"
          :key="i"
          class="line"
        >
          <div class="field">
            <label :for="`custom-${i}-name`">{{ UI.quote.contract.customName }}</label>
            <input
              :id="`custom-${i}-name`"
              type="text"
              maxlength="60"
              :value="line.name"
              :readonly="line.item !== undefined"
              :disabled="readonly"
              @input="setName(i, $event)"
              @blur="emit('flush')"
            >
            <p
              v-if="unitChanged(line)"
              class="err"
            >
              {{ UI.quote.contract.unitChanged }}
            </p>
          </div>
          <div class="nums">
            <div class="field">
              <label :for="`custom-${i}-qty`">{{ UI.quote.contract.customQty }}</label>
              <input
                :id="`custom-${i}-qty`"
                type="text"
                inputmode="numeric"
                :value="textOf(`${i}:qty`, String(line.qty))"
                :readonly="line.perDoor"
                :disabled="readonly"
                :aria-invalid="isBad(`${i}:qty`) ? 'true' : undefined"
                :aria-describedby="isBad(`${i}:qty`) ? `custom-${i}-qty-err` : undefined"
                @input="setNumber(i, 'qty', $event)"
                @blur="emit('flush')"
              >
              <p
                v-if="isBad(`${i}:qty`)"
                :id="`custom-${i}-qty-err`"
                class="err"
              >
                {{ qtyError(i) }}
              </p>
            </div>
            <div class="field">
              <label :for="`custom-${i}-price`">{{ UI.quote.contract.customPrice }}</label>
              <span class="unit-row">
                <input
                  :id="`custom-${i}-price`"
                  type="text"
                  inputmode="numeric"
                  :value="textOf(`${i}:price`, String(line.price))"
                  :disabled="readonly"
                  :aria-invalid="isBad(`${i}:price`) ? 'true' : undefined"
                  :aria-describedby="isBad(`${i}:price`) ? `custom-${i}-price-err` : undefined"
                  @input="setNumber(i, 'price', $event)"
                  @blur="emit('flush')"
                ><span class="unit">{{ UI.pricing.unitWon }}</span>
              </span>
              <p
                v-if="isBad(`${i}:price`)"
                :id="`custom-${i}-price-err`"
                class="err"
              >
                {{ priceError(i) }}
              </p>
            </div>
            <div
              v-if="canCost"
              class="field"
            >
              <label :for="`custom-${i}-cost`">{{ UI.quote.contract.customCost }}</label>
              <span class="unit-row">
                <input
                  :id="`custom-${i}-cost`"
                  type="text"
                  inputmode="numeric"
                  :value="textOf(`${i}:cost`, costOf(i) === null ? '' : String(costOf(i)))"
                  :disabled="readonly"
                  :aria-invalid="isBad(`${i}:cost`) ? 'true' : undefined"
                  :aria-describedby="isBad(`${i}:cost`) ? `custom-${i}-cost-err` : `custom-${i}-cost-hint`"
                  @input="setNumber(i, 'cost', $event)"
                  @blur="leaveCost(i)"
                ><span class="unit">{{ UI.pricing.unitWon }}</span>
              </span>
              <p
                v-if="isBad(`${i}:cost`)"
                :id="`custom-${i}-cost-err`"
                class="err"
              >
                {{ costError(i) }}
              </p>
              <p
                v-else
                :id="`custom-${i}-cost-hint`"
                class="hint"
              >
                {{ UI.quote.contract.customCostHint }}
              </p>
            </div>
          </div>
          <button
            type="button"
            class="secondary danger"
            :disabled="readonly"
            @click="removeRow(i)"
          >
            {{ UI.quote.contract.customRemove }}
          </button>
        </li>
      </ol>
      <p
        v-if="notice !== ''"
        class="err"
        role="alert"
      >
        {{ notice }}
      </p>
      <button
        type="button"
        class="secondary"
        :disabled="readonly || input.custom.length >= MAX_CUSTOM"
        @click="addRow"
      >
        {{ UI.quote.contract.customAdd }}
      </button>
    </div>

    <div class="field">
      <label for="contract-discount">{{ UI.quote.contract.discount }}</label>
      <span class="unit-row">
        <input
          id="contract-discount"
          type="text"
          inputmode="numeric"
          :value="textOf('discount', String(input.discountPct))"
          :disabled="readonly"
          :aria-invalid="discountBad ? 'true' : undefined"
          :aria-describedby="discountBad ? 'contract-discount-err' : undefined"
          @input="setDiscount"
          @blur="emit('flush')"
        ><span class="unit">{{ UI.quote.contract.unitPct }}</span>
      </span>
      <p
        v-if="discountBad"
        id="contract-discount-err"
        class="err"
      >
        {{ UI.quote.countInvalidKept(`${input.discountPct}${UI.quote.contract.unitPct}`) }}
      </p>
      <p
        v-else-if="input.discountPct > doc.settings.maxDiscountPct"
        class="hint"
      >
        {{ UI.quote.contract.discountCap(doc.settings.maxDiscountPct) }}
      </p>
    </div>

    <fieldset
      class="pay"
      :disabled="readonly"
    >
      <legend>{{ UI.quote.contract.pay }}</legend>
      <label
        v-for="(label, key) in UI.quote.contract.pays"
        :key="key"
        class="check-row"
      >
        <input
          type="radio"
          name="contract-pay"
          :value="key"
          :checked="(input.pay ?? 'card') === key"
          @change="setPay(key)"
        >
        {{ label }}
      </label>
    </fieldset>
  </section>
</template>

<style scoped>
.pay {
  margin: 0;
  padding: 0;
  border: 0;
}

.contract {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-top: 24px;
}

h2 {
  margin: 0;
  font-size: 18px;
  line-height: 1.3;
}

h3 {
  margin: 0 0 8px;
  font-size: 16px;
  line-height: 1.3;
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

.field > label {
  font-size: 14px;
  color: var(--mut);
}

.billable {
  margin: 0;
  padding: 0;
  border: 0;
}

.billable legend {
  margin-bottom: 4px;
  font-weight: 700;
}

.billable label {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
}

.lines {
  list-style: none;
  margin: 0 0 8px;
  padding: 0;
}

.line {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
  padding: 12px;
  border: 1px solid var(--edge);
  border-radius: 20px;
  background: var(--card);
}

.nums {
  display: grid;
  grid-template-columns: 1fr;
  gap: 8px;
}

@media (min-width: 768px) {
  .nums {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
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
select:focus-visible,
.secondary:focus-visible {
  outline: 2px solid var(--main);
  outline-offset: 2px;
}

.secondary {
  width: auto;
  min-height: 48px;
  padding: 0 16px;
  font-weight: 600;
  cursor: pointer;
}

.danger {
  color: var(--bad);
  border-color: var(--bad);
}

input[inputmode='numeric'] {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

input:disabled,
select:disabled,
.secondary:disabled {
  opacity: 0.6;
  cursor: not-allowed;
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

.err {
  margin: 0;
  color: var(--bad);
  font-size: 14px;
}

.hint,
.notice {
  margin: 0;
  color: var(--mut);
  font-size: 14px;
}
</style>
