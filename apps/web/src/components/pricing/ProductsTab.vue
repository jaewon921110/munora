<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { ask } from '../../lib/ask'
import { changedFields, docOptionVisible, templatePatch, templateValue } from '../../lib/pricing'
import { useMedia } from '../../lib/useMedia'
import { UI } from '../../messages'
import { usePricing, type ProductRow } from '../../stores/pricing'
import MoneyInput from './MoneyInput.vue'

// 상품 탭: 한 표(모든 폭). 1024px 미만에서는 이름·판매가·펼침 버튼만 보이고, 나머지 입력은 펼침 줄에 둔다.
const store = usePricing()

const narrow = useMedia('(max-width: 1199px)')

const colCount = computed(() => (narrow.value ? 2 : 10))

// 펼친 행(상품 id -> 펼침 여부)
const open = ref<Record<string, boolean>>({})
// 입력 오류 문구(키: `${상품 id}-열`). 값이 고쳐지면 지운다.
const errors = ref<Record<string, string>>({})

function setError(key: string, msg: string | null): void {
  const kept = Object.entries(errors.value).filter(([k]) => k !== key)
  errors.value = Object.fromEntries(msg === null ? kept : [...kept, [key, msg]])
}

// 숨긴 그룹은 연결 판정에서 뺀다(판정 A). 문서 비교는 이 행 모양으로 한다.
const hiddenGroups = computed(() => new Set(store.groups.filter((g) => g.hidden).map((g) => g.id)))

function ruleRow(p: ProductRow): Record<string, unknown> {
  const groupIds = store.links
    .filter((l) => l.product_id === p.id && !hiddenGroups.value.has(l.group_id))
    .map((l) => l.group_id)
  // 문서와 같은 집합: 연결과 무관하게 보이는 옵션(보이는 그룹 소속)
  const shown = new Set(store.options.filter((o) => docOptionVisible(o, hiddenGroups.value)).map((o) => o.id))
  const disabledIds = store.disabled
    .filter((d) => d.product_id === p.id && shown.has(d.option_id))
    .map((d) => d.option_id)
  return { ...p, group_ids: groupIds, disabled_option_ids: disabledIds }
}

// 최신 적용본과 비교한 고친 칸. 'new'는 적용본에 없는 행이다.
const changes = computed(() => {
  const out = new Map<string, Set<string> | 'new'>()
  for (const p of store.products) out.set(p.id, changedFields('products', ruleRow(p), store.published))
  return out
})

function isChanged(id: string, field: string): boolean {
  const c = changes.value.get(id)
  if (c === undefined) return false
  return c === 'new' ? field === 'name' : c.has(field)
}

// 이름 칸은 연결이 바뀐 것도 함께 표시한다.
function nameChanged(id: string): boolean {
  return isChanged(id, 'name') || isChanged(id, 'groups')
}

function statusOf(id: string): string {
  const s = store.status[`products:${id}`]
  if (s === 'saving') return UI.pricing.saving
  if (s === 'saved') return UI.pricing.saved
  if (s === 'error') return UI.pricing.saveFailed
  return ''
}

function statusClass(id: string): string {
  return store.status[`products:${id}`] === 'error' ? 'save-state error' : 'save-state'
}

// 저장 성공은 화면 전체 상태 줄에 알린다. 실패는 스토어가 알린다.
function done(ok: boolean): boolean {
  if (ok) store.say(UI.pricing.saveDone)
  return ok
}

function saveField(id: string, patch: Record<string, unknown>): Promise<boolean> {
  return store.update('products', id, patch).then(done)
}

// 판매가·원가 저장이 실패하면 칸을 다시 그려 저장된 값으로 되돌린다(MoneyInput은 스스로 되돌리지 않는다)
const rev = ref<Record<string, number>>({})
type MoneyField = 'price' | 'cost' | `${'width' | 'height'}_step_${'price' | 'cost'}`
function moneyKey(id: string, field: MoneyField): string {
  return `${field}-${id}-${rev.value[`${field}-${id}`] ?? 0}`
}
async function saveMoney(id: string, field: MoneyField, v: number | null): Promise<void> {
  if (!(await saveField(id, { [field]: v }))) rev.value = { ...rev.value, [`${field}-${id}`]: (rev.value[`${field}-${id}`] ?? 0) + 1 }
}

function onName(p: ProductRow, event: Event): void {
  const input = event.target as HTMLInputElement
  const v = input.value.trim()
  const key = `${p.id}-name`
  if (v === '') {
    setError(key, UI.pricing.nameInvalid)
    return
  }
  setError(key, null)
  if (v === p.name) return
  // 실패하면 저장된 이름으로 되돌린다
  void saveField(p.id, { name: v }).then((ok) => {
    if (!ok) input.value = store.products.find((r) => r.id === p.id)?.name ?? p.name
  })
}

function onLeaves(p: ProductRow, event: Event): void {
  const input = event.target as HTMLInputElement
  const v = input.value.trim()
  const key = `${p.id}-leaves`
  const n = /^\d+$/.test(v) ? Number(v) : 0
  if (n < 1 || n > 2147483647) {
    setError(key, UI.pricing.leavesInvalid)
    return
  }
  setError(key, null)
  if (n !== p.leaves) void saveField(p.id, { leaves: n })
}

// 기본 치수는 비우면 추가금이 없다
const SIDES = ['width', 'height'] as const
function onBase(p: ProductRow, side: (typeof SIDES)[number], event: Event): void {
  const input = event.target as HTMLInputElement
  const v = input.value.trim()
  const n = v === '' ? null : /^\d+$/.test(v) ? Number(v) : 0
  const key = `${p.id}-${side}_base_mm`
  if (n !== null && (n < 1 || n > 100000)) {
    setError(key, UI.pricing.sizeBaseInvalid)
    return
  }
  setError(key, null)
  const before = p[`${side}_base_mm`]
  if (n === before) return
  void saveField(p.id, { [`${side}_base_mm`]: n }).then((ok) => {
    if (!ok) input.value = before === null ? '' : String(before)
  })
}

// 체크 칸은 저장이 실패하면 원래 상태로 되돌린다(스토어는 값을 바꾸지 않는다).
async function setFlag(p: ProductRow, field: 'auto' | 'hidden', event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const ok = await saveField(p.id, { [field]: input.checked })
  if (!ok) input.checked = !input.checked
}

async function move(p: ProductRow, dir: -1 | 1): Promise<void> {
  const idx = store.products.findIndex((r) => r.id === p.id)
  if (idx + dir < 0 || idx + dir >= store.products.length) return
  const ok = await store.move('products', p.id, dir)
  // 같은 버튼에 포커스를 되돌린다(행이 옮겨져도 버튼은 같다)
  await nextTick()
  if (ok) document.getElementById(`product-${dir < 0 ? 'up' : 'down'}-${p.id}`)?.focus()
  if (ok) store.say(UI.pricing.saveDone)
}

function atEnd(idx: number, dir: -1 | 1): boolean {
  return idx + dir < 0 || idx + dir >= store.products.length
}

// 문 모양 선택: 그림 없음('')은 null로 저장한다. 실패하면 select를 원래 값으로 되돌린다.
async function onTemplate(p: ProductRow, event: Event): Promise<void> {
  const sel = event.target as HTMLSelectElement
  const ok = await saveField(p.id, templatePatch(sel.value))
  if (!ok) sel.value = templateValue(p.template_key)
}

async function addProduct(): Promise<void> {
  const id = await store.add('products', {
    name: UI.pricing.newProductName,
    price: 0,
    cost: null,
    leaves: 1,
    auto: false,
    hidden: false,
  })
  await nextTick()
  if (id !== null) document.getElementById(`product-name-${id}`)?.focus()
  else document.getElementById('product-add')?.focus()
}

// 삭제 뒤 포커스: 다음 행, 없으면 이전 행, 없으면 추가 버튼
async function removeProduct(p: ProductRow): Promise<void> {
  const idx = store.products.findIndex((r) => r.id === p.id)
  if (!(await ask(UI.pricing.confirmDelete(p.name)))) return
  const ok = await store.remove('products', p.id)
  await nextTick()
  if (!ok) {
    document.getElementById(`product-delete-${p.id}`)?.focus()
    return
  }
  const next = store.products[idx] ?? store.products[idx - 1]
  if (next !== undefined) document.getElementById(`product-name-${next.id}`)?.focus()
  else document.getElementById('product-add')?.focus()
  store.say(UI.pricing.saveDone)
}

function toggleOpen(id: string): void {
  open.value = { ...open.value, [id]: !open.value[id] }
}

function linked(productId: string, groupId: string): boolean {
  return store.links.some((l) => l.product_id === productId && l.group_id === groupId)
}

function isDisabled(productId: string, optionId: string): boolean {
  return store.disabled.some((d) => d.product_id === productId && d.option_id === optionId)
}

function optionsOf(groupId: string) {
  return store.options.filter((o) => o.group_id === groupId)
}

// 연결과 옵션 끄기는 실패하면 체크 칸을 되돌린다
async function toggleLink(p: ProductRow, groupId: string, event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const ok = done(await store.setLink(p.id, groupId, input.checked))
  if (!ok) input.checked = !input.checked
}

// 체크됨 = 이 상품에서 쓴다. 끄는 것은 setDisabled(off = true)다.
async function toggleUse(p: ProductRow, optionId: string, event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const ok = done(await store.setDisabled(p.id, optionId, !input.checked))
  if (!ok) input.checked = !input.checked
}

function expandId(id: string): string {
  return `product-expand-${id}`
}
</script>

<template>
  <div class="products-tab">
    <p
      v-if="store.products.length === 0 && !store.loading && !store.loadError"
      class="empty"
    >
      {{ UI.pricing.emptyProducts }}
    </p>

    <div class="table-wrap">
      <table
        v-if="store.products.length > 0"
        class="catalog-table"
      >
        <thead>
          <tr>
            <th
              v-if="!narrow"
              scope="col"
            >
              {{ UI.pricing.colOrder }}
            </th>
            <th
              scope="col"
            >
              {{ UI.pricing.colName }}
            </th>
            <th
              scope="col"
              class="num"
            >
              {{ UI.pricing.colPrice }}
            </th>
            <template v-if="!narrow">
              <th
                scope="col"
                class="num"
              >
                {{ UI.pricing.colCost }}
              </th>
              <th
                scope="col"
                class="num"
              >
                {{ UI.pricing.colLeaves }}
              </th>
              <th scope="col">
                {{ UI.pricing.colTemplate }}
              </th>
              <th scope="col">
                {{ UI.pricing.colAuto }}
              </th>
              <th scope="col">
                {{ UI.pricing.colHidden }}
              </th>
              <th scope="col">
                {{ UI.pricing.colStatus }}
              </th>
              <th scope="col">
                {{ UI.pricing.colDelete }}
              </th>
            </template>
          </tr>
        </thead>
        <tbody>
          <template
            v-for="(p, idx) in store.products"
            :key="p.id"
          >
            <tr>
              <td
                v-if="!narrow"
                class="order"
              >
                <button
                  :id="`product-up-${p.id}`"
                  type="button"
                  class="secondary"
                  :aria-label="UI.pricing.moveUpLabel(p.name)"
                  :aria-disabled="atEnd(idx, -1) || store.readonly ? 'true' : undefined"
                  :disabled="store.readonly"
                  @click="atEnd(idx, -1) ? undefined : move(p, -1)"
                >
                  {{ UI.pricing.moveUp }}
                </button>
                <button
                  :id="`product-down-${p.id}`"
                  type="button"
                  class="secondary"
                  :aria-label="UI.pricing.moveDownLabel(p.name)"
                  :aria-disabled="atEnd(idx, 1) || store.readonly ? 'true' : undefined"
                  :disabled="store.readonly"
                  @click="atEnd(idx, 1) ? undefined : move(p, 1)"
                >
                  {{ UI.pricing.moveDown }}
                </button>
              </td>
              <th
                scope="row"
                :class="{ changed: nameChanged(p.id) }"
              >
                <input
                  :id="`product-name-${p.id}`"
                  type="text"
                  maxlength="60"
                  class="name-input"
                  :value="p.name"
                  :aria-label="UI.pricing.colName"
                  :aria-invalid="errors[`${p.id}-name`] ? 'true' : undefined"
                  :aria-describedby="errors[`${p.id}-name`] ? `err-${p.id}-name` : undefined"
                  :disabled="store.readonly"
                  @change="onName(p, $event)"
                >
                <span
                  v-if="nameChanged(p.id)"
                  class="sr-only"
                >{{ UI.pricing.changedSr }}</span>
                <button
                  :id="expandId(p.id)"
                  type="button"
                  class="secondary expand"
                  :aria-expanded="open[p.id] ? 'true' : 'false'"
                  :aria-controls="`${expandId(p.id)}-row`"
                  :aria-label="narrow ? UI.pricing.moreLabel(p.name) : UI.pricing.expandLabel(p.name)"
                  @click="toggleOpen(p.id)"
                >
                  {{ narrow ? UI.pricing.moreFields : UI.pricing.expand }}
                </button>
                <span
                  v-if="errors[`${p.id}-name`]"
                  :id="`err-${p.id}-name`"
                  class="field-error"
                >{{ errors[`${p.id}-name`] }}</span>
              </th>
              <td class="num">
                <MoneyInput
                  :key="moneyKey(p.id, 'price')"
                  :model-value="p.price"
                  :label="`${p.name} ${UI.pricing.colPrice}`"
                  unit="won"
                  :changed="isChanged(p.id, 'price')"
                  :disabled="store.readonly"
                  @commit="(v) => saveMoney(p.id, 'price', v)"
                />
              </td>
              <template v-if="!narrow">
                <td class="num">
                  <MoneyInput
                    :key="moneyKey(p.id, 'cost')"
                    :model-value="p.cost"
                    :label="`${p.name} ${UI.pricing.colCost}`"
                    unit="won"
                    allow-empty
                    :changed="isChanged(p.id, 'cost')"
                    :disabled="store.readonly"
                    :aria-describedby="p.cost === null ? `cost-hint-${p.id}` : undefined"
                    @commit="(v) => saveMoney(p.id, 'cost', v)"
                  />
                  <span
                    v-if="p.cost === null"
                    class="estimate"
                    aria-hidden="true"
                  >{{ UI.pricing.estimate }}</span>
                  <span
                    v-if="p.cost === null"
                    :id="`cost-hint-${p.id}`"
                    class="sr-only"
                  >{{ UI.pricing.estimateHint }}</span>
                </td>
                <td class="num">
                  <input
                    type="text"
                    inputmode="numeric"
                    class="num-input"
                    :class="{ changed: isChanged(p.id, 'leaves') }"
                    :value="p.leaves"
                    :aria-label="`${p.name} ${UI.pricing.colLeaves}`"
                    :aria-invalid="errors[`${p.id}-leaves`] ? 'true' : undefined"
                    :aria-describedby="errors[`${p.id}-leaves`] ? `err-${p.id}-leaves` : undefined"
                    :disabled="store.readonly"
                    @change="onLeaves(p, $event)"
                  >
                  <span
                    v-if="errors[`${p.id}-leaves`]"
                    :id="`err-${p.id}-leaves`"
                    class="field-error"
                  >{{ errors[`${p.id}-leaves`] }}</span>
                  <span
                    v-if="isChanged(p.id, 'leaves')"
                    class="sr-only"
                  >{{ UI.pricing.changedSr }}</span>
                </td>
                <td>
                  <select
                    :value="templateValue(p.template_key)"
                    :aria-label="UI.pricing.templateLabel(p.name)"
                    :disabled="store.readonly"
                    @change="onTemplate(p, $event)"
                  >
                    <option
                      v-for="(label, key) in UI.pricing.templateNames"
                      :key="key"
                      :value="key"
                    >
                      {{ label }}
                    </option>
                  </select>
                </td>
                <td :class="{ changed: isChanged(p.id, 'auto') }">
                  <input
                    type="checkbox"
                    :checked="p.auto"
                    :aria-label="`${p.name} ${UI.pricing.auto}`"
                    :disabled="store.readonly"
                    @change="setFlag(p, 'auto', $event)"
                  >
                  <span
                    v-if="isChanged(p.id, 'auto')"
                    class="sr-only"
                  >{{ UI.pricing.changedSr }}</span>
                </td>
                <td :class="{ changed: isChanged(p.id, 'hidden') }">
                  <input
                    type="checkbox"
                    :checked="p.hidden"
                    :aria-label="`${p.name} ${UI.pricing.hidden}`"
                    :disabled="store.readonly"
                    @change="setFlag(p, 'hidden', $event)"
                  >
                  <span
                    v-if="isChanged(p.id, 'hidden')"
                    class="sr-only"
                  >{{ UI.pricing.changedSr }}</span>
                </td>
                <td>
                  <span
                    :class="statusClass(p.id)"
                    aria-hidden="true"
                  >{{ statusOf(p.id) }}</span>
                </td>
                <td>
                  <button
                    :id="`product-delete-${p.id}`"
                    type="button"
                    class="secondary"
                    :aria-label="`${p.name} ${UI.pricing.deleteRow}`"
                    :disabled="store.readonly"
                    @click="removeProduct(p)"
                  >
                    {{ UI.pricing.deleteRow }}
                  </button>
                </td>
              </template>
            </tr>

            <tr
              v-if="open[p.id]"
              :id="`${expandId(p.id)}-row`"
              class="expand-row"
            >
              <td :colspan="colCount">
                <div
                  v-if="narrow"
                  class="narrow-fields"
                >
                  <div class="order">
                    <button
                      :id="`product-up-${p.id}`"
                      type="button"
                      class="secondary"
                      :aria-label="UI.pricing.moveUpLabel(p.name)"
                      :aria-disabled="atEnd(idx, -1) || store.readonly ? 'true' : undefined"
                      :disabled="store.readonly"
                      @click="atEnd(idx, -1) ? undefined : move(p, -1)"
                    >
                      {{ UI.pricing.moveUp }}
                    </button>
                    <button
                      :id="`product-down-${p.id}`"
                      type="button"
                      class="secondary"
                      :aria-label="UI.pricing.moveDownLabel(p.name)"
                      :aria-disabled="atEnd(idx, 1) || store.readonly ? 'true' : undefined"
                      :disabled="store.readonly"
                      @click="atEnd(idx, 1) ? undefined : move(p, 1)"
                    >
                      {{ UI.pricing.moveDown }}
                    </button>
                  </div>
                  <div class="narrow-field">
                    <span class="field-name">{{ UI.pricing.colCost }}</span>
                    <MoneyInput
                      :key="moneyKey(p.id, 'cost')"
                      :model-value="p.cost"
                      :label="`${p.name} ${UI.pricing.colCost}`"
                      unit="won"
                      allow-empty
                      :changed="isChanged(p.id, 'cost')"
                      :disabled="store.readonly"
                      :aria-describedby="p.cost === null ? `cost-hint-${p.id}` : undefined"
                      @commit="(v) => saveMoney(p.id, 'cost', v)"
                    />
                    <span
                      v-if="p.cost === null"
                      class="estimate"
                      aria-hidden="true"
                    >{{ UI.pricing.estimate }}</span>
                    <span
                      v-if="p.cost === null"
                      :id="`cost-hint-${p.id}`"
                      class="sr-only"
                    >{{ UI.pricing.estimateHint }}</span>
                  </div>
                  <div class="narrow-field">
                    <span class="field-name">{{ UI.pricing.colLeaves }}</span>
                    <input
                      type="text"
                      inputmode="numeric"
                      class="num-input"
                      :class="{ changed: isChanged(p.id, 'leaves') }"
                      :value="p.leaves"
                      :aria-label="`${p.name} ${UI.pricing.colLeaves}`"
                      :aria-invalid="errors[`${p.id}-leaves`] ? 'true' : undefined"
                      :aria-describedby="errors[`${p.id}-leaves`] ? `err-${p.id}-leaves` : undefined"
                      :disabled="store.readonly"
                      @change="onLeaves(p, $event)"
                    >
                    <span
                      v-if="errors[`${p.id}-leaves`]"
                      :id="`err-${p.id}-leaves`"
                      class="field-error"
                    >{{ errors[`${p.id}-leaves`] }}</span>
                    <span
                      v-if="isChanged(p.id, 'leaves')"
                      class="sr-only"
                    >{{ UI.pricing.changedSr }}</span>
                  </div>
                  <div class="narrow-field">
                    <span class="field-name">{{ UI.pricing.colTemplate }}</span>
                    <select
                      :value="templateValue(p.template_key)"
                      :aria-label="UI.pricing.templateLabel(p.name)"
                      :disabled="store.readonly"
                      @change="onTemplate(p, $event)"
                    >
                      <option
                        v-for="(label, key) in UI.pricing.templateNames"
                        :key="key"
                        :value="key"
                      >
                        {{ label }}
                      </option>
                    </select>
                  </div>
                  <label
                    class="narrow-check"
                    :class="{ changed: isChanged(p.id, 'auto') }"
                  >
                    <input
                      type="checkbox"
                      :checked="p.auto"
                      :disabled="store.readonly"
                      @change="setFlag(p, 'auto', $event)"
                    >
                    {{ UI.pricing.colAuto }}
                    <span
                      v-if="isChanged(p.id, 'auto')"
                      class="sr-only"
                    >{{ UI.pricing.changedSr }}</span>
                  </label>
                  <label
                    class="narrow-check"
                    :class="{ changed: isChanged(p.id, 'hidden') }"
                  >
                    <input
                      type="checkbox"
                      :checked="p.hidden"
                      :disabled="store.readonly"
                      @change="setFlag(p, 'hidden', $event)"
                    >
                    {{ UI.pricing.colHidden }}
                    <span
                      v-if="isChanged(p.id, 'hidden')"
                      class="sr-only"
                    >{{ UI.pricing.changedSr }}</span>
                  </label>
                  <span
                    :class="statusClass(p.id)"
                    aria-hidden="true"
                  >{{ statusOf(p.id) }}</span>
                  <button
                    :id="`product-delete-${p.id}`"
                    type="button"
                    class="secondary"
                    :aria-label="`${p.name} ${UI.pricing.deleteRow}`"
                    :disabled="store.readonly"
                    @click="removeProduct(p)"
                  >
                    {{ UI.pricing.deleteRow }}
                  </button>
                </div>

                <fieldset class="link-group size-extra">
                  <legend>{{ UI.pricing.sizeLegend }}</legend>
                  <p class="hint">
                    {{ UI.pricing.sizeHint }}
                  </p>
                  <div
                    v-for="side in SIDES"
                    :key="side"
                    class="size-row"
                  >
                    <span class="field-name">{{ UI.pricing.sizeSides[side] }}</span>
                    <label>
                      {{ UI.pricing.sizeBase }}
                      <input
                        type="text"
                        inputmode="numeric"
                        class="num-input"
                        :class="{ changed: isChanged(p.id, `${side}_base_mm`) }"
                        :value="p[`${side}_base_mm`] ?? ''"
                        :aria-label="`${p.name} ${UI.pricing.sizeSides[side]} ${UI.pricing.sizeBase}`"
                        :aria-invalid="errors[`${p.id}-${side}_base_mm`] ? 'true' : undefined"
                        :disabled="store.readonly"
                        @change="onBase(p, side, $event)"
                      >
                    </label>
                    <span
                      v-if="errors[`${p.id}-${side}_base_mm`]"
                      class="field-error"
                      role="alert"
                    >{{ errors[`${p.id}-${side}_base_mm`] }}</span>
                    <span
                      v-for="money in ['price', 'cost'] as const"
                      :key="money"
                      class="size-money"
                    >
                      <span aria-hidden="true">{{ UI.pricing.sizeStep[money] }}</span>
                      <MoneyInput
                        :key="moneyKey(p.id, `${side}_step_${money}`)"
                        :model-value="p[`${side}_step_${money}`]"
                        :label="`${p.name} ${UI.pricing.sizeSides[side]} ${UI.pricing.sizeStep[money]}`"
                        unit="won"
                        allow-empty
                        :changed="isChanged(p.id, `${side}_step_${money}`)"
                        :disabled="store.readonly"
                        @commit="(v) => saveMoney(p.id, `${side}_step_${money}`, v)"
                      />
                    </span>
                  </div>
                </fieldset>

                <fieldset class="link-group">
                  <legend>{{ UI.pricing.groupsLegend }}</legend>
                  <p
                    v-if="store.groups.length === 0"
                    class="empty"
                  >
                    {{ UI.pricing.noGroups }}
                  </p>
                  <div
                    v-for="g in store.groups"
                    :key="g.id"
                    class="link-item"
                  >
                    <label>
                      <input
                        type="checkbox"
                        :checked="linked(p.id, g.id)"
                        :disabled="store.readonly"
                        @change="toggleLink(p, g.id, $event)"
                      >
                      {{ g.name }}<span v-if="g.hidden"> {{ UI.pricing.hiddenSuffix }}</span>
                    </label>
                    <ul
                      v-if="linked(p.id, g.id) && optionsOf(g.id).length > 0"
                      class="option-list"
                    >
                      <li
                        v-for="o in optionsOf(g.id)"
                        :key="o.id"
                      >
                        <label>
                          <input
                            type="checkbox"
                            :checked="!isDisabled(p.id, o.id)"
                            :aria-label="UI.pricing.useLabel(p.name, o.name)"
                            :disabled="store.readonly"
                            @change="toggleUse(p, o.id, $event)"
                          >
                          {{ o.name }}<span v-if="o.hidden"> {{ UI.pricing.hiddenSuffix }}</span>
                          · {{ UI.pricing.useInProduct }}
                        </label>
                      </li>
                    </ul>
                  </div>
                </fieldset>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>

    <button
      id="product-add"
      type="button"
      class="secondary add"
      :disabled="store.readonly"
      @click="addProduct"
    >
      {{ UI.pricing.addProduct }}
    </button>
  </div>
</template>

<style scoped>
.size-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
}
</style>
