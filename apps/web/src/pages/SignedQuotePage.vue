<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import DocFrame from '../components/quote/DocFrame.vue'
import { tell } from '../lib/ask'
import { shareDocument } from '../lib/platform'
import { kstStamp, readSigned, type SignedCopy } from '../lib/signing'
import { supabase } from '../lib/supabase'
import { ERROR_MESSAGES, UI, messageFor } from '../messages'
import { useSession } from '../stores/session'

const route = useRoute()
const session = useSession()
const quoteId = computed(() => String(route.params.id))

// 화면에 보이는 서명본. 읽는 중이거나 다른 견적이면 null이라 옛 문서가 남지 않는다.
interface Shown { quoteNo: string; consultId: string; replaced: boolean; copy: SignedCopy }
const shown = ref<Shown | null>(null)
const loading = ref(false)
const notFound = ref(false)
const error = ref('')
const frame = ref<InstanceType<typeof DocFrame> | null>(null)

// 다시 읽을 때마다 번호를 올린다. 늦게 끝난 옛 응답은 번호가 다르므로 버린다.
let seq = 0

async function load(): Promise<void> {
  const id = quoteId.value
  const mine = ++seq
  shown.value = null
  notFound.value = false
  error.value = ''
  loading.value = true
  try {
    const [q, copy] = await Promise.all([
      supabase.from('quotes').select('quote_no, consult_id').eq('id', id).maybeSingle(),
      readSigned(id),
    ])
    if (q.error) throw q.error
    if (mine !== seq) return
    const row = q.data as { quote_no: string; consult_id: string } | null
    if (row === null || copy === null) {
      notFound.value = true
      return
    }
    // 상담의 서명본 번호만 읽는다. 다르면 이 견적은 대체된 서명본이다.
    const c = await supabase.from('consults').select('signed_quote_id').eq('id', row.consult_id).maybeSingle()
    if (c.error) throw c.error
    if (mine !== seq) return
    const signedId = (c.data as { signed_quote_id: string | null } | null)?.signed_quote_id ?? null
    shown.value = { quoteNo: row.quote_no, consultId: row.consult_id, replaced: signedId !== id, copy }
  } catch (e) {
    if (mine === seq) error.value = messageFor(e)
  } finally {
    if (mine === seq) loading.value = false
  }
}

// 견적·사용자·업체가 바뀌면 옛 문서를 지우고 다시 읽는다. 사용자나 업체가 없으면 읽지 않는다.
watch(
  () => `${quoteId.value}|${session.user?.id ?? ''}|${session.membership?.tenantId ?? ''}`,
  () => {
    if (session.user !== null && session.membership !== null) {
      void load()
      return
    }
    seq += 1
    shown.value = null
    loading.value = false
  },
  { immediate: true },
)

function print(): void {
  frame.value?.print()
}

// 화면에 보이는 서명본 그대로를 파일로 넘긴다
const sharing = ref(false)
async function share(): Promise<void> {
  const doc = shown.value
  if (doc === null || sharing.value) return
  sharing.value = true
  try {
    await shareDocument(doc.copy.docHtml, `${UI.quote.signed.fileName}_${doc.quoteNo}`)
  } catch {
    void tell(UI.quote.signed.shareFailed)
  } finally {
    sharing.value = false
  }
}
</script>

<template>
  <main class="quote-page">
    <header class="topbar">
      <div class="bar-row">
        <RouterLink
          :to="shown !== null ? { name: 'consult', params: { id: shown.consultId } } : { name: 'consults' }"
          class="back"
        >
          {{ UI.quote.back }}
        </RouterLink>
        <span
          v-if="shown !== null"
          class="quote-no"
        >{{ shown.quoteNo }}</span>
        <button
          v-if="shown !== null"
          type="button"
          class="primary print"
          @click="print"
        >
          {{ UI.quote.signed.print }}
        </button>
        <button
          v-if="shown !== null"
          type="button"
          class="primary print"
          :disabled="sharing"
          @click="share"
        >
          {{ UI.quote.signed.share }}
        </button>
      </div>
    </header>

    <h1 tabindex="-1">
      {{ UI.quote.signed.heading }}
    </h1>

    <p
      v-if="loading"
      class="notice"
    >
      {{ UI.quote.signed.loading }}
    </p>
    <p
      v-else-if="notFound"
      role="alert"
      class="alert"
    >
      {{ ERROR_MESSAGES.not_found }}
    </p>
    <div
      v-else-if="error !== ''"
      class="alert-box"
    >
      <p
        role="alert"
        class="alert"
      >
        {{ error }}
      </p>
      <button
        type="button"
        class="secondary inline"
        @click="load"
      >
        {{ UI.quote.signed.retry }}
      </button>
    </div>
    <template v-else-if="shown !== null">
      <p class="signed-meta">
        <span>{{ UI.quote.signed.signedBy(kstStamp(shown.copy.signedAt), shown.copy.signerName) }}</span>
        <span v-if="shown.copy.channel === 'online'">{{ UI.quote.signed.online }}</span>
        <span
          v-if="shown.replaced"
          class="replaced"
        >{{ UI.quote.signed.replaced }}</span>
      </p>
      <div class="doc-stage">
        <DocFrame
          ref="frame"
          :html="shown.copy.docHtml"
          :title="UI.quote.signed.frameTitle"
        />
      </div>
    </template>
  </main>
</template>

<style scoped>
.quote-page {
  box-sizing: border-box;
  max-width: 1200px;
  margin: 0 auto;
  padding: 0 16px 48px;
}

h1 {
  margin: 16px 0;
  font-size: 27px;
  line-height: 1.3;
}

/* 휴대폰은 두 줄(뒤로·번호·인쇄), 태블릿 이상은 한 줄 */
.topbar {
  position: sticky;
  top: 0;
  z-index: 10;
  box-sizing: border-box;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  min-height: 56px;
  margin: 0 -16px;
  padding: 8px 16px;
  background: var(--card);
  border-bottom: 1px solid var(--line);
}

.bar-row {
  display: flex;
  flex: 0 0 100%;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
  min-height: 40px;
}

@media (min-width: 768px) {
  .quote-page {
    padding: 0 24px 48px;
  }

  .topbar {
    flex-wrap: nowrap;
    margin: 0 -24px;
    padding: 8px 24px;
  }

  .bar-row {
    flex: 0 1 auto;
    flex-wrap: nowrap;
  }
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

/* 인쇄·공유는 이 화면의 주요 행동이라 48px다. 휴대폰 한 줄에 둘 다 들어가게 폭은 글자에 맞춘다 */
.print {
  width: auto;
  min-width: 0;
  min-height: 48px;
  margin-top: 0;
  padding: 0 14px;
}

.alert-box {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 12px;
}

.alert {
  margin: 0 0 12px;
  color: var(--bad);
  font-weight: 600;
}

.signed-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  margin: 0 0 12px;
  color: var(--ink);
  font-weight: 600;
}

.replaced {
  color: var(--bad);
}

/* 문서는 중립 바탕 위에 가운데 놓는다. 문서 폭은 DocFrame이 794px까지로 제한한다 */
.doc-stage {
  box-sizing: border-box;
  padding: 16px;
  border-radius: 14px;
  background: var(--wash);
}
</style>
