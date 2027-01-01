<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { ask } from '../../lib/ask'
import { clock } from '../../lib/clock'
import { type ApprovalInfo, approvalPhase, cancelApproval, readApproval } from '../../lib/approval'
import { kstStamp } from '../../lib/signing'
import { UI, errorText } from '../../messages'

// 예전에 링크로 보낸 승인 요청의 정리 패널. 승인 대기·기한 만료·고객 수정 요청을 보이고 초안으로 되돌린다.
// 새 링크는 만들지 않는다(서명은 직원 기기에서 받는다).
const props = defineProps<{
  quoteId: string
  status: string
  canWrite: boolean
  // 상위 화면이 저장·다시 읽기 중이면 참. 그동안 버튼을 막는다.
  pending?: boolean
}>()
const emit = defineEmits<{
  changed: []
}>()

const uid = useId()
const info = ref<ApprovalInfo | null>(null)
const busy = ref(false)
const notice = ref('')
const locked = computed(() => busy.value || props.pending === true)

const phase = computed(() => approvalPhase(props.status, info.value, clock.value))
const showRevision = computed(() => phase.value === 'revision' || info.value?.status === 'revision')
const revisionNote = computed(() => info.value?.note ?? '')
const deadline = computed(() => (info.value === null ? '' : kstStamp(info.value.expiresAt)))
const visible = computed(() => phase.value !== null || showRevision.value || notice.value !== '')

// 견적이 바뀌면 이전 견적의 승인 정보·안내를 버린다. 읽기 응답이 늦게 와도 지금 견적의 것만 보인다.
let seq = 0
async function refresh(): Promise<void> {
  const id = props.quoteId
  const mine = ++seq
  try {
    const next = await readApproval(id)
    if (id === props.quoteId && mine === seq) {
      clock.value = new Date()
      info.value = next
    }
  } catch {
    // 읽지 못하면 승인 정보를 비운다(오래된 상태를 보이지 않는다). 안내 문구는 작업 쪽이 쓴다.
    if (id === props.quoteId && mine === seq) info.value = null
  }
}

// 작업이 끝나면(성공이든 실패든) 승인 정보와 견적을 서버에서 다시 읽는다. 서버가 이미 적용했을 수 있다.
async function settle(id: string): Promise<void> {
  if (id !== props.quoteId) return
  await refresh()
  emit('changed')
}
watch(
  () => props.quoteId,
  () => {
    info.value = null
    notice.value = ''
  },
)
watch(() => [props.quoteId, props.status], () => void refresh(), { immediate: true })

// 초안으로 되돌리기: 취소(대기 중 링크 막기)와 수정 시작(고객 수정 요청 뒤)에 쓴다. 확인 문구가 null이면 묻지 않는다.
async function returnToDraft(question: string | null): Promise<void> {
  if (locked.value || (question !== null && !(await ask(question)))) return
  const id = props.quoteId
  busy.value = true
  notice.value = ''
  try {
    await cancelApproval(id)
    if (id !== props.quoteId) return
    notice.value = UI.quote.approval.cancelled
  } catch (e) {
    // 취소가 서버에서 적용됐을 수도 있다. 아래 settle이 상태를 다시 읽는다.
    if (id !== props.quoteId) return
    notice.value = errorText(e)
  } finally {
    busy.value = false
    await settle(id)
  }
}
</script>

<template>
  <section
    v-if="visible"
    class="approval"
    :aria-labelledby="`${uid}-title`"
  >
    <h2 :id="`${uid}-title`">
      {{ UI.quote.approval.title }}
    </h2>

    <template v-if="phase === 'sent'">
      <p class="state">
        {{ UI.quote.approval.pending(deadline) }}
      </p>
      <div
        v-if="canWrite"
        class="actions"
      >
        <button
          v-if="canWrite"
          type="button"
          class="secondary"
          :disabled="locked"
          @click="returnToDraft(UI.quote.approval.confirmCancel)"
        >
          {{ UI.quote.approval.cancel }}
        </button>
      </div>
    </template>

    <template v-if="phase === 'expired'">
      <p
        role="status"
        class="state alert"
      >
        {{ UI.quote.approval.expired }}
      </p>
      <div
        v-if="canWrite"
        class="actions"
      >
        <button
          type="button"
          class="secondary"
          :disabled="locked"
          @click="returnToDraft(UI.quote.approval.confirmCancel)"
        >
          {{ UI.quote.approval.reedit }}
        </button>
      </div>
    </template>

    <div
      v-if="showRevision"
      class="revision"
    >
      <h3>{{ UI.quote.approval.revisionTitle }}</h3>
      <!-- 고객이 쓴 글이다. 문자열로만 보인다(HTML로 해석하지 않는다). -->
      <p
        v-if="revisionNote !== ''"
        class="note"
      >
        {{ revisionNote }}
      </p>
      <div
        v-if="phase === 'revision' && canWrite"
        class="actions"
      >
        <button
          type="button"
          class="secondary"
          :disabled="locked"
          @click="returnToDraft(null)"
        >
          {{ UI.quote.approval.resume }}
        </button>
      </div>
    </div>

    <p
      v-if="notice !== ''"
      role="status"
      aria-live="polite"
      class="notice"
    >
      {{ notice }}
    </p>
  </section>
</template>

<style scoped>
h2 {
  margin: 0 0 8px;
  font-size: 16px;
  line-height: 1.3;
}

h3 {
  margin: 0 0 4px;
  font-size: 15px;
  line-height: 1.3;
}

.approval {
  box-sizing: border-box;
  display: grid;
  gap: 8px;
  margin: 0 0 12px;
  padding: 12px 16px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
}

.state,
.notice {
  color: var(--ink);
  font-weight: 600;
}

.alert {
  color: var(--bad);
}

.note {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--ink);
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.actions > * {
  box-sizing: border-box;
  display: inline-flex;
  flex: 1 1 140px;
  align-items: center;
  justify-content: center;
  width: auto;
  min-height: 44px;
  margin: 0;
  padding: 0 12px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.actions > button:disabled {
  cursor: default;
  opacity: 0.6;
}
</style>
