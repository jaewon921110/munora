<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import EntryForm from '../components/ledger/EntryForm.vue'
import VendorForm from '../components/ledger/VendorForm.vue'
import { ask } from '../lib/ask'
import { VENDOR_INFO } from '../lib/ledger'
import { balanceText, type LedgerEntry } from '../lib/ledger'
import { dotDate } from '../lib/format'
import { formatWon } from '../lib/pricing'
import { UI } from '../messages'
import { useLedger } from '../stores/ledger'
import { useSession } from '../stores/session'

const ledger = useLedger()
const session = useSession()
const route = useRoute()

const vendorId = computed(() => String(route.params.id ?? ''))
const vendor = computed(() => ledger.detail?.vendor ?? null)
const form = ref<InstanceType<typeof VendorForm> | null>(null)
const saved = ref('')
const voidProblem = ref('')

// 사용자·업체·거래처가 바뀌면 다시 읽는다. 다른 화면으로 가는 중(id 없음)에는 읽지 않는다.
watch(
  () => `${session.user?.id ?? ''}|${session.membership?.tenantId ?? ''}|${route.name === 'vendor' ? vendorId.value : ''}`,
  () => {
    saved.value = ''
    voidProblem.value = ''
    if (route.name === 'vendor' && session.user !== null && session.membership !== null) void ledger.loadDetail(vendorId.value)
  },
  { immediate: true },
)

const closed = (e: LedgerEntry) => ledger.detail?.closedMonths.includes(e.date.slice(0, 7)) === true
const words = (e: LedgerEntry) => [e.date, UI.ledger.entryKinds[e.kind], formatWon(e.amount)] as const

async function voidEntry(entry: LedgerEntry): Promise<void> {
  if (!(await ask(UI.ledger.confirmVoid(...words(entry))))) return
  saved.value = ''
  voidProblem.value = ''
  if (await ledger.voidEntry(vendorId.value, entry.id)) saved.value = UI.ledger.voidedDone
  else voidProblem.value = ledger.error
}
</script>

<template>
  <main class="quote-page">
    <RouterLink
      class="back"
      :to="{ name: 'vendors' }"
    >
      <span aria-hidden="true">←</span>{{ UI.ledger.heading }}
    </RouterLink>
    <div class="head">
      <h1 tabindex="-1">
        {{ vendor?.name ?? UI.ledger.book }}
      </h1>
      <template v-if="vendor">
        <span class="kind">{{ UI.ledger.vendorKinds[vendor.kind] }} {{ vendor.active ? '' : UI.ledger.inactive }}</span>
        <button
          type="button"
          class="secondary"
          @click="saved = ''; form?.open()"
        >
          {{ UI.ledger.editVendor }}
        </button>
      </template>
    </div>

    <div
      v-if="ledger.loadError"
      class="alert-box"
    >
      <p
        role="alert"
        class="alert"
      >
        {{ UI.ledger.detailFailed }} {{ ledger.loadError }}
      </p>
      <button
        type="button"
        class="secondary"
        @click="ledger.loadDetail(vendorId)"
      >
        {{ UI.ledger.retry }}
      </button>
    </div>
    <p
      role="status"
      class="field-hint"
    >
      {{ saved }}
    </p>

    <template v-if="ledger.detail && vendor">
      <dl
        v-if="VENDOR_INFO.some((k) => vendor?.[k])"
        class="info"
      >
        <template
          v-for="k in VENDOR_INFO"
          :key="k"
        >
          <template v-if="vendor[k]">
            <dt>{{ UI.ledger.info[k] }}</dt>
            <dd>{{ vendor[k] }}</dd>
          </template>
        </template>
      </dl>
      <p
        v-if="vendor.memo"
        class="memo"
      >
        {{ vendor.memo }}
      </p>
      <section
        class="totals"
        :aria-label="UI.ledger.balance"
      >
        <span>{{ balanceText('payable', vendor.payable) }}</span>
        <span>{{ balanceText('receivable', vendor.receivable) }}</span>
      </section>

      <EntryForm
        v-if="vendor.active"
        :key="vendor.id"
        :vendor-id="vendor.id"
        :today="ledger.detail.today"
      />
      <p
        v-else
        class="notice"
      >
        {{ UI.ledger.inactiveNotice }}
      </p>

      <section
        class="book"
        aria-labelledby="book-title"
      >
        <h2 id="book-title">
          {{ UI.ledger.book }}
        </h2>
        <p
          role="alert"
          class="alert"
        >
          {{ voidProblem }}
        </p>
        <p
          v-if="ledger.detail.entries.length === 0"
          class="field-hint"
        >
          {{ UI.ledger.noEntries }}
        </p>
        <ul v-else>
          <li
            v-for="e in ledger.detail.entries"
            :key="e.id"
            :class="{ voided: e.voidedAt !== null }"
          >
            <div class="entry">
              <span class="line">
                <span>{{ dotDate(e.date) }}</span>
                <span>{{ UI.ledger.entryKinds[e.kind] }}</span>
                <strong>{{ formatWon(e.amount) }}원</strong>
                <span v-if="e.voidedAt !== null">{{ UI.ledger.voided }}</span>
              </span>
              <span class="sub">{{ [e.memo, e.createdByName].filter(Boolean).join(' · ') }}</span>
            </div>
            <span
              v-if="e.voidedAt === null && closed(e)"
              class="sub"
            >
              {{ UI.ledger.closedMonth }}
            </span>
            <button
              v-else-if="e.voidedAt === null"
              type="button"
              class="secondary"
              :aria-label="UI.ledger.voidLabel(...words(e))"
              :disabled="ledger.saving"
              @click="voidEntry(e)"
            >
              {{ UI.ledger.void }}
            </button>
          </li>
        </ul>
      </section>
    </template>
    <p
      v-else-if="ledger.loading"
      class="field-hint"
    >
      {{ UI.ledger.loading }}
    </p>

    <VendorForm
      ref="form"
      :vendor="vendor"
      @saved="saved = UI.ledger.saved"
    />
  </main>
</template>

<style scoped>
h1 {
  margin: 0;
  font-size: 27px;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

h2 {
  margin: 0 0 8px;
  font-size: 18px;
}

.back {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 44px;
  color: var(--ink);
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.head h1 {
  min-width: 0;
}

.head button {
  width: auto;
  min-width: 72px;
  margin: 0 0 0 auto;
}

.kind {
  color: var(--mut);
}

.alert-box {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  margin-top: 16px;
}

.alert-box button {
  width: auto;
}

.info {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 4px 12px;
  overflow-wrap: anywhere;
}

.info dt {
  color: var(--mut);
}

.info dd {
  margin: 0;
}

.memo {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  color: var(--mut);
}

.totals {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 24px;
  margin: 16px 0 24px;
  font-size: 18px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.book {
  margin-top: 32px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}

ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

li {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
}

li button {
  flex: none;
  width: auto;
  min-width: 64px;
  margin-top: 0;
}

.entry {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.line {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 8px;
  font-variant-numeric: tabular-nums;
}

.sub {
  color: var(--mut);
  font-size: 14px;
  overflow-wrap: anywhere;
}

.voided {
  color: var(--mut);
}

.voided strong {
  text-decoration: line-through;
}
</style>
