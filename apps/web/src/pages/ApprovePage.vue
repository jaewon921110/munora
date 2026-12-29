<script setup lang="ts">
import LegalLinks from '../components/LegalLinks.vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import DocFrame from '../components/quote/DocFrame.vue'
import SignaturePad from '../components/quote/SignaturePad.vue'
import { approvalErrorText, approveApproval, readToken, reviseApproval, viewApproval, type ActionResult, type ViewResult } from '../lib/approval'
import { kstStamp } from '../lib/signing'
import { UI } from '../messages'

// 서명 PNG는 서버가 273,090자 이하만 받는다
const PNG_MAX = 273090

// 고객 화면: 로그인 없이 연다. 토큰은 주소 해시에서 읽고, 저장하거나 기록하지 않는다.
// 세션·업체 정보는 읽지 않는다(라우터가 이 화면은 가드를 건너뛴다).
const route = useRoute()
const token = computed(() => readToken(route.hash))

// 첫 조회가 오기 전에는 null. 승인·수정 요청 뒤에는 결과 상태로 바뀐다.
const screen = ref<ViewResult | null>(null)
const loading = ref(true)
// 방금 승인이 접수되었는지(상태가 approved일 때 문구를 고른다)
const doneNow = ref(false)
const actionError = ref('')
const busy = ref(false)

const name = ref('')
const agreed = ref(false)
const padSigned = ref(false)
const pad = ref<InstanceType<typeof SignaturePad> | null>(null)
const reviseOpen = ref(false)
const note = ref('')

// 응답이 오기 전에 화면을 떠났거나 다른 토큰으로 바뀌었으면 결과를 쓰지 않는다
let alive = true
let seq = 0
onBeforeUnmount(() => {
  alive = false
})

// 대기 중일 때만 문서와 기한을 보인다
const pendingView = computed(() => {
  const s = screen.value
  return s !== null && s.state === 'pending' && typeof s.docHtml === 'string' ? { docHtml: s.docHtml, expiresAt: s.expiresAt } : null
})

// 승인 뒤 서명본(서버가 30일 동안만 준다)
const copyView = computed(() => {
  const s = screen.value
  return s !== null && s.state === 'approved' && typeof s.docHtml === 'string' ? { docHtml: s.docHtml, expiresAt: s.expiresAt } : null
})
const copyFrame = ref<InstanceType<typeof DocFrame> | null>(null)

const deadlineText = computed(() => {
  const p = pendingView.value
  return p === null || p.expiresAt === undefined ? '' : UI.approve.deadline(kstStamp(p.expiresAt))
})

// 상태 한 문장. 대기·오류일 때는 비운다(오류는 alertText가 맡는다).
const statusText = computed(() => {
  if (loading.value) return UI.approve.loading
  const s = screen.value
  if (s === null || s.state === 'pending' || s.state === 'error') return ''
  return doneNow.value ? UI.approve.done : UI.approve.states[s.state]
})

// 오류 문구: 직접 한 동작의 오류가 우선이고, 아니면 조회 오류
const alertText = computed(() => {
  if (actionError.value !== '') return actionError.value
  const s = screen.value
  return s?.state === 'error' ? approvalErrorText(s.code) : ''
})

// 승인 버튼이 꺼진 이유 한 줄
const reason = computed(() => {
  if (busy.value) return ''
  if (name.value.trim() === '') return UI.approve.needName
  if (!padSigned.value) return UI.approve.needSign
  if (!agreed.value) return UI.approve.needAgree
  return ''
})
const canApprove = computed(() => !busy.value && reason.value === '')

function onPad(signed: boolean): void {
  padSigned.value = signed
}
function clearPad(): void {
  if (!padSigned.value || window.confirm(UI.approve.confirmClear)) pad.value?.clear()
}

// 링크 상태를 다시 읽는다. 대기 중 입력(이름·서명·동의)은 그대로 둔다.
async function load(): Promise<void> {
  const mine = ++seq
  doneNow.value = false
  actionError.value = ''
  const t = token.value
  if (t === null) {
    loading.value = false
    screen.value = { state: 'not_found' }
    return
  }
  loading.value = true
  const result = await viewApproval(t)
  if (!alive || mine !== seq) return
  loading.value = false
  screen.value = result
}

// 승인·수정 요청의 결과를 화면 상태에 옮긴다. 대기 밖 상태가 되었으면 그 상태 문구를 보인다.
function applyResult(result: ActionResult, target: 'approved' | 'revision'): void {
  if (result.kind === 'done') {
    doneNow.value = target === 'approved'
    screen.value = { state: target }
    return
  }
  if (result.kind === 'state') {
    screen.value = { state: result.state }
    return
  }
  actionError.value = approvalErrorText(result.code)
}

async function approve(): Promise<void> {
  const t = token.value
  if (t === null || !canApprove.value) return
  const png = pad.value?.toPng() ?? ''
  actionError.value = ''
  if (png.length > PNG_MAX) {
    actionError.value = UI.approve.tooLarge
    return
  }
  const mine = seq
  busy.value = true
  const result = await approveApproval(t, name.value.trim(), png)
  if (!alive || mine !== seq) return
  busy.value = false
  applyResult(result, 'approved')
  if (result.kind !== 'done') return
  // 서명본을 바로 보여 준다. 읽지 못하면 접수 문구만 남긴다.
  const view = await viewApproval(t)
  if (alive && mine === seq && view.state === 'approved') screen.value = view
}

async function sendRevise(): Promise<void> {
  const t = token.value
  if (t === null || busy.value) return
  const text = note.value.trim()
  if (text === '') {
    actionError.value = UI.approve.needNote
    return
  }
  const mine = seq
  busy.value = true
  actionError.value = ''
  const result = await reviseApproval(t, text)
  if (!alive || mine !== seq) return
  busy.value = false
  applyResult(result, 'revision')
}

// 다른 링크(해시)로 바뀌면 입력을 비우고 새로 읽는다
watch(
  token,
  () => {
    name.value = ''
    agreed.value = false
    padSigned.value = false
    reviseOpen.value = false
    note.value = ''
    busy.value = false
    void load()
  },
  { immediate: true },
)
</script>

<template>
  <main class="approve-page">
    <h1 tabindex="-1">
      {{ UI.approve.heading }}
    </h1>
    <LegalLinks />

    <div
      role="status"
      class="status"
    >
      {{ statusText }}
    </div>

    <div
      v-if="alertText !== ''"
      class="alert-box"
    >
      <p
        role="alert"
        class="alert"
      >
        {{ alertText }}
      </p>
      <button
        type="button"
        class="secondary inline"
        :disabled="busy"
        @click="load"
      >
        {{ UI.approve.retry }}
      </button>
    </div>

    <section
      v-if="copyView !== null"
      class="approve-copy"
    >
      <p
        v-if="copyView.expiresAt !== undefined"
        class="deadline"
      >
        {{ UI.approve.copyUntil(kstStamp(copyView.expiresAt)) }}
      </p>
      <button
        type="button"
        class="secondary inline"
        @click="copyFrame?.print()"
      >
        {{ UI.approve.print }}
      </button>
      <div class="doc-stage">
        <DocFrame
          ref="copyFrame"
          :html="copyView.docHtml"
          :title="UI.approve.copyTitle"
        />
      </div>
    </section>

    <section
      v-if="pendingView !== null"
      :key="token ?? ''"
      class="approve-body"
    >
      <div class="doc-col">
        <p class="deadline">
          {{ deadlineText }}
        </p>
        <div class="doc-stage">
          <DocFrame
            :html="pendingView.docHtml"
            :title="UI.approve.frameTitle"
          />
        </div>
      </div>

      <div class="approve-side">
        <form
          class="approve-form"
          @submit.prevent="approve"
        >
          <div class="field">
            <label for="approve-name">{{ UI.approve.nameLabel }}</label>
            <input
              id="approve-name"
              v-model="name"
              type="text"
              maxlength="60"
              autocomplete="off"
              :disabled="busy"
            >
          </div>

          <div class="field">
            <span class="field-label">{{ UI.approve.pad }}</span>
            <div class="pad-frame">
              <SignaturePad
                ref="pad"
                :label="UI.approve.pad"
                :disabled="busy"
                @change="onPad"
              />
            </div>
            <p class="hint">
              {{ UI.approve.padHint }}
            </p>
            <div class="pad-tools">
              <button
                type="button"
                class="secondary"
                :disabled="busy"
                @click="pad?.undo()"
              >
                {{ UI.approve.undo }}
              </button>
              <button
                type="button"
                class="secondary"
                :disabled="busy"
                @click="clearPad"
              >
                {{ UI.approve.clear }}
              </button>
            </div>
          </div>

          <label class="agree">
            <input
              v-model="agreed"
              type="checkbox"
              :disabled="busy"
            >
            <span>{{ UI.approve.agree }}</span>
          </label>

          <p
            v-if="reason !== ''"
            id="approve-reason"
            class="reason"
          >
            {{ reason }}
          </p>
          <button
            type="submit"
            class="primary"
            :disabled="!canApprove"
            :aria-describedby="reason !== '' ? 'approve-reason' : undefined"
          >
            {{ busy ? UI.approve.approving : UI.approve.approve }}
          </button>
        </form>

        <div class="revise">
          <button
            type="button"
            class="secondary"
            :disabled="busy"
            aria-controls="revise-box"
            :aria-expanded="reviseOpen ? 'true' : 'false'"
            @click="reviseOpen = !reviseOpen"
          >
            {{ UI.approve.revise }}
          </button>
          <form
            v-if="reviseOpen"
            id="revise-box"
            class="revise-form"
            @submit.prevent="sendRevise"
          >
            <label for="revise-note">{{ UI.approve.reviseLabel }}</label>
            <textarea
              id="revise-note"
              v-model="note"
              maxlength="1000"
              rows="5"
              :disabled="busy"
            />
            <button
              type="submit"
              class="secondary"
              :disabled="busy"
            >
              {{ busy ? UI.approve.reviseSending : UI.approve.reviseSend }}
            </button>
          </form>
        </div>
      </div>
    </section>
  </main>
</template>

<style scoped>
h1 {
  margin: 16px 0 8px;
  font-size: 27px;
  line-height: 1.3;
}

.approve-page {
  box-sizing: border-box;
  max-width: 1200px;
  margin: 0 auto;
  padding: 0 16px 48px;
}

.status {
  min-height: 1.5em;
  margin-bottom: 12px;
  color: var(--ink);
  font-weight: 600;
}

.alert-box {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 12px;
}

.alert {
  margin: 0;
}

.inline {
  width: auto;
  min-width: 96px;
  margin-top: 0;
  padding: 0 16px;
}

.approve-body {
  display: grid;
  gap: 24px;
  min-width: 0;
}

.deadline {
  margin: 0 0 8px;
  color: var(--mut);
}

.approve-copy .inline {
  margin-bottom: 12px;
}

/* 문서는 중립 바탕 위에 둔다. 문서 폭은 DocFrame이 794px까지로 제한한다 */
.doc-stage {
  box-sizing: border-box;
  padding: 16px;
  border-radius: 14px;
  background: var(--wash);
}

.approve-side {
  display: grid;
  gap: 16px;
  min-width: 0;
}

.approve-form {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.field-label {
  display: block;
  margin-bottom: 6px;
  font-weight: 600;
  color: var(--ink);
}

.pad-frame {
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
}

.hint {
  margin: 6px 0 0;
  font-size: 14px;
  color: var(--mut);
}

.pad-tools {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.pad-tools button {
  margin-top: 8px;
}

.agree {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  font-weight: 600;
  color: var(--ink);
}

.agree input {
  flex: none;
  width: 24px;
  height: 24px;
  margin: 0;
}

.reason {
  margin: 4px 0 0;
  font-size: 14px;
  color: var(--mut);
}

.revise {
  display: grid;
  gap: 8px;
}

.revise-form {
  display: grid;
  gap: 8px;
}

.revise-form label {
  font-weight: 600;
  color: var(--ink);
}

.revise-form textarea {
  box-sizing: border-box;
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
  font: inherit;
  font-size: 16px;
  resize: vertical;
}

@media (min-width: 768px) {
  .approve-page {
    padding: 0 24px 48px;
  }

  .approve-body {
    grid-template-columns: minmax(0, 1fr) 360px;
    align-items: start;
  }
}
</style>
