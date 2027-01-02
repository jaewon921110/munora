<script setup lang="ts">
import HomeLink from '../components/HomeLink.vue'
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { ask, tell } from '../lib/ask'
import { saveTextFile } from '../lib/platform'
import { dotDate } from '../lib/format'
import { formatWon } from '../lib/pricing'
import { banner, monthName, monthOptions, monthTitle, personName, teamName, teams, profit, toCsv } from '../lib/settlement'
import { DEFAULT_ERROR, UI } from '../messages'
import { useSession } from '../stores/session'
import { useSettlement } from '../stores/settlement'

const store = useSettlement()
const session = useSession()
const route = useRoute()
const router = useRouter()
const t = UI.settlement

// 'YYYY-MM'이 아니면 지난달(null)
const wanted = computed(() => {
  const m = route.query.month
  return typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : null
})
const settlement = computed(() => store.data)
const data = computed(() => store.data?.data ?? null)
const selected = computed(() => store.data?.month ?? wanted.value ?? '')
const options = computed(() =>
  monthOptions(store.today, selected.value === '' ? store.closedMonths : [...store.closedMonths, selected.value]),
)
const ended = computed(() => store.data !== null && store.data.month < store.data.today.slice(0, 7))
const isOwner = computed(() => session.membership?.role === 'owner')
// 팀별·개인별 실적 두 표(시공 완료 기준)
const performance = computed(() => {
  const people = data.value?.people
  if (!people) return []
  return [
    { title: t.byTeam, first: t.team, rows: teams(people).map((x) => ({ ...x, label: teamName(x.role), team: '' })) },
    { title: t.byPerson, first: t.name, rows: people.map((x) => ({ ...x, label: personName(x.name), team: x.name ? teamName(x.role) : '' })) },
  ]
})
const note = ref('')
const done = ref('')

// 사용자·업체·달이 바뀌면 다시 읽는다. 다른 화면으로 가는 중에는 읽지 않는다.
watch(
  () =>
    route.name === 'settlement'
      ? `${session.user?.id ?? ''}|${session.membership?.tenantId ?? ''}|${wanted.value ?? ''}`
      : '',
  (key) => {
    note.value = ''
    done.value = ''
    if (key !== '' && session.user !== null && session.membership !== null) void store.load(wanted.value)
  },
  { immediate: true },
)

const won = (n: number) => `${formatWon(n)}원`
const optionLabel = (m: string) => {
  const mark = store.closedMonths.includes(m) ? t.closedMark : m === store.today.slice(0, 7) ? t.ongoingMark : ''
  return mark === '' ? monthTitle(m) : `${monthTitle(m)} · ${mark}`
}

function choose(event: Event): void {
  void router.replace({ query: { month: (event.target as HTMLSelectElement).value } })
}

async function close(): Promise<void> {
  const d = data.value
  if (d === null) return
  const asked = t.confirmClose(monthName(d.month), d.sales.count, formatWon(d.sales.total), formatWon(d.ledger.purchase))
  if (!(await ask(asked))) return
  done.value = ''
  if (await store.close(note.value)) note.value = ''
}

async function reopen(): Promise<void> {
  const d = data.value
  if (d === null || !(await ask(t.confirmReopen(monthName(d.month))))) return
  done.value = ''
  if (await store.reopen()) done.value = t.reopened
}

async function download(): Promise<void> {
  const d = data.value
  if (d === null) return
  try {
    await saveTextFile(t.fileName(d.month), toCsv(d), 'text/csv;charset=utf-8')
  } catch {
    void tell(DEFAULT_ERROR)
  }
}
</script>

<template>
  <main class="quote-page settlement">
    <HomeLink />
    <div class="head">
      <h1 tabindex="-1">
        {{ t.heading }}
      </h1>
      <select
        v-if="options.length > 0"
        :aria-label="t.month"
        :value="selected"
        @change="choose"
      >
        <option
          v-for="m in options"
          :key="m"
          :value="m"
        >
          {{ optionLabel(m) }}
        </option>
      </select>
    </div>

    <div
      v-if="store.loadError"
      class="alert-box"
    >
      <p
        role="alert"
        class="alert"
      >
        {{ t.loadFailed }} {{ store.loadError }}
      </p>
      <button
        type="button"
        class="secondary"
        @click="store.load(wanted)"
      >
        {{ t.retry }}
      </button>
    </div>
    <p
      role="status"
      class="banner"
    >
      {{ settlement ? banner(settlement) : '' }}
    </p>
    <p
      role="status"
      class="field-hint"
    >
      {{ done }}
    </p>

    <template v-if="settlement && data">
      <section :aria-label="t.totals">
        <dl class="totals">
          <div>
            <dt>{{ t.jobCount }}</dt>
            <dd>{{ t.jobCountValue(data.sales.count) }}</dd>
          </div>
          <div>
            <dt>{{ t.salesTotal }}</dt>
            <dd>
              {{ won(data.sales.total) }}
              <span class="sub">({{ t.supply }} {{ won(data.sales.supply) }})</span>
            </dd>
          </div>
          <div>
            <dt>{{ t.sale }}</dt>
            <dd>{{ won(data.ledger.sale) }}</dd>
          </div>
          <div>
            <dt>{{ t.purchase }}</dt>
            <dd>{{ won(data.ledger.purchase) }}</dd>
          </div>
          <div>
            <dt>{{ t.payment }}</dt>
            <dd>{{ won(data.ledger.payment) }}</dd>
          </div>
          <div>
            <dt>{{ t.receipt }}</dt>
            <dd>{{ won(data.ledger.receipt) }}</dd>
          </div>
          <div class="profit">
            <dt>{{ t.profit }}</dt>
            <dd>{{ won(profit(data)) }}</dd>
          </div>
        </dl>
        <p class="field-hint">
          {{ t.doubleCount }}
        </p>
      </section>

      <section
        v-for="table in performance"
        :key="table.title"
      >
        <h2>{{ table.title }}</h2>
        <p
          v-if="table.rows.length === 0"
          class="field-hint"
        >
          {{ t.empty }}
        </p>
        <div
          v-else
          class="scroll"
          role="region"
          tabindex="0"
          :aria-label="table.title"
        >
          <table>
            <thead>
              <tr>
                <th scope="col">
                  {{ table.first }}
                </th>
                <th
                  v-for="head in [t.consultCount, t.revenue, t.installCount, t.fee]"
                  :key="head"
                  scope="col"
                  class="num"
                >
                  {{ head }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(row, i) in table.rows"
                :key="i"
              >
                <th scope="row">
                  {{ row.label }}
                  <span
                    v-if="row.team"
                    class="sub team"
                  >{{ row.team }}</span>
                </th>
                <td class="num">
                  {{ row.count }}
                </td>
                <td class="num">
                  {{ won(row.total) }}
                </td>
                <td class="num">
                  {{ row.jobs }}
                </td>
                <td class="num">
                  {{ won(row.fee) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <!-- 0050 전에 마감한 달은 개인별 실적이 없어 예전 표를 보인다 -->
      <section v-if="!data.people">
        <h2>{{ t.byAssignee }}</h2>
        <p
          v-if="data.byAssignee.length === 0"
          class="field-hint"
        >
          {{ t.empty }}
        </p>
        <div
          v-else
          class="scroll"
          role="region"
          tabindex="0"
          :aria-label="t.byAssignee"
        >
          <table>
            <thead>
              <tr>
                <th scope="col">
                  {{ t.name }}
                </th>
                <th
                  scope="col"
                  class="num"
                >
                  {{ t.count }}
                </th>
                <th
                  scope="col"
                  class="num"
                >
                  {{ t.revenue }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(a, i) in data.byAssignee"
                :key="i"
              >
                <th scope="row">
                  {{ personName(a.name) }}
                </th>
                <td class="num">
                  {{ a.count }}
                </td>
                <td class="num">
                  {{ won(a.total) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section v-if="!data.people">
        <h2>{{ t.byCrew }}</h2>
        <p
          v-if="data.byCrew.length === 0"
          class="field-hint"
        >
          {{ t.empty }}
        </p>
        <div
          v-else
          class="scroll"
          role="region"
          tabindex="0"
          :aria-label="t.byCrew"
        >
          <table>
            <thead>
              <tr>
                <th scope="col">
                  {{ t.name }}
                </th>
                <th
                  scope="col"
                  class="num"
                >
                  {{ t.count }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(c, i) in data.byCrew"
                :key="i"
              >
                <th scope="row">
                  {{ personName(c.name) }}
                </th>
                <td class="num">
                  {{ c.count }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section>
        <h2>{{ t.jobs }}</h2>
        <p
          v-if="data.jobs.length === 0"
          class="field-hint"
        >
          {{ t.empty }}
        </p>
        <div
          v-else
          class="scroll"
          role="region"
          tabindex="0"
          :aria-label="t.jobs"
        >
          <table>
            <thead>
              <tr>
                <th scope="col">
                  {{ dotDate(t.doneOn) }}
                </th>
                <th scope="col">
                  {{ t.customer }}
                </th>
                <th scope="col">
                  {{ t.assignee }}
                </th>
                <th scope="col">
                  {{ t.crew }}
                </th>
                <th
                  scope="col"
                  class="num"
                >
                  {{ t.amount }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(j, i) in data.jobs"
                :key="i"
              >
                <td>{{ dotDate(j.date) }}</td>
                <th scope="row">
                  {{ j.customerName }}
                </th>
                <td>{{ personName(j.assigneeName) }}</td>
                <td>{{ j.crewNames.length > 0 ? j.crewNames.join('·') : t.noOne }}</td>
                <td class="num">
                  {{ won(j.total) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <p
        role="alert"
        class="alert"
      >
        {{ store.error }}
      </p>
      <div class="actions">
        <form
          v-if="ended && !settlement.closed"
          class="close-form"
          @submit.prevent="close"
        >
          <div class="field">
            <label for="close-note">{{ t.note }}</label>
            <input
              id="close-note"
              v-model="note"
              name="note"
              maxlength="200"
              autocomplete="off"
            >
          </div>
          <button
            type="submit"
            class="primary"
            :disabled="store.saving || store.loading"
          >
            {{ t.close(monthName(settlement.month)) }}
          </button>
        </form>
        <button
          v-if="settlement.closed && isOwner"
          type="button"
          class="secondary"
          :disabled="store.saving || store.loading"
          @click="reopen"
        >
          {{ t.reopen }}
        </button>
        <button
          type="button"
          class="secondary"
          @click="download"
        >
          {{ t.csv }}
        </button>
      </div>
    </template>
    <p
      v-else-if="store.loading"
      class="field-hint"
    >
      {{ t.loading }}
    </p>
  </main>
</template>

<style scoped>
/* 태블릿 가로에서 항목 이름과 금액이 화면 양 끝으로 벌어지지 않게 한다. 표는 전체 폭을 쓴다 */
.head,
.totals {
  max-width: 720px;
}

.team {
  display: block;
}

h1 {
  margin: 0;
  font-size: 27px;
  line-height: 1.3;
}

h2 {
  margin: 24px 0 8px;
  font-size: 18px;
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

select {
  box-sizing: border-box;
  min-height: 44px;
  padding: 0 8px;
  font: inherit;
  font-size: 16px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
  color: var(--ink);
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

.banner {
  font-weight: 600;
  overflow-wrap: anywhere;
}

.banner:empty {
  display: none;
}

.totals {
  margin: 0;
  font-variant-numeric: tabular-nums;
}

.totals div {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 2px 12px;
  padding: 8px 0;
  border-bottom: 1px solid var(--line);
}

dt {
  color: var(--mut);
}

dd {
  margin: 0;
  text-align: right;
  font-weight: 600;
}

.sub {
  color: var(--mut);
  font-size: 14px;
  font-weight: 400;
}

.totals .profit {
  font-size: 18px;
  border-bottom: 2px solid var(--main);
}

/* 좁은 화면에서는 표만 가로로 밀린다 */
.scroll {
  overflow-x: auto;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-variant-numeric: tabular-nums;
}

th,
td {
  padding: 10px 8px;
  text-align: left;
  white-space: nowrap;
  border-bottom: 1px solid var(--line);
}

thead th {
  color: var(--mut);
  font-size: 14px;
}

tbody th {
  font-weight: 600;
}

.num {
  text-align: right;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 12px;
  margin-top: 24px;
}

.close-form {
  display: flex;
  flex: 1 1 100%;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 12px;
}

.close-form .field {
  flex: 1 1 240px;
  margin-bottom: 0;
}

.actions button {
  width: auto;
  min-width: 120px;
  margin-top: 0;
}
</style>
