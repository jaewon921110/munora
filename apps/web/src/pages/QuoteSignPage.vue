<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { RouterLink, onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import DocFrame from '../components/quote/DocFrame.vue'
import SignaturePad from '../components/quote/SignaturePad.vue'
import { lockReason } from '../lib/approval'
import { signBlocker } from '../lib/quote'
import { previewDoc, submitSignature, type SignError } from '../lib/signing'
import { ERROR_MESSAGES, UI } from '../messages'
import { useCompany } from '../stores/company'
import { useQuoteEditor } from '../stores/quoteEditor'
import { useSession } from '../stores/session'

// 서명본 PNG는 서버가 273,090자 이하만 받는다
const PNG_MAX = 273090
// 이 오류가 오면 서명 칸과 입력을 잠그고 견적으로 돌아가게 한다
const LOCKING: readonly string[] = ['consult_closed', 'consult_done', 'forbidden', 'not_found']

const route = useRoute()
const router = useRouter()
const store = useQuoteEditor()
const session = useSession()
const company = useCompany()
const quoteId = computed(() => String(route.params.id))
// 서명 화면을 떠나는 모든 길은 고객 보기(customer=1)로 간다. 원가·마진이 보이는 편집 화면으로 돌아가지 않는다.
const backToQuote = computed(() => ({ name: 'quote', params: { id: quoteId.value }, query: { customer: '1' } }))

// 사용자·업체·견적이 바뀌면 이름·획·동의를 비운다. 옛 응답은 번호가 다르므로 버린다.
const scope = computed(() => `${quoteId.value}|${session.user?.id ?? ''}|${session.membership?.tenantId ?? ''}`)
let seq = 0
// 화면을 떠나면 false. 떠난 뒤 도착한 응답은 라우터·저장소를 건드리지 않는다.
let alive = true
onBeforeUnmount(() => {
  alive = false
})

const name = ref('')
const nameEdited = ref(false)
const agreed = ref(false)
const padSigned = ref(false)
const pad = ref<InstanceType<typeof SignaturePad> | null>(null)
const busy = ref(false)
// 서버가 돌려준 결과. failure는 버튼 종류를, errorText는 문구를 정한다.
const failure = ref<SignError | 'amount' | null>(null)
const errorText = ref('')
// 합계 변경 뒤 다시 읽은 미리보기가 서버 합계와 다르면 참. 떠날 때까지 서명을 막는다.
const unconfirmed = ref(false)

// 화면이 보여 줄 견적인가(다시 읽는 중에도 같은 견적이면 참이라 서명 칸이 유지된다)
const ready = computed(
  () => store.quote !== null && store.quote.id === quoteId.value && store.doc !== null && store.consult !== null,
)
const locked = computed(
  () => busy.value || store.loading || (failure.value !== null && LOCKING.includes(failure.value)),
)

// 서명을 막는 이유. 있으면 이유와 '견적으로 돌아가기'만 보인다.
// 승인 대기(sent)·수정 요청 중이면 견적 화면과 같은 잠김 이유를 먼저 보인다.
const blocker = computed(() => {
  if (!ready.value) return ''
  const locked = store.quote === null ? null : lockReason(store.quote.status)
  if (locked !== null) return locked
  return signBlocker({
    dirty: store.state === 'dirty' || store.state === 'saving' || store.state === 'error',
    conflict: store.state === 'conflict',
    view: store.view,
    canSign: session.membership?.can.sign === true,
    readonly: store.readonly,
  })
})

// 업체 정보를 읽었고 이유가 없을 때만 폼을 보인다
const formShown = computed(() => ready.value && company.loaded && blocker.value === '')

// 서명 전 미리보기. 원가는 previewDoc이 빼고, 합계도 이 미리보기가 준 값을 보낸다.
const preview = computed(() => {
  const q = store.quote
  const c = store.consult
  const d = store.doc
  if (!formShown.value || q === null || c === null || d === null) return null
  const f = company.form
  return previewDoc({
    doc: d,
    input: store.input,
    quoteNo: q.quoteNo,
    supplier: { name: f.name, owner: f.owner_name, bizNo: f.biz_no, address: f.address, phone: f.phone, footer: f.footer },
    customer: { name: c.customerName, phone: c.customerPhone, address: c.siteAddress },
    now: new Date(),
  })
})

const totalText = computed(() =>
  preview.value === null ? UI.quote.total.none : `${preview.value.total.toLocaleString('ko-KR')}${UI.pricing.unitWon}`,
)
const totalLabel = computed(() =>
  store.doc?.settings.vatDisplay === 'inclusive' ? UI.quote.total.totalInclusive : UI.quote.total.totalExclusive,
)
const headNo = computed(() => (store.quote !== null && store.quote.id === quoteId.value ? store.quote.quoteNo : ''))

// 제출 버튼이 꺼진 이유 한 줄. 잠긴 상태의 이유는 오류 문구가 맡는다.
const submitReason = computed(() => {
  if (store.loading) return UI.quote.loading
  if (locked.value) return ''
  if (name.value.trim() === '') return UI.quote.sign.needName
  if (!padSigned.value) return UI.quote.sign.needSign
  if (!agreed.value) return UI.quote.sign.needAgree
  return ''
})
const canSubmit = computed(() => !locked.value && submitReason.value === '' && preview.value !== null && !unconfirmed.value)

function textFor(code: SignError): string {
  if (code === 'unauthorized') return UI.quote.sign.unauthorized
  if (code === 'network') return UI.quote.sign.offline
  return ERROR_MESSAGES[code]
}

function onPadChange(signed: boolean): void {
  padSigned.value = signed
}
function clearPad(): void {
  if (!padSigned.value || window.confirm(UI.quote.sign.confirmClear)) pad.value?.clear()
}
// 그린 서명은 화면을 나가면 사라진다. 서명이 끝났거나 로그인이 바뀐 이동은 묻지 않는다.
const userAtOpen = session.user?.id
onBeforeRouteLeave((to) => {
  if (!padSigned.value || to.name === 'quote-signed' || session.user?.id !== userAtOpen) return true
  return window.confirm(UI.quote.sign.confirmLeave)
})
function onName(): void {
  nameEdited.value = true
}

// 새로 불러오기: 같은 견적을 다시 읽는다. 동의는 풀고, 이름과 서명은 그대로 둔다.
function reload(): void {
  if (!alive) return
  agreed.value = false
  failure.value = null
  errorText.value = ''
  void store.load(quoteId.value)
}

// 보내기. 두 번 눌러도 요청은 한 번만 간다. 응답이 옛 견적·사용자의 것이면 버린다.
async function submit(): Promise<void> {
  const p = preview.value
  const version = store.quote?.version
  if (!canSubmit.value || p === null || version === undefined || busy.value) return
  const id = quoteId.value
  const png = pad.value?.toPng() ?? ''
  failure.value = null
  errorText.value = ''
  if (png.length > PNG_MAX) {
    errorText.value = UI.quote.sign.tooLarge
    return
  }
  const mine = seq
  busy.value = true
  const outcome = await submitSignature({
    quoteId: id,
    version,
    total: p.total,
    signerName: name.value.trim(),
    signaturePng: png,
    agreed: true,
  })
  // 응답이 오기 전에 화면을 떠났거나 견적·사용자가 바뀌었으면 결과를 쓰지 않는다(다른 견적을 읽거나 이동하지 않는다)
  if (!alive || mine !== seq) return
  busy.value = false
  if (outcome.kind === 'signed') {
    await router.replace({ name: 'quote-signed', params: { id } })
    return
  }
  if (outcome.kind === 'amount') {
    // 합계가 바뀌었다: 새 합계를 알리고, 견적을 다시 읽어 미리보기를 고친다
    agreed.value = false
    failure.value = 'amount'
    errorText.value = UI.quote.sign.amountChanged(outcome.serverTotal.toLocaleString('ko-KR'))
    if (alive && mine === seq) await store.load(id)
    if (!alive || mine !== seq) return
    // 다시 읽은 미리보기 합계가 서버 합계와 다르면 어떤 금액에 동의하는지 화면이 보여 주지 못한다. 서명을 막는다.
    if (preview.value?.total !== outcome.serverTotal) {
      unconfirmed.value = true
      errorText.value = UI.quote.sign.amountUnconfirmed
    }
    return
  }
  if (outcome.code === 'conflict') agreed.value = false
  failure.value = outcome.code
  errorText.value = textFor(outcome.code)
}

// 견적·사용자·업체가 바뀌면 입력을 비우고 다시 읽는다. 사용자나 업체가 없으면 읽지 않는다.
watch(
  scope,
  () => {
    seq += 1
    busy.value = false
    name.value = ''
    nameEdited.value = false
    agreed.value = false
    padSigned.value = false
    unconfirmed.value = false
    failure.value = null
    errorText.value = ''
    if (session.user !== null && session.membership !== null) {
      void store.load(quoteId.value)
      void company.load()
    }
  },
  { immediate: true },
)

// 상담 고객 이름이 기본값이다. 직접 고친 뒤에는 덮어쓰지 않는다.
watch(
  () => (store.quote?.id === quoteId.value && !store.loading ? store.consult : null),
  (c) => {
    if (c !== null && !nameEdited.value) name.value = c.customerName
  },
  { immediate: true },
)

// 이미 서명된 견적이면 서명본으로 바꾼다
watch(
  () => (store.quote?.id === quoteId.value && store.quote.status === 'signed' ? quoteId.value : ''),
  (id) => {
    if (id !== '') void router.replace({ name: 'quote-signed', params: { id } })
  },
  { immediate: true },
)

// 사용자가 바뀌면 홈으로 간다(이름·획은 위 감시가 비운다)
watch(
  () => session.user?.id,
  () => {
    void router.replace({ name: 'home' })
  },
)
</script>

<template>
  <main class="quote-page">
    <header class="topbar">
      <RouterLink
        :to="backToQuote"
        class="back"
      >
        {{ UI.quote.sign.backToQuote }}
      </RouterLink>
      <span
        v-if="headNo !== ''"
        class="quote-no"
      >{{ headNo }}</span>
    </header>

    <h1 tabindex="-1">
      {{ UI.quote.sign.heading }}
    </h1>

    <p
      v-if="!ready && store.loading"
      class="notice"
    >
      {{ UI.quote.loading }}
    </p>
    <div
      v-else-if="!ready && store.error !== ''"
      class="alert-box"
    >
      <p
        role="alert"
        class="alert"
      >
        {{ store.error }}
      </p>
      <button
        type="button"
        class="secondary inline"
        @click="store.load(quoteId)"
      >
        {{ UI.quote.retry }}
      </button>
    </div>
    <p
      v-else-if="!ready"
      class="notice"
    >
      {{ UI.quote.loading }}
    </p>
    <p
      v-else-if="!company.loaded && company.busy"
      class="notice"
    >
      {{ UI.quote.loading }}
    </p>
    <div
      v-else-if="!company.loaded"
      class="alert-box"
    >
      <p
        role="alert"
        class="alert"
      >
        {{ UI.quote.sign.companyFailed }}
      </p>
      <button
        type="button"
        class="secondary inline"
        @click="company.load()"
      >
        {{ UI.quote.sign.companyRetry }}
      </button>
    </div>
    <div
      v-else-if="blocker !== ''"
      class="alert-box"
    >
      <p class="notice">
        {{ blocker }}
      </p>
      <RouterLink
        :to="backToQuote"
        class="back"
      >
        {{ UI.quote.sign.backToQuote }}
      </RouterLink>
    </div>

    <!-- 폼은 한 번 만들어지면 머무른다(v-show). 서명 칸이 다시 읽는 동안에도 획을 잃지 않게 하려는 것이다. -->
    <div
      v-show="formShown"
      class="sign-layout"
    >
      <div class="doc-col">
        <p class="sum">
          <span class="label">{{ totalLabel }}</span>
          <span class="amount">{{ totalText }}</span>
        </p>
        <div class="doc-stage">
          <DocFrame
            :html="preview?.html ?? ''"
            :title="UI.quote.sign.frameTitle"
          />
        </div>
      </div>

      <form
        class="sign-form"
        @submit.prevent="submit"
      >
        <div
          v-if="errorText !== ''"
          class="alert-box"
        >
          <p
            role="alert"
            class="alert"
          >
            {{ errorText }}
          </p>
          <RouterLink
            v-if="unconfirmed"
            :to="backToQuote"
            class="back"
          >
            {{ UI.quote.sign.backToQuote }}
          </RouterLink>
          <button
            v-if="failure === 'conflict'"
            type="button"
            class="secondary inline"
            :disabled="store.loading"
            @click="reload"
          >
            {{ UI.quote.reload }}
          </button>
          <button
            v-else-if="failure === 'unauthorized' || failure === 'network' || failure === 'internal' || failure === 'invalid_input'"
            type="button"
            class="secondary inline"
            :disabled="busy"
            @click="submit"
          >
            {{ UI.quote.sign.retry }}
          </button>
          <RouterLink
            v-else-if="failure !== null && LOCKING.includes(failure)"
            :to="backToQuote"
            class="back"
          >
            {{ UI.quote.sign.backToQuote }}
          </RouterLink>
        </div>

        <div class="field">
          <label
            for="sign-name"
            class="field-label"
          >{{ UI.quote.sign.nameLabel }}</label>
          <input
            id="sign-name"
            v-model="name"
            type="text"
            maxlength="60"
            autocomplete="off"
            :disabled="locked"
            @input="onName"
          >
        </div>

        <div class="field">
          <span class="field-label">{{ UI.quote.sign.pad }}</span>
          <div class="pad-frame">
            <SignaturePad
              :key="scope"
              ref="pad"
              :disabled="locked"
              @change="onPadChange"
            />
          </div>
          <p class="hint">
            {{ UI.quote.sign.padHint }}
          </p>
          <div class="pad-tools">
            <button
              type="button"
              class="secondary"
              :disabled="locked"
              @click="pad?.undo()"
            >
              {{ UI.quote.sign.undo }}
            </button>
            <button
              type="button"
              class="secondary"
              :disabled="locked"
              @click="clearPad"
            >
              {{ UI.quote.sign.clear }}
            </button>
          </div>
        </div>

        <label class="agree">
          <input
            v-model="agreed"
            type="checkbox"
            :disabled="locked"
          >
          <span>{{ UI.quote.sign.agree }}</span>
        </label>

        <div class="submit-bar">
          <p
            v-if="submitReason !== ''"
            id="sign-reason"
            class="reason"
          >
            {{ submitReason }}
          </p>
          <button
            type="submit"
            class="primary submit"
            :disabled="!canSubmit"
            :aria-describedby="submitReason !== '' ? 'sign-reason' : undefined"
          >
            {{ busy ? UI.quote.sign.submitting : UI.quote.sign.submit }}
          </button>
        </div>
      </form>
    </div>
  </main>
</template>

<style scoped>
h1 {
  margin: 16px 0;
  font-size: 27px;
  line-height: 1.3;
}

.quote-page {
  box-sizing: border-box;
  max-width: 1200px;
  margin: 0 auto;
  padding: 0 16px 48px;
}

.topbar {
  position: sticky;
  top: 0;
  z-index: 10;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 56px;
  margin: 0 -16px;
  padding: 8px 16px;
  background: var(--card);
  border-bottom: 1px solid var(--line);
}

.back {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--main);
  font-weight: 600;
}

.quote-no {
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.inline {
  width: auto;
  min-width: 96px;
  margin-top: 0;
  min-height: 44px;
  padding: 0 16px;
}

.notice {
  margin: 0 0 12px;
  color: var(--mut);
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
  color: var(--bad);
  font-weight: 600;
}

.sign-layout {
  display: grid;
  gap: 24px;
  /* 휴대폰은 아래 고정 제출 영역 높이만큼 여백을 둬서 칸과 동의가 가려지지 않게 한다 */
  padding-bottom: calc(112px + env(safe-area-inset-bottom));
}

.sum {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  margin: 0 0 8px;
}

.sum .label {
  font-size: 14px;
  color: var(--mut);
}

.sum .amount {
  font-size: 24px;
  font-weight: 700;
  color: var(--ink);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

/* 문서는 중립 바탕 위에 가운데 놓는다. 문서 폭은 DocFrame이 794px까지로 제한한다 */
.doc-stage {
  box-sizing: border-box;
  padding: 16px;
  border-radius: 14px;
  background: var(--wash);
}

.sign-form {
  display: grid;
  gap: 16px;
  min-width: 0;
}

.field {
  display: grid;
  gap: 8px;
}

.field-label {
  font-weight: 600;
  color: var(--ink);
}

.field input[type='text'] {
  box-sizing: border-box;
  width: 100%;
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
  font: inherit;
  font-size: 16px;
}

.pad-frame {
  box-sizing: border-box;
  overflow: hidden;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
}

.hint {
  margin: 0;
  font-size: 14px;
  color: var(--mut);
}

.pad-tools {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.pad-tools button {
  margin-top: 0;
}

.agree {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  color: var(--ink);
  font-weight: 600;
}

.agree input {
  flex: none;
  width: 24px;
  height: 24px;
  margin: 10px 0;
}

/* 휴대폰은 화면 아래 고정, 태블릿 이상은 오른쪽 열 맨 아래 */
.submit-bar {
  position: fixed;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 20;
  display: grid;
  gap: 8px;
  box-sizing: border-box;
  padding: 8px 16px calc(8px + env(safe-area-inset-bottom));
  background: var(--card);
  border-top: 1px solid var(--edge);
}

.submit-bar .primary {
  min-height: 48px;
  margin-top: 0;
}

.reason {
  margin: 0;
  font-size: 14px;
  color: var(--mut);
}

@media (min-width: 768px) {
  .quote-page {
    padding: 0 24px 48px;
  }

  .topbar {
    margin: 0 -24px;
    padding: 8px 24px;
  }

  .sign-layout {
    grid-template-columns: minmax(0, 1fr) 360px;
    align-items: start;
    padding-bottom: 0;
  }

  .sign-form {
    align-content: start;
  }

  .submit-bar {
    position: static;
    padding: 0;
    border: 0;
    background: none;
  }
}
</style>
