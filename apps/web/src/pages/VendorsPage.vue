<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import VendorForm from '../components/ledger/VendorForm.vue'
import { balanceText, filterVendors, summaryTexts, totals } from '../lib/ledger'
import { UI } from '../messages'
import { useLedger } from '../stores/ledger'
import { useSession } from '../stores/session'

const ledger = useLedger()
const session = useSession()
const router = useRouter()

const query = ref('')
const form = ref<InstanceType<typeof VendorForm> | null>(null)
const visible = computed(() => filterVendors(ledger.vendors ?? [], query.value))
const sum = computed(() => totals(ledger.vendors ?? []))

// 사용자나 업체가 바뀌면 스토어가 비우므로 다시 읽는다. 로그인·업체가 없으면 읽지 않는다.
watch(
  () => `${session.user?.id ?? ''}|${session.membership?.tenantId ?? ''}`,
  () => {
    if (session.user !== null && session.membership !== null) void ledger.loadVendors()
  },
  { immediate: true },
)

function openVendor(id: string): void {
  void router.push({ name: 'vendor', params: { id } })
}
</script>

<template>
  <main class="quote-page">
    <RouterLink
      class="back"
      to="/"
    >
      <span aria-hidden="true">←</span>{{ UI.ledger.home }}
    </RouterLink>
    <div class="list-head">
      <h1 tabindex="-1">
        {{ UI.ledger.heading }}
      </h1>
      <button
        type="button"
        class="primary"
        @click="form?.open()"
      >
        {{ UI.ledger.addVendor }}
      </button>
    </div>

    <div
      v-if="ledger.loadError"
      class="alert-box"
    >
      <p
        role="alert"
        class="alert"
      >
        {{ UI.ledger.loadFailed }} {{ ledger.loadError }}
      </p>
      <button
        type="button"
        class="secondary"
        @click="ledger.loadVendors()"
      >
        {{ UI.ledger.retry }}
      </button>
    </div>

    <p
      v-if="ledger.vendors === null"
      class="field-hint"
    >
      {{ ledger.loading ? UI.ledger.loading : '' }}
    </p>
    <p
      v-else-if="ledger.vendors.length === 0"
      class="field-hint"
    >
      {{ UI.ledger.empty }}
    </p>
    <template v-else>
      <section
        class="totals"
        :aria-label="UI.ledger.totals"
      >
        <span>{{ balanceText('payable', sum.payable) }}</span>
        <span>{{ balanceText('receivable', sum.receivable) }}</span>
      </section>

      <search class="field">
        <label for="vendor-search">{{ UI.ledger.search }}</label>
        <input
          id="vendor-search"
          v-model="query"
          type="search"
          autocomplete="off"
        >
      </search>

      <p
        v-if="visible.length === 0"
        role="status"
        class="field-hint"
      >
        {{ UI.ledger.noMatch }}
      </p>
      <ul class="vendors">
        <li
          v-for="v in visible"
          :key="v.id"
        >
          <RouterLink
            class="vendor"
            :to="{ name: 'vendor', params: { id: v.id } }"
          >
            <span class="name">{{ v.name }} · {{ UI.ledger.vendorKinds[v.kind] }} {{ v.active ? '' : UI.ledger.inactive }}</span>
            <span class="sums">
              <span
                v-for="t in summaryTexts(v)"
                :key="t"
              >{{ t }}</span>
            </span>
          </RouterLink>
        </li>
      </ul>
    </template>

    <VendorForm
      ref="form"
      :vendor="null"
      @saved="openVendor"
    />
  </main>
</template>

<style scoped>
h1 {
  margin: 0;
  font-size: 27px;
  line-height: 1.3;
}

.back {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-height: 44px;
  color: var(--ink);
}

.list-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 16px;
}

.list-head button,
.alert-box button {
  width: auto;
  min-width: 96px;
  margin-top: 0;
}

.alert-box {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 16px;
}

.totals {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 24px;
  margin-bottom: 16px;
  font-size: 18px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.vendors {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.vendor {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 16px;
  min-height: 56px;
  box-sizing: border-box;
  padding: 12px 16px;
  border: 1px solid var(--edge);
  border-radius: 20px;
  background: var(--card);
  color: var(--ink);
  text-decoration: none;
}

.name {
  min-width: 0;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.sums {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  font-variant-numeric: tabular-nums;
}
</style>
