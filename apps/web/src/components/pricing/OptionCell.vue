<script setup lang="ts">
import { computed, nextTick } from 'vue'
import { UI } from '../../messages'
import { usePricing, type GroupRow, type OptionRow } from '../../stores/pricing'
import MoneyInput from './MoneyInput.vue'

// 옵션 한 줄의 나머지 칸 하나(원가·숨김·순서·상태·삭제). 넓은 화면은 td, 좁은 화면은 펼침 줄의 칸에 담는다.
// 칸 모양과 동작은 이 파일에서만 정해서 두 폭이 어긋나지 않게 한다. 바뀐 칸 표시는 부모가 준 변경 목록으로 한다.
const props = defineProps<{
  option: OptionRow
  group: GroupRow
  field: 'cost' | 'hidden' | 'order' | 'status' | 'delete'
  changes: Set<string> | 'new'
}>()

const store = usePricing()
const id = computed(() => props.option.id)
const siblings = computed(() => store.options.filter((o) => o.group_id === props.group.id))
const at = computed(() => siblings.value.findIndex((o) => o.id === props.option.id))
// 그룹이 비율이면 옵션 금액도 % 입력이다(판정 10)
const unit = computed<'won' | 'pct'>(() => (props.group.unit === 'percent' ? 'pct' : 'won'))

// 새 행은 이름만 바뀐 것으로 본다(부모와 같은 규칙)
function changed(field: string): boolean {
  return props.changes === 'new' ? false : props.changes.has(field)
}

const statusKey = computed(() => `options:${id.value}`)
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

function saveCost(v: number | null): void {
  void store.update('options', id.value, { cost: v }).then(done)
}

// 체크 칸은 저장이 실패하면 원래 상태로 되돌린다
async function setHidden(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const ok = done(await store.update('options', id.value, { hidden: input.checked }))
  if (!ok) input.checked = !input.checked
}

function atEnd(dir: -1 | 1): boolean {
  return at.value + dir < 0 || at.value + dir >= siblings.value.length
}

// 같은 버튼에 포커스를 되돌린다(행이 옮겨져도 버튼은 같다)
async function move(dir: -1 | 1): Promise<void> {
  if (atEnd(dir)) return
  const ok = await store.move('options', id.value, dir)
  await nextTick()
  if (!ok) return
  document.getElementById(`option-${dir < 0 ? 'up' : 'down'}-${id.value}`)?.focus()
  store.say(UI.pricing.saveDone)
}

// 삭제 뒤 포커스: 같은 그룹의 다음 옵션, 없으면 이전 옵션, 없으면 그룹의 옵션 추가 버튼
async function remove(): Promise<void> {
  const i = at.value
  if (!window.confirm(UI.pricing.confirmDelete(props.option.name))) return
  const ok = await store.remove('options', id.value)
  await nextTick()
  if (!ok) {
    document.getElementById(`option-delete-${id.value}`)?.focus()
    return
  }
  const after = store.options.filter((o) => o.group_id === props.group.id)
  const next = after[i] ?? after[i - 1]
  if (next !== undefined) document.getElementById(`option-name-${next.id}`)?.focus()
  else document.getElementById(`group-add-option-${props.group.id}`)?.focus()
  store.say(UI.pricing.saveDone)
}
</script>

<template>
  <span
    v-if="field === 'cost'"
    class="cost-cell"
  >
    <MoneyInput
      :model-value="option.cost"
      :label="`${option.name} ${UI.pricing.colCost}`"
      :unit="unit"
      allow-empty
      :changed="changed('cost')"
      :disabled="store.readonly"
      :aria-describedby="option.cost === null ? `option-cost-hint-${option.id}` : undefined"
      @commit="saveCost"
    />
    <span
      v-if="option.cost === null"
      class="estimate"
      aria-hidden="true"
    >{{ UI.pricing.estimate }}</span>
    <span
      v-if="option.cost === null"
      :id="`option-cost-hint-${option.id}`"
      class="sr-only"
    >{{ UI.pricing.estimateHint }}</span>
  </span>
  <span
    v-else-if="field === 'hidden'"
    class="check-cell"
    :class="{ changed: changed('hidden') }"
  >
    <input
      type="checkbox"
      :checked="option.hidden"
      :aria-label="`${option.name} ${UI.pricing.hidden}`"
      :disabled="store.readonly"
      @change="setHidden"
    >
    <span
      v-if="changed('hidden')"
      class="sr-only"
    >{{ UI.pricing.changedSr }}</span>
  </span>
  <span
    v-else-if="field === 'order'"
    class="order"
  >
    <button
      :id="`option-up-${option.id}`"
      type="button"
      class="secondary"
      :aria-label="UI.pricing.moveUpLabel(option.name)"
      :aria-disabled="atEnd(-1) || store.readonly ? 'true' : undefined"
      :disabled="store.readonly"
      @click="move(-1)"
    >
      {{ UI.pricing.moveUp }}
    </button>
    <button
      :id="`option-down-${option.id}`"
      type="button"
      class="secondary"
      :aria-label="UI.pricing.moveDownLabel(option.name)"
      :aria-disabled="atEnd(1) || store.readonly ? 'true' : undefined"
      :disabled="store.readonly"
      @click="move(1)"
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
    :id="`option-delete-${option.id}`"
    type="button"
    class="secondary"
    :aria-label="`${option.name} ${UI.pricing.deleteRow}`"
    :disabled="store.readonly"
    @click="remove"
  >
    {{ UI.pricing.deleteRow }}
  </button>
</template>
