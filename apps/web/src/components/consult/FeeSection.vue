<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { ask } from '../../lib/ask'
import { formatWon, parseWon } from '../../lib/pricing'
import { listConsultFees, setConsultFee, unsavedFees, type ConsultFee } from '../../lib/workItems'
import { messageFor, UI } from '../../messages'
import { useSession } from '../../stores/session'

// 완료한 현장의 작업비(사장·관리자). 완료 때의 금액에서 이 현장만 고친다.
const props = defineProps<{ consultId: string }>()

const session = useSession()
const t = UI.fees
const fees = ref<ConsultFee[] | null>(null)
// 칸 글자와 적기 시작할 때의 줄 버전. 저장 전까지 여기에 둔다.
const drafts = ref<Record<string, { text: string, rev: string }>>({})
const busy = ref(false)
const error = ref('')

const textOf = (f: ConsultFee) => drafts.value[f.item]?.text ?? String(f.amount)
const type = (f: ConsultFee, text: string) => {
  drafts.value[f.item] = { text, rev: drafts.value[f.item]?.rev ?? f.rev }
}
const amountOf = (f: ConsultFee) => parseWon(textOf(f))
const changed = (f: ConsultFee) => textOf(f) !== String(f.amount)
const dirty = computed(() => (fees.value ?? []).some(changed))
watch(dirty, (v) => (unsavedFees.value = v))
onUnmounted(() => (unsavedFees.value = false))

async function load(): Promise<void> {
  try {
    fees.value = await listConsultFees(props.consultId)
  } catch (e) {
    error.value = messageFor(e)
  }
}
onMounted(load)

async function save(f: ConsultFee): Promise<void> {
  const amount = amountOf(f)
  if (busy.value || amount === null) return
  busy.value = true
  error.value = ''
  const drop = () => {
    drafts.value = Object.fromEntries(Object.entries(drafts.value).filter(([item]) => item !== f.item))
  }
  try {
    await setConsultFee(props.consultId, f.item, amount, drafts.value[f.item]?.rev ?? f.rev)
    drop()
    await load()
  } catch (e) {
    // 그 사이 바뀌었으면 적던 값을 버리고 지금 금액을 보인다
    if ((e as { message?: unknown }).message === 'conflict') {
      drop()
      await load()
    }
    error.value = messageFor(e)
  } finally {
    busy.value = false
  }
}

const leave = () => !dirty.value || session.user === null || ask(UI.common.confirmClose)
onBeforeRouteLeave(leave)
onBeforeRouteUpdate(leave)
</script>

<template>
  <section
    class="block"
    aria-labelledby="consult-fee-title"
  >
    <h2 id="consult-fee-title">
      {{ t.title }}
    </h2>
    <p
      v-if="fees?.length === 0"
      class="field-hint"
    >
      {{ t.empty }}
    </p>
    <form
      v-for="f in fees ?? []"
      :key="f.item"
      class="fee"
      @submit.prevent="save(f)"
    >
      <label :for="`fee-${f.item}`">{{ f.name }} ({{ UI.workItems.works[f.work] }})</label>
      <input
        :id="`fee-${f.item}`"
        :value="textOf(f)"
        type="text"
        inputmode="numeric"
        autocomplete="off"
        :disabled="busy || f.locked || session.membership?.suspended !== false"
        :aria-invalid="amountOf(f) === null || undefined"
        @input="type(f, ($event.target as HTMLInputElement).value)"
      >
      <button
        type="submit"
        class="secondary"
        :disabled="busy || f.locked || !changed(f) || amountOf(f) === null"
        :aria-label="t.saveItem(f.name)"
      >
        {{ t.save }}
      </button>
    </form>
    <p
      v-if="fees?.length"
      class="field-hint"
    >
      {{ t.hint(formatWon(fees.reduce((sum, f) => sum + f.amount, 0))) }}
      <template v-if="fees.some((f) => f.locked)">
        {{ t.locked }}
      </template>
    </p>
    <p
      role="alert"
      class="alert"
    >
      {{ error }}
    </p>
  </section>
</template>

<style scoped>
.fee {
  display: grid;
  grid-template-columns: 1fr minmax(0, 9em) auto;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.fee input {
  min-height: 44px;
  min-width: 0;
  padding: 0 12px;
  font: inherit;
  font-size: 16px;
  text-align: right;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
}

.fee input[aria-invalid] {
  border-color: var(--bad);
}
</style>
