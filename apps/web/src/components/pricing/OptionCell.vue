<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { ask } from '../../lib/ask'
import { DESIGN_CODES } from '../../lib/doorDesign'
import { DEFAULT_LOOK, parseEffect, type Effect } from '../../lib/doorLook'
import { removeOptionImage } from '../../lib/optionImages'
import { lookPatch } from '../../lib/pricing'
import { UI } from '../../messages'
import { usePricing, type GroupRow, type OptionRow } from '../../stores/pricing'
import { useSession } from '../../stores/session'
import MoneyInput from './MoneyInput.vue'

// 옵션 한 줄의 나머지 칸 하나(원가·그림 효과·숨김·순서·상태·삭제). 넓은 화면은 td, 좁은 화면은 펼침 줄의 칸에 담는다.
// 칸 모양과 동작은 이 파일에서만 정해서 두 폭이 어긋나지 않게 한다. 바뀐 칸 표시는 부모가 준 변경 목록으로 한다.
const props = defineProps<{
  option: OptionRow
  group: GroupRow
  field: 'cost' | 'look' | 'hidden' | 'order' | 'status' | 'delete'
  changes: Set<string> | 'new'
}>()

const store = usePricing()
const session = useSession()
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

// 그림에 반영되는 효과 종류. 프레임 색·나뭇결은 색 입력 칸, 나머지는 목록 칸이다.
type LookKind = keyof typeof LOOK_DEFAULT
// 종류를 고르면 그 종류의 기본값으로 저장한다(프레임 색은 #C8C8C8)
const LOOK_DEFAULT = {
  frame: { frame: DEFAULT_LOOK.frame },
  wood: { wood: '#C2AA79' },
  glass: { glass: DEFAULT_LOOK.glass },
  bars: { bars: DEFAULT_LOOK.bars },
  handle: { handle: DEFAULT_LOOK.handle },
  part: { part: 'arch' },
  design: { design: DESIGN_CODES[0] },
  rail: { rail: 'nickel' },
  switch: { switch: 'round_white' },
  sensor: { sensor: 'exposed' },
} satisfies Record<string, Effect>
function isLookKind(v: string): v is LookKind {
  return v in LOOK_DEFAULT
}

// 현재 그림 효과. 없거나 모르는 값이면 종류와 값은 ''이다.
const effect = computed(() => parseEffect(props.option.attrs.look))
const lookKind = computed(() => (effect.value === null ? '' : Object.keys(effect.value)[0]))
const lookValue = computed(() => (effect.value === null ? '' : String(Object.values(effect.value)[0])))
const choices = computed<[string, string][]>(() => {
  const k = lookKind.value
  if (k === 'design') return DESIGN_CODES.map((c) => [c, UI.pricing.designName(c)])
  const lists: Record<string, Record<string, string>> = UI.pricing.lookValues
  return Object.entries(lists[k] ?? {})
})
const isColor = computed(() => lookKind.value === 'frame' || lookKind.value === 'wood')

// 저장 성공은 화면 전체 상태 줄에 알린다. 실패는 스토어가 알린다.
function done(ok: boolean): boolean {
  if (ok) store.say(UI.pricing.saveDone)
  return ok
}

// 저장이 실패하면 칸을 다시 그려 저장된 값으로 되돌린다
const rev = ref(0)
async function saveCost(v: number | null): Promise<void> {
  if (!done(await store.update('options', id.value, { cost: v }))) rev.value += 1
}

function saveLook(next: Effect | null): Promise<boolean> {
  return store.update('options', id.value, lookPatch(props.option.attrs, next)).then(done)
}

// 종류를 바꾸면 기본값으로 저장한다. 실패하면 select를 원래 종류로 되돌린다.
async function onKind(event: Event): Promise<void> {
  const sel = event.target as HTMLSelectElement
  const before = lookKind.value
  const kind = sel.value
  const ok = await saveLook(isLookKind(kind) ? LOOK_DEFAULT[kind] : null)
  if (!ok) sel.value = before
}

// 값을 바꾸면 현재 종류에 맞는 효과로 저장한다(색은 change 때만). 맞지 않는 값은 저장하지 않고 되돌린다.
async function onValue(event: Event): Promise<void> {
  const el = event.target as HTMLInputElement | HTMLSelectElement
  const before = lookValue.value
  const next = isLookKind(lookKind.value) ? parseEffect({ [lookKind.value]: el.value }) : null
  const ok = next !== null && (await saveLook(next))
  if (!ok) el.value = before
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
  if (!(await ask(UI.pricing.confirmDelete(props.option.name)))) return
  const ok = await store.remove('options', id.value)
  await nextTick()
  if (!ok) {
    document.getElementById(`option-delete-${id.value}`)?.focus()
    return
  }
  // 옵션이 지워졌으면 그림도 지운다. 실패해도 그림 파일만 남는다
  const tenantId = session.membership?.tenantId
  if (tenantId) removeOptionImage(tenantId, props.option.id).catch(() => {})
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
      :key="rev"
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
    v-else-if="field === 'look'"
    class="look-cell"
  >
    <select
      :value="lookKind"
      :aria-label="UI.pricing.lookLabel(option.name)"
      :disabled="store.readonly"
      @change="onKind"
    >
      <option
        v-for="(label, key) in UI.pricing.lookKinds"
        :key="key"
        :value="key"
      >
        {{ label }}
      </option>
    </select>
    <input
      v-if="isColor"
      type="color"
      :value="lookValue"
      :aria-label="UI.pricing.lookValueLabel(option.name)"
      :disabled="store.readonly"
      @change="onValue"
    >
    <select
      v-else-if="choices.length > 0"
      :value="lookValue"
      :aria-label="UI.pricing.lookValueLabel(option.name)"
      :disabled="store.readonly"
      @change="onValue"
    >
      <option
        v-for="[value, label] in choices"
        :key="value"
        :value="value"
      >
        {{ label }}
      </option>
    </select>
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
