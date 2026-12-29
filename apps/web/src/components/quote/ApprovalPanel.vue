<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import { clock } from '../../lib/clock'
import {
  type ApprovalInfo,
  approvalLink,
  approvalPhase,
  cancelApproval,
  createApproval,
  readApproval,
  reissueApproval,
  smsHref,
} from '../../lib/approval'
import { canShare, shareLink, webOrigin } from '../../lib/platform'
import type { SignError } from '../../lib/signing'
import { DEFAULT_ERROR, ERROR_MESSAGES, NETWORK_ERROR, UI, errorText } from '../../messages'

// 상담자 승인 요청 패널. 승인 대기·기한 만료·고객 수정 요청을 보이고, 링크를 만들거나 다시 보내거나 취소한다.
// 링크 토큰은 만들거나 다시 보낸 직후 이 컴포넌트 메모리에만 두고, 견적이 바뀌면 버린다. 저장하거나 기록하지 않는다.
const props = defineProps<{
  quoteId: string
  status: string
  customerPhone: string
  canSign: boolean
  canWrite: boolean
  // 상위 화면이 저장·다시 읽기 중이면 참. 그동안 버튼을 막는다.
  pending?: boolean
}>()
const emit = defineEmits<{
  changed: []
}>()

const uid = useId()
const info = ref<ApprovalInfo | null>(null)
const link = ref<{ token: string; expiresAt: string } | null>(null)
const busy = ref(false)
const notice = ref('')
// 버튼을 막는 조건. 만들기는 상위 화면이 이미 막아 두므로 busy만 본다.
const locked = computed(() => busy.value || props.pending === true)

const phase = computed(() => approvalPhase(props.status, info.value, clock.value))
const showRevision = computed(() => phase.value === 'revision' || info.value?.status === 'revision')
const revisionNote = computed(() => info.value?.note ?? '')
const deadline = computed(() => (info.value === null ? '' : stamp(info.value.expiresAt)))
const url = computed(() => (link.value === null ? '' : approvalLink(webOrigin(), link.value.token)))
const visible = computed(() => phase.value !== null || showRevision.value || link.value !== null || notice.value !== '')

// 기한 글자: 월·일 시:분(지역 시간)
function stamp(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}월 ${d.getDate()}일 ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// 서버 오류 코드를 상담자 화면 문구로. 원문 메시지는 화면에 보이지 않는다.
function codeText(code: SignError): string {
  if (code === 'network') return NETWORK_ERROR
  return ERROR_MESSAGES[code] ?? DEFAULT_ERROR
}

function selectAll(e: FocusEvent): void {
  ;(e.target as HTMLInputElement).select()
}

// 견적이 바뀌면 이전 견적의 승인 정보·링크·안내를 버린다. 읽기 응답이 늦게 와도 지금 견적의 것만 보인다.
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
    link.value = null
    notice.value = ''
  },
)
watch(() => [props.quoteId, props.status], () => void refresh(), { immediate: true })
// 견적이 더 이상 승인 대기(sent)가 아니면(승인됨, 다른 곳에서 무효 등) 링크 상자를 비운다
watch(
  () => props.status,
  (status) => {
    if (status !== 'sent') link.value = null
  },
)

// 링크 만들기(상위 화면이 저장과 합계를 확인한 뒤 부른다). 토큰은 이 응답에서만 받는다.
// 견적 번호는 호출한 쪽이 시작할 때 붙잡은 값이다. 지금 보이는 견적과 다르면 아무것도 하지 않는다.
async function create(args: { quoteId: string; version: number; total: number }): Promise<void> {
  if (busy.value) return
  const id = args.quoteId
  if (id !== props.quoteId) return
  busy.value = true
  notice.value = ''
  try {
    const r = await createApproval({ quoteId: id, version: args.version, total: args.total })
    if (id !== props.quoteId) return
    if (r.kind === 'amount') {
      notice.value = UI.quote.sign.amountChanged(r.serverTotal.toLocaleString('ko-KR'))
    } else if (r.kind === 'error') {
      notice.value = codeText(r.code)
    } else {
      link.value = { token: r.token, expiresAt: r.expiresAt }
      notice.value = UI.quote.approval.created
    }
  } finally {
    busy.value = false
    await settle(id)
  }
}

// 링크 다시 보내기: 이전 링크를 막고 새 토큰을 받는다(문서·기한은 그대로). 실패하면 이전 링크는 더 믿지 않는다.
async function resend(): Promise<void> {
  if (locked.value || !window.confirm(UI.quote.approval.confirmResend)) return
  const id = props.quoteId
  busy.value = true
  notice.value = ''
  try {
    const r = await reissueApproval(id)
    if (id !== props.quoteId) return
    link.value = r
    notice.value = UI.quote.approval.reissued
  } catch (e) {
    if (id !== props.quoteId) return
    link.value = null
    notice.value = errorText(e)
  } finally {
    busy.value = false
    await settle(id)
  }
}

// 초안으로 되돌리기: 취소(대기 중 링크 막기)와 수정 시작(고객 수정 요청 뒤)에 쓴다. 확인 문구가 null이면 묻지 않는다.
async function returnToDraft(question: string | null): Promise<void> {
  if (locked.value || (question !== null && !window.confirm(question))) return
  const id = props.quoteId
  busy.value = true
  notice.value = ''
  try {
    await cancelApproval(id)
    if (id !== props.quoteId) return
    link.value = null
    notice.value = UI.quote.approval.cancelled
  } catch (e) {
    // 취소가 서버에서 적용됐을 수도 있다. 링크 상자는 비우고, 아래 settle이 상태를 다시 읽는다.
    if (id !== props.quoteId) return
    link.value = null
    notice.value = errorText(e)
  } finally {
    busy.value = false
    await settle(id)
  }
}

async function copy(): Promise<void> {
  try {
    await navigator.clipboard.writeText(url.value)
    notice.value = UI.quote.approval.copied
  } catch {
    notice.value = UI.quote.approval.copyFailed
  }
}

async function share(): Promise<void> {
  try {
    await shareLink(UI.quote.approval.shareTitle, url.value)
  } catch {
    // 공유 창을 닫았거나 공유가 막힌 경우: 안내하지 않는다(링크 복사 칸은 그대로 있다)
  }
}

defineExpose({ create })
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
        v-if="canSign || canWrite"
        class="actions"
      >
        <button
          v-if="canSign"
          type="button"
          class="secondary"
          :disabled="locked"
          @click="resend"
        >
          {{ UI.quote.approval.resend }}
        </button>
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

    <div
      v-if="link !== null"
      class="link-box"
    >
      <label :for="`${uid}-link`">{{ UI.quote.approval.linkLabel }}</label>
      <input
        :id="`${uid}-link`"
        class="link-input"
        type="text"
        readonly
        :value="url"
        @focus="selectAll"
      >
      <p class="once">
        {{ UI.quote.approval.linkOnce }}
      </p>
      <div class="actions">
        <button
          v-if="canShare"
          type="button"
          class="secondary"
          @click="share"
        >
          {{ UI.quote.approval.share }}
        </button>
        <a
          class="secondary link-button"
          :href="smsHref(customerPhone, UI.quote.approval.smsBody(url))"
        >
          {{ UI.quote.approval.sms }}
        </a>
        <button
          type="button"
          class="secondary"
          @click="copy"
        >
          {{ UI.quote.approval.copy }}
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
.notice,
.once {
  margin: 0;
  color: var(--mut);
  font-size: 14px;
}

.state {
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

.actions > *,
.link-button {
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
  text-decoration: none;
  cursor: pointer;
}

.actions > button:disabled {
  cursor: default;
  opacity: 0.6;
}

.link-box {
  display: grid;
  gap: 8px;
}

.link-box label {
  font-size: 14px;
  color: var(--mut);
}

.link-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  font: inherit;
  color: var(--ink);
  background: var(--wash);
}
</style>
