<script setup lang="ts">
import type { Cond, When } from '@munora/pricing'
import { computed, nextTick, ref, useId, watch } from 'vue'
import { buildWhen, canon, condOf, formatWon, parseWon, type CondType } from '../../lib/pricing'
import { UI } from '../../messages'

// 조건 편집기: 일치 방식 하나와 조건 줄 목록. 초안은 이 컴포넌트가 들고, 줄이 모두 유효할 때만 만든 값을 commit으로 올린다.
// 올린 값이 돌아오면(바뀐 값이 같으면) 초안을 그대로 둬서 줄 키와 포커스를 지키고, 다른 값이 오면 초안을 다시 맞춘다.
const props = defineProps<{
  modelValue: When
  allowSubtotal: boolean
  options: { id: string; label: string }[]
  label: string
  disabled?: boolean
  // 부모가 저장 실패 때마다 올린다. 바뀌면 초안을 저장된 값으로 되돌린다(판정: 저장 실패 복원).
  revision?: number
}>()

const emit = defineEmits<{
  commit: [when: When]
}>()

interface Line {
  key: number
  type: CondType
  value: string
}

const uid = useId()
let seq = 0

const TYPES: CondType[] = ['always', 'option', 'product_flag', 'context_flag', 'subtotal_min']
const VALUE_TYPES: CondType[] = ['option', 'context_flag', 'subtotal_min']

function newLine(type: CondType, value = ''): Line {
  seq += 1
  return { key: seq, type, value }
}

// 저장된 조건 하나를 줄로 바꾼다
function toLine(c: Cond): Line {
  switch (c.type) {
    case 'always':
      return newLine('always')
    case 'product_flag':
      return newLine('product_flag')
    case 'option':
      return newLine('option', c.optionId)
    case 'context_flag':
      return newLine('context_flag', c.flag)
    case 'subtotal_min':
      return newLine('subtotal_min', formatWon(c.amount))
  }
}

const match = ref<'all' | 'any'>(props.modelValue.match)
const lines = ref<Line[]>(props.modelValue.conds.map(toLine))

// 소계 이상은 허용된 자리(할인)에서만 고른다. 이미 든 줄은 목록에 남겨 오류로 보인다.
function typesFor(line: Line): CondType[] {
  return TYPES.filter((t) => t !== 'subtotal_min' || props.allowSubtotal || t === line.type)
}

// 고를 수 있는 옵션은 보이는 옵션뿐이다. 조건이 가리키는 옵션이 없으면 비활성 항목으로 보여 준다.
function optionChoices(line: Line): { id: string; label: string; disabled: boolean }[] {
  const out = props.options.map((o) => ({ id: o.id, label: o.label, disabled: false }))
  if (line.type === 'option' && line.value !== '' && !props.options.some((o) => o.id === line.value)) {
    out.push({ id: line.value, label: UI.pricing.condMissingOption, disabled: true })
  }
  return out
}

// 줄 하나의 오류 문구(없으면 null)
function lineError(line: Line): string | null {
  switch (line.type) {
    case 'option':
      if (line.value === '') return UI.pricing.condErrOption
      return props.options.some((o) => o.id === line.value) ? null : UI.pricing.condErrMissingOption
    case 'context_flag':
      return line.value.trim() === '' ? UI.pricing.condErrFlag : null
    case 'subtotal_min':
      if (!props.allowSubtotal) return UI.pricing.condErrNotHere
      return parseWon(line.value) === null ? UI.pricing.moneyInvalidWon : null
    default:
      return null
  }
}

const errors = computed(() => lines.value.map((l) => lineError(l)))

const typeId = (l: Line) => `${uid}-type-${l.key}`
const valId = (l: Line) => `${uid}-val-${l.key}`
const errId = (l: Line) => `${uid}-err-${l.key}`

// 초안으로 만든 조건. 줄 중 하나라도 잘못되었으면 null이다.
function draftWhen(): When | null {
  return buildWhen(
    match.value,
    lines.value.map((l) => condOf(l.type, l.value)),
    props.allowSubtotal,
  )
}

// 보냈지만 아직 돌아오지 않은 값(캐논 문자열)을 보낸 순서대로 든다
let pending: string[] = []

// 줄이 모두 유효하고 값이 바뀌었을 때만 올린다. 비교는 마지막으로 보낸 값(없으면 저장된 값)과 한다.
function tryCommit(): void {
  if (props.disabled || errors.value.some((e) => e !== null)) return
  const when = draftWhen()
  if (when === null) return
  const cw = canon(when)
  const base = pending.length > 0 ? pending[pending.length - 1] : canon(props.modelValue)
  if (cw === base) return
  pending = [...pending, cw]
  emit('commit', when)
}

// 초안을 저장된 값으로 맞춘다. 줄 키는 순서대로 물려주어 같은 자리의 입력 칸을 다시 만들지 않는다.
function resetDraft(v: When): void {
  pending = []
  const old = lines.value
  match.value = v.match
  lines.value = v.conds.map((c, i) => {
    const l = toLine(c)
    if (i < old.length) l.key = old[i].key
    return l
  })
}

watch(
  () => props.modelValue,
  (v) => {
    const cv = canon(v)
    // 우리가 보낸 값이 돌아온 것이면 초안을 건드리지 않는다(줄과 포커스 유지)
    const i = pending.indexOf(cv)
    if (i >= 0) {
      pending = pending.slice(i + 1)
      return
    }
    // 초안과 같은 값이면 그대로 둔다. 그 밖의 외부 변경만 초안을 다시 맞춘다.
    const d = draftWhen()
    if (d !== null && canon(d) === cv) return
    resetDraft(v)
  },
)

watch(
  () => props.revision,
  () => resetDraft(props.modelValue),
)

function onMatch(event: Event): void {
  match.value = (event.target as HTMLSelectElement).value === 'any' ? 'any' : 'all'
  tryCommit()
}

// 종류를 바꾸면 값은 비우고, 값 칸이 있는 종류면 포커스를 그 칸으로 옮긴다
async function onType(line: Line, event: Event): Promise<void> {
  line.type = (event.target as HTMLSelectElement).value as CondType
  line.value = ''
  tryCommit()
  await nextTick()
  if (VALUE_TYPES.includes(line.type)) document.getElementById(valId(line))?.focus()
}

function onValue(line: Line, event: Event): void {
  const el = event.target as HTMLInputElement | HTMLSelectElement
  let v = el.value
  if (line.type === 'subtotal_min') {
    const n = parseWon(v)
    // 맞는 금액만 천 단위 서식으로 바꾼다. 틀린 입력은 그대로 두어 오류가 보이게 한다.
    if (n !== null) v = formatWon(n)
    el.value = v
  }
  line.value = v
  tryCommit()
}

async function removeLine(index: number): Promise<void> {
  lines.value = lines.value.filter((_, j) => j !== index)
  tryCommit()
  await nextTick()
  const next = lines.value[index] ?? lines.value[index - 1]
  document.getElementById(next !== undefined ? typeId(next) : `${uid}-add`)?.focus()
}

async function addLine(): Promise<void> {
  const line = newLine('always')
  lines.value = [...lines.value, line]
  tryCommit()
  await nextTick()
  document.getElementById(typeId(line))?.focus()
}
</script>

<template>
  <fieldset class="cond-editor">
    <legend>{{ UI.pricing.condLegend }}</legend>
    <p
      v-if="lines.length === 0"
      class="cond-hint"
    >
      {{ UI.pricing.condEmpty }}
    </p>
    <div class="cond-match">
      <label>
        {{ UI.pricing.condMatch }}
        <select
          :value="match"
          :disabled="disabled"
          @change="onMatch"
        >
          <option value="all">
            {{ UI.pricing.condMatchAll }}
          </option>
          <option value="any">
            {{ UI.pricing.condMatchAny }}
          </option>
        </select>
      </label>
    </div>

    <div
      v-for="(line, i) in lines"
      :key="line.key"
      class="cond-line"
    >
      <select
        :id="typeId(line)"
        :value="line.type"
        :aria-label="UI.pricing.condTypeLabel(label, i + 1)"
        :disabled="disabled"
        @change="onType(line, $event)"
      >
        <option
          v-for="t in typesFor(line)"
          :key="t"
          :value="t"
        >
          {{ UI.pricing.condTypes[t] }}
        </option>
      </select>

      <select
        v-if="line.type === 'option'"
        :id="valId(line)"
        :value="line.value"
        :aria-label="UI.pricing.condValueLabel(label, i + 1)"
        :aria-invalid="errors[i] ? 'true' : undefined"
        :aria-describedby="errors[i] ? errId(line) : undefined"
        :disabled="disabled"
        @change="onValue(line, $event)"
      >
        <option value="">
          {{ UI.pricing.condPickOption }}
        </option>
        <option
          v-for="o in optionChoices(line)"
          :key="o.id"
          :value="o.id"
          :disabled="o.disabled"
        >
          {{ o.label }}
        </option>
      </select>
      <input
        v-else-if="line.type === 'context_flag' || line.type === 'subtotal_min'"
        :id="valId(line)"
        type="text"
        autocomplete="off"
        :inputmode="line.type === 'subtotal_min' ? 'numeric' : undefined"
        :value="line.value"
        :aria-label="UI.pricing.condValueLabel(label, i + 1)"
        :aria-invalid="errors[i] ? 'true' : undefined"
        :aria-describedby="errors[i] ? errId(line) : undefined"
        :disabled="disabled"
        @change="onValue(line, $event)"
      >
      <span
        v-if="line.type === 'subtotal_min'"
        class="money-unit"
        aria-hidden="true"
      >{{ UI.pricing.unitWon }}</span>
      <span
        v-if="errors[i]"
        :id="errId(line)"
        class="field-error"
      >{{ errors[i] }}</span>

      <button
        :id="`${uid}-del-${line.key}`"
        type="button"
        class="secondary"
        :aria-label="UI.pricing.condDeleteLabel(label, i + 1)"
        :disabled="disabled"
        @click="removeLine(i)"
      >
        {{ UI.pricing.deleteRow }}
      </button>
    </div>

    <button
      :id="`${uid}-add`"
      type="button"
      class="secondary add"
      :disabled="disabled"
      @click="addLine"
    >
      {{ UI.pricing.condAdd }}
    </button>
  </fieldset>
</template>
