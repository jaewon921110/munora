<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { ask } from '../../lib/ask'
import { promoKindPatch, unitPatch } from '../../lib/pricing'
import { UI } from '../../messages'
import { usePricing, type AutoItemRow, type PromoRow } from '../../stores/pricing'
import MoneyInput from './MoneyInput.vue'

// 할인·자동 항목 표의 칸 하나(넓은 화면은 td, 좁은 화면은 펼침 줄의 칸에 담는다).
// 칸 모양과 동작은 이 파일에서만 정해서 두 폭이 어긋나지 않게 한다. 바뀐 칸 표시는 부모가 준 변경 목록으로 한다.
const props = defineProps<{
  kind: 'promo_rules' | 'auto_items'
  row: PromoRow | AutoItemRow
  field: 'kind' | 'value' | 'rule' | 'price' | 'cost' | 'hidden' | 'order' | 'status' | 'delete'
  changes: Set<string> | 'new'
}>()

const store = usePricing()
const PROMO_KINDS = ['amount', 'percent'] as const
const UNITS = ['fixed', 'per_qty', 'per_length', 'percent'] as const
const BASES = ['leaves', 'handle_leaves', 'panes'] as const

const promo = computed<PromoRow | null>(() => (props.kind === 'promo_rules' ? (props.row as PromoRow) : null))
const auto = computed<AutoItemRow | null>(() => (props.kind === 'auto_items' ? (props.row as AutoItemRow) : null))
const prefix = computed(() => (props.kind === 'promo_rules' ? 'promo' : 'auto'))
// 순서 이동과 삭제 뒤 포커스가 쓰는 같은 종류의 목록
const list = computed<{ id: string; name: string }[]>(() => (props.kind === 'promo_rules' ? store.promos : store.autoItems))
const at = computed(() => list.value.findIndex((r) => r.id === props.row.id))

function atEnd(dir: -1 | 1): boolean {
  return at.value + dir < 0 || at.value + dir >= list.value.length
}

// 이 칸들 중 하나라도 바뀌었는지(새 행은 이름만 바뀐 것으로 본다)
function on(...keys: string[]): boolean {
  const c = props.changes
  if (c === 'new') return false
  return keys.some((k) => c.has(k))
}

// 금액 칸: 정액 값·정률 값·자동 항목 판매가 중 하나. 정률이면 % 입력이다(판정 10).
const moneyKey = computed(() => {
  if (promo.value) return promo.value.kind === 'percent' ? 'percent' : 'amount_won'
  return 'price'
})
const moneyValue = computed<number | null>(() => {
  if (promo.value) return promo.value.kind === 'percent' ? promo.value.percent : promo.value.amount_won
  return auto.value?.price ?? null
})
const moneyUnit = computed<'won' | 'pct'>(() => {
  const pct = promo.value ? promo.value.kind === 'percent' : auto.value?.unit === 'percent'
  return pct ? 'pct' : 'won'
})
const moneyLabel = computed(() => `${props.row.name} ${promo.value ? UI.pricing.colValue : UI.pricing.colPrice}`)
const moneyChanged = computed(() => (promo.value ? on('amount_won', 'percent') : on('price')))

const statusKey = computed(() => `${props.kind}:${props.row.id}`)
const statusText = computed(() => {
  const s = store.status[statusKey.value]
  if (s === 'saving') return UI.pricing.saving
  if (s === 'saved') return UI.pricing.saved
  if (s === 'error') return UI.pricing.saveFailed
  return ''
})
const statusClass = computed(() => (store.status[statusKey.value] === 'error' ? 'save-state error' : 'save-state'))

// 저장 성공은 화면 전체 상태 줄에 알린다. 실패는 스토어가 알린다.
function done(ok: boolean): boolean {
  if (ok) store.say(UI.pricing.saveDone)
  return ok
}

function save(patch: Record<string, unknown>): Promise<boolean> {
  return store.update(props.kind, props.row.id, patch).then(done)
}

// 단위가 바뀌면 값의 뜻이 바뀌므로 0으로 둔다.
async function onKind(event: Event): Promise<void> {
  const sel = event.target as HTMLSelectElement
  const p = promo.value
  if (p === null) return
  const kind = sel.value === 'percent' ? 'percent' : 'amount'
  const ok = await save(promoKindPatch(kind, 0))
  if (!ok) sel.value = p.kind
}

// 저장이 실패하면 금액 칸을 다시 그려 저장된 값으로 되돌린다
const rev = ref(0)
async function saveMoney(patch: Record<string, unknown>): Promise<void> {
  if (!(await save(patch))) rev.value += 1
}

function onMoney(v: number | null): void {
  if (v === null) return
  void saveMoney({ [moneyKey.value]: v })
}

// 규칙 종류를 바꿀 때는 단위와 수량 기준을 한 번에 보낸다. 실패하면 select를 원래 값으로 되돌린다.
// 비율 경계(비율 ↔ 그 밖)를 넘으면 판매가·원가의 뜻이 바뀌므로 0·비움을 같은 한 번의 저장에 함께 보낸다.
async function onRule(event: Event): Promise<void> {
  const sel = event.target as HTMLSelectElement
  const a = auto.value
  if (a === null) return
  const next = sel.value as AutoItemRow['unit']
  const patch: Record<string, unknown> = { ...unitPatch(next, a.qty_basis) }
  if ((a.unit === 'percent') !== (next === 'percent')) Object.assign(patch, { price: 0, cost: null })
  const ok = await save(patch)
  if (!ok) sel.value = a.unit
}

async function onBasis(event: Event): Promise<void> {
  const sel = event.target as HTMLSelectElement
  const a = auto.value
  if (a === null) return
  const ok = await save({ qty_basis: sel.value })
  if (!ok) sel.value = a.qty_basis ?? BASES[0]
}

// 체크 칸은 저장이 실패하면 원래 상태로 되돌린다
async function onHidden(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const ok = await save({ hidden: input.checked })
  if (!ok) input.checked = !input.checked
}

// 같은 버튼에 포커스를 되돌린다(행이 옮겨져도 버튼은 같다)
async function move(dir: -1 | 1): Promise<void> {
  if (atEnd(dir)) return
  const ok = await store.move(props.kind, props.row.id, dir)
  await nextTick()
  if (!ok) return
  document.getElementById(`${prefix.value}-${dir < 0 ? 'up' : 'down'}-${props.row.id}`)?.focus()
  store.say(UI.pricing.saveDone)
}

// 삭제 뒤 포커스: 다음 행, 없으면 이전 행, 없으면 추가 버튼
async function remove(): Promise<void> {
  const i = at.value
  if (!(await ask(UI.pricing.confirmDelete(props.row.name)))) return
  const ok = await store.remove(props.kind, props.row.id)
  await nextTick()
  if (!ok) {
    document.getElementById(`${prefix.value}-delete-${props.row.id}`)?.focus()
    return
  }
  const next = list.value[i] ?? list.value[i - 1]
  document.getElementById(next !== undefined ? `${prefix.value}-name-${next.id}` : `${prefix.value}-add`)?.focus()
  store.say(UI.pricing.saveDone)
}
</script>

<template>
  <span
    v-if="field === 'kind' && promo"
    class="rule-cell"
  >
    <select
      :value="promo.kind"
      :class="{ changed: on('kind') }"
      :aria-label="`${promo.name} ${UI.pricing.colKind}`"
      :disabled="store.readonly"
      @change="onKind"
    >
      <option
        v-for="k in PROMO_KINDS"
        :key="k"
        :value="k"
      >
        {{ UI.pricing.promoKinds[k] }}
      </option>
    </select>
    <span
      v-if="on('kind')"
      class="sr-only"
    >{{ UI.pricing.changedSr }}</span>
  </span>

  <MoneyInput
    v-else-if="field === 'value' || field === 'price'"
    :key="rev"
    :model-value="moneyValue"
    :label="moneyLabel"
    :unit="moneyUnit"
    :changed="moneyChanged"
    :disabled="store.readonly"
    @commit="onMoney"
  />

  <span
    v-else-if="field === 'rule' && auto"
    class="rule-cell rule-pair"
  >
    <select
      :value="auto.unit"
      :class="{ changed: on('unit') }"
      :aria-label="`${auto.name} ${UI.pricing.colRule}`"
      :disabled="store.readonly"
      @change="onRule"
    >
      <option
        v-for="u in UNITS"
        :key="u"
        :value="u"
      >
        {{ UI.pricing.rules[u] }}
      </option>
    </select>
    <select
      v-if="auto.unit === 'per_qty'"
      :value="auto.qty_basis ?? BASES[0]"
      :class="{ changed: on('qty_basis') }"
      :aria-label="`${auto.name} ${UI.pricing.colBasis}`"
      :disabled="store.readonly"
      @change="onBasis"
    >
      <option
        v-for="b in BASES"
        :key="b"
        :value="b"
      >
        {{ UI.pricing.basis[b] }}
      </option>
    </select>
    <span
      v-if="on('unit', 'qty_basis')"
      class="sr-only"
    >{{ UI.pricing.changedSr }}</span>
  </span>

  <span
    v-else-if="field === 'cost' && auto"
    class="cost-cell"
  >
    <MoneyInput
      :key="rev"
      :model-value="auto.cost"
      :label="`${auto.name} ${UI.pricing.colCost}`"
      :unit="auto.unit === 'percent' ? 'pct' : 'won'"
      allow-empty
      :changed="on('cost')"
      :disabled="store.readonly"
      :aria-describedby="auto.cost === null ? `rule-cost-hint-${auto.id}` : undefined"
      @commit="(v) => saveMoney({ cost: v })"
    />
    <span
      v-if="auto.cost === null"
      class="estimate"
      aria-hidden="true"
    >{{ UI.pricing.estimate }}</span>
    <span
      v-if="auto.cost === null"
      :id="`rule-cost-hint-${auto.id}`"
      class="sr-only"
    >{{ UI.pricing.estimateHint }}</span>
  </span>

  <span
    v-else-if="field === 'hidden'"
    class="check-cell"
    :class="{ changed: on('hidden') }"
  >
    <input
      type="checkbox"
      :checked="row.hidden"
      :aria-label="`${row.name} ${UI.pricing.hidden}`"
      :disabled="store.readonly"
      @change="onHidden"
    >
    <span
      v-if="on('hidden')"
      class="sr-only"
    >{{ UI.pricing.changedSr }}</span>
  </span>

  <span
    v-else-if="field === 'order'"
    class="order"
  >
    <button
      :id="`${prefix}-up-${row.id}`"
      type="button"
      class="secondary"
      :aria-label="UI.pricing.moveUpLabel(row.name)"
      :aria-disabled="atEnd(-1) || store.readonly ? 'true' : undefined"
      :disabled="store.readonly"
      @click="atEnd(-1) ? undefined : move(-1)"
    >
      {{ UI.pricing.moveUp }}
    </button>
    <button
      :id="`${prefix}-down-${row.id}`"
      type="button"
      class="secondary"
      :aria-label="UI.pricing.moveDownLabel(row.name)"
      :aria-disabled="atEnd(1) || store.readonly ? 'true' : undefined"
      :disabled="store.readonly"
      @click="atEnd(1) ? undefined : move(1)"
    >
      {{ UI.pricing.moveDown }}
    </button>
  </span>

  <span
    v-else-if="field === 'status'"
    :class="statusClass"
    aria-hidden="true"
  >{{ statusText }}</span>

  <button
    v-else
    :id="`${prefix}-delete-${row.id}`"
    type="button"
    class="secondary"
    :aria-label="`${row.name} ${UI.pricing.deleteRow}`"
    :disabled="store.readonly"
    @click="remove"
  >
    {{ UI.pricing.deleteRow }}
  </button>
</template>
