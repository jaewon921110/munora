<script setup lang="ts">
import { computed, ref, useAttrs, useId, watch } from 'vue'
import { formatWon, parsePct, parseWon } from '../../lib/pricing'
import { UI } from '../../messages'

// 바깥에서 준 속성(aria-describedby 등)은 입력 칸에 붙인다. 칸 밖의 단위와 안내는 이 컴포넌트가 그린다.
defineOptions({ inheritAttrs: false })

const props = defineProps<{
  modelValue: number | null
  label: string
  unit: 'won' | 'pct'
  allowEmpty?: boolean
  changed?: boolean
  disabled?: boolean
}>()

const emit = defineEmits<{
  commit: [value: number | null]
}>()

const attrs = useAttrs()
const errId = `money-err-${useId()}`
const text = ref(show(props.modelValue))
const invalid = ref(false)

// 원은 천 단위 쉼표, 비율은 숫자만 보인다. 서식은 blur(change) 때만 적용한다.
function show(v: number | null): string {
  if (v === null) return ''
  return props.unit === 'won' ? formatWon(v) : String(v)
}

// 잘못된 입력을 치는 중에는 사용자가 친 글자를 지우지 않는다. 그 밖의 외부 값 변화는 칸에 반영한다.
watch(
  () => props.modelValue,
  (v) => {
    if (!invalid.value) text.value = show(v)
  },
)

// 단위가 바뀌면 치던 값은 뜻이 달라지므로 버리고 새 단위의 저장값을 보인다.
watch(
  () => props.unit,
  () => {
    invalid.value = false
    text.value = show(props.modelValue)
  },
)

const message = computed(() => (props.unit === 'won' ? UI.pricing.moneyInvalidWon : UI.pricing.moneyInvalidPct))

const describedby = computed(() => {
  const given = typeof attrs['aria-describedby'] === 'string' ? attrs['aria-describedby'] : ''
  const ids = [given, invalid.value ? errId : ''].filter((x) => x !== '')
  return ids.length > 0 ? ids.join(' ') : undefined
})

function onChange(): void {
  const raw = text.value.trim()
  if (raw === '' && props.allowEmpty) {
    invalid.value = false
    text.value = ''
    if (props.modelValue !== null) emit('commit', null)
    return
  }
  const value = props.unit === 'won' ? parseWon(raw) : parsePct(raw)
  if (value === null) {
    invalid.value = true
    return
  }
  invalid.value = false
  text.value = show(value)
  if (value !== props.modelValue) emit('commit', value)
}
</script>

<template>
  <span
    class="money"
    :class="{ changed: changed }"
  >
    <input
      v-bind="attrs"
      v-model="text"
      type="text"
      inputmode="numeric"
      autocomplete="off"
      :aria-label="label"
      :aria-invalid="invalid || attrs['aria-invalid'] === 'true' ? 'true' : undefined"
      :aria-describedby="describedby"
      :disabled="disabled"
      @change="onChange"
    >
    <span
      class="money-unit"
      aria-hidden="true"
    >{{ unit === 'won' ? UI.pricing.unitWon : UI.pricing.unitPct }}</span>
    <span
      v-if="changed"
      class="sr-only"
    >{{ UI.pricing.changedSr }}</span>
    <span
      v-if="invalid"
      :id="errId"
      class="field-error"
    >{{ message }}</span>
  </span>
</template>
