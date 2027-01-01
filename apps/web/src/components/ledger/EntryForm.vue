<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { ask, dismissAsk } from '../../lib/ask'
import { parseAmount, type EntryKind } from '../../lib/ledger'
import { shiftDays } from '../../lib/schedule'
import { keep, take, warnOnUnload } from '../../lib/unsaved'
import { UI } from '../../messages'
import { useLedger } from '../../stores/ledger'
import { useSession } from '../../stores/session'

const props = defineProps<{ vendorId: string; today: string }>()

const KINDS: EntryKind[] = ['purchase', 'payment', 'sale', 'receipt']
const ledger = useLedger()
const session = useSession()
const id = useId()
// 로그아웃으로 닫혔던 입력은 같은 사람이 같은 거래처를 다시 열면 돌려준다
const slot = `entry:${props.vendorId}`
const owner = `${session.user?.id}|${session.membership?.tenantId}`
const kept = take<{ kind: EntryKind; date: string; amount: string; memo: string }>(slot, owner)
const kind = ref<EntryKind>(kept?.kind ?? 'purchase')
const date = ref(kept?.date ?? props.today)
const amount = ref(kept?.amount ?? '')
const memo = ref(kept?.memo ?? '')
const problem = ref('')
const done = ref('')
const bad = ref<'date' | 'amount' | null>(null)
const dateEl = ref<HTMLInputElement | null>(null)
const amountEl = ref<HTMLInputElement | null>(null)
const maxDate = computed(() => shiftDays(props.today, 31))

// 실패로 보였던 추가가 뒤늦게 원장에 나타났다. 입력이 그대로면 저장된 것이니 비우고,
// 고쳤거나 화면을 벗어났다 돌아와 비어 있으면 알린다. 알린 뒤에는 지운다(한 번만).
watch(
  () => ledger.landed,
  (row) => {
    if (!row) return
    ledger.landed = null
    bad.value = null
    const same = row.voidedAt === null && row.kind === kind.value && row.date === date.value
      && row.amount === parseAmount(amount.value) && row.memo === memo.value.trim()
    if (!same) {
      problem.value = UI.ledger.alreadySaved
      return
    }
    amount.value = ''
    memo.value = ''
    problem.value = ''
    done.value = UI.ledger.added
  },
  { immediate: true },
)

// 저장 요청을 보냈는데 성공을 못 들었다(이미 추가됐을 수 있다)
let sent = false
// 종류·날짜만 고른 것은 잃어도 된다
const dirty = () => amount.value.trim() !== '' || memo.value.trim() !== ''
function leave(): boolean | Promise<boolean> {
  if (!dirty() || session.membership === null) return true
  // 묻는 중에 또 뒤로 가면 확인 창만 닫는다
  if (dismissAsk()) return false
  return ask(UI.ledger.confirmLeave)
}
onBeforeRouteLeave(leave)
onBeforeRouteUpdate(leave)
warnOnUnload(dirty)
onBeforeUnmount(() => {
  if (session.membership === null && !sent && dirty()) keep(slot, owner, { kind: kind.value, date: date.value, amount: amount.value, memo: memo.value })
})

async function submit(): Promise<void> {
  if (ledger.saving) return
  problem.value = ''
  done.value = ''
  const won = parseAmount(amount.value)
  const outOfRange = date.value !== '' && (date.value < '2020-01-01' || date.value > maxDate.value)
  bad.value = date.value === '' || outOfRange ? 'date' : won === null ? 'amount' : null
  if (bad.value === 'date') {
    problem.value = outOfRange ? UI.ledger.dateRange : UI.ledger.dateRequired
    dateEl.value?.focus()
    return
  }
  if (won === null) {
    problem.value = UI.ledger.amountInvalid
    amountEl.value?.focus()
    return
  }
  sent = true
  if (await ledger.addEntry(props.vendorId, { date: date.value, kind: kind.value, amount: won, memo: memo.value })) {
    sent = false
    // 종류와 날짜는 이어서 쓰도록 남긴다
    amount.value = ''
    memo.value = ''
    done.value = UI.ledger.added
  } else {
    problem.value = ledger.error
  }
}
</script>

<template>
  <form
    novalidate
    :aria-labelledby="`${id}-title`"
    @submit.prevent="submit"
  >
    <h2 :id="`${id}-title`">
      {{ UI.ledger.addEntry }}
    </h2>
    <div class="fields">
      <div class="field">
        <label :for="`${id}-kind`">{{ UI.ledger.entryKind }}</label>
        <select
          :id="`${id}-kind`"
          v-model="kind"
        >
          <option
            v-for="k in KINDS"
            :key="k"
            :value="k"
          >
            {{ UI.ledger.entryKinds[k] }}
          </option>
        </select>
      </div>
      <div class="field">
        <label :for="`${id}-date`">{{ UI.ledger.date }}</label>
        <input
          :id="`${id}-date`"
          ref="dateEl"
          v-model="date"
          type="date"
          min="2020-01-01"
          :max="maxDate"
          required
          :aria-invalid="bad === 'date' || undefined"
          @input="bad = null"
        >
      </div>
      <div class="field">
        <label :for="`${id}-amount`">{{ UI.ledger.amount }}</label>
        <input
          :id="`${id}-amount`"
          ref="amountEl"
          v-model="amount"
          type="text"
          inputmode="numeric"
          autocomplete="off"
          required
          :aria-invalid="bad === 'amount' || undefined"
          @input="bad = null"
        >
      </div>
      <div class="field">
        <label :for="`${id}-memo`">{{ UI.ledger.memo }}</label>
        <input
          :id="`${id}-memo`"
          v-model="memo"
          type="text"
          maxlength="300"
          autocomplete="off"
        >
      </div>
    </div>
    <p
      role="alert"
      class="alert"
    >
      {{ problem }}
    </p>
    <p
      role="status"
      class="field-hint"
    >
      {{ done }}
    </p>
    <button
      type="submit"
      class="primary"
      :disabled="ledger.saving"
      :aria-busy="ledger.saving"
    >
      {{ ledger.saving ? UI.ledger.saving : UI.ledger.add }}
    </button>
  </form>
</template>

<style scoped>
h2 {
  margin: 0 0 12px;
  font-size: 18px;
}

.fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 0 12px;
}

.field {
  min-width: 0;
}

button {
  min-height: 48px;
}

@media (min-width: 640px) {
  button {
    width: auto;
    min-width: 120px;
  }
}
</style>
