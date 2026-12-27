<script setup lang="ts">
import { computed, ref } from 'vue'
import { buckets, periodOf, periodTitle, shiftPeriod, shortWon, total, type Bucket, type Sales, type SalesView } from '../../lib/dashboard'
import { UI } from '../../messages'

const props = defineProps<{ sales: Sales }>()

const VIEWS: SalesView[] = ['day', 'month', 'year']
const view = ref<SalesView>('month')
const period = ref(periodOf(props.sales.today))
const picked = ref('')

const list = computed(() => buckets(props.sales.days, view.value, period.value, props.sales.today))
const sum = computed(() => total(list.value))
const max = computed(() => Math.max(0, ...list.value.map((b) => b.supply)))
const chosen = computed(() => list.value.find((b) => b.key === picked.value))

const won = (n: number) => `${n.toLocaleString('ko-KR')}${UI.pricing.unitWon}`
const describe = (b: Bucket) => `${b.label} · ${won(b.supply)} · ${UI.dashboard.done(b.count)}`
const height = (b: Bucket) => (b.supply > 0 ? `${Math.max(2, (b.supply / max.value) * 100)}%` : '0')

// 눈금: 월은 1~12, 일은 1일과 5일 단위, 연은 모두
function tick(i: number, b: Bucket): string {
  if (view.value === 'year') return b.key
  const n = i + 1
  return view.value === 'month' || n === 1 || n % 5 === 0 ? String(n) : ''
}

function show(next: SalesView): void {
  view.value = next
  picked.value = ''
}

function move(by: number): void {
  period.value = shiftPeriod(period.value, view.value, by)
  picked.value = ''
}
</script>

<template>
  <section aria-labelledby="sales-title">
    <h2 id="sales-title">
      {{ UI.dashboard.sales }}
    </h2>

    <div class="segmented views">
      <button
        v-for="v in VIEWS"
        :key="v"
        type="button"
        :aria-pressed="view === v"
        @click="show(v)"
      >
        {{ UI.dashboard.views[v] }}
      </button>
    </div>

    <div class="period">
      <button
        v-if="view !== 'year'"
        type="button"
        class="secondary"
        :aria-label="UI.dashboard.prev"
        @click="move(-1)"
      >
        ‹
      </button>
      <h3 aria-live="polite">
        {{ periodTitle(view, period) }}
      </h3>
      <button
        v-if="view !== 'year'"
        type="button"
        class="secondary"
        :aria-label="UI.dashboard.next"
        @click="move(1)"
      >
        ›
      </button>
    </div>

    <p class="hero">
      <strong>{{ shortWon(sum.supply) }}</strong>
      <span>{{ UI.dashboard.done(sum.count) }}</span>
    </p>
    <p
      v-if="sum.profit !== null"
      class="sub"
    >
      {{ UI.dashboard.profit }} {{ shortWon(sum.profit) }}
    </p>
    <p
      v-if="sum.costMissing > 0"
      class="sub"
    >
      {{ UI.dashboard.costMissing(sum.costMissing) }}
    </p>

    <p class="max">
      {{ max > 0 ? shortWon(max) : '' }}
    </p>
    <div class="bars">
      <button
        v-for="b in list"
        :key="b.key"
        type="button"
        class="column"
        :aria-label="describe(b)"
        :aria-pressed="picked === b.key"
        @click="picked = b.key"
        @mouseenter="picked = b.key"
        @focus="picked = b.key"
      >
        <span
          class="bar"
          :style="{ height: height(b) }"
        />
      </button>
    </div>
    <div
      class="ticks"
      aria-hidden="true"
    >
      <span
        v-for="(b, i) in list"
        :key="b.key"
      >{{ tick(i, b) }}</span>
    </div>
    <p
      class="picked"
      aria-live="polite"
    >
      {{ chosen === undefined ? '' : describe(chosen) }}
    </p>

    <details>
      <summary>{{ UI.dashboard.table }}</summary>
      <table>
        <thead>
          <tr>
            <th scope="col">
              {{ UI.dashboard.period }}
            </th>
            <th scope="col">
              {{ UI.dashboard.sales }}
            </th>
            <th scope="col">
              {{ UI.dashboard.count }}
            </th>
            <th
              v-if="sum.profit !== null"
              scope="col"
            >
              {{ UI.dashboard.profit }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="b in list"
            :key="b.key"
          >
            <th scope="row">
              {{ b.label }}
            </th>
            <td>{{ won(b.supply) }}</td>
            <td>{{ b.count }}</td>
            <td v-if="sum.profit !== null">
              {{ won(b.profit ?? 0) }}
            </td>
          </tr>
        </tbody>
      </table>
    </details>
  </section>
</template>

<style scoped>
h2 {
  margin: 20px 0 8px;
  font-size: 18px;
}

.views {
  grid-template-columns: 1fr 1fr 1fr;
}

.views button {
  margin-top: 0;
}

.period {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 16px;
}

.period h3 {
  min-width: 140px;
  margin: 0;
  font-size: 16px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.period button {
  width: 44px;
  margin-top: 0;
  padding: 0;
}

.hero {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 12px;
  margin: 12px 0 0;
}

.hero strong {
  font-size: 28px;
  line-height: 1.2;
}

.hero span,
.sub,
.max,
.picked {
  color: var(--mut);
  font-size: 14px;
}

.sub {
  margin: 4px 0 0;
}

.max {
  min-height: 21px;
  margin: 12px 0 0;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.bars,
.ticks {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: 2px;
}

.bars {
  height: 160px;
  border-bottom: 1px solid var(--edge);
}

/* 칸 전체가 누르는 곳이다. 전역 button의 폭·여백을 덮지 않으면 31칸이 휴대폰에서 넘친다. */
.column {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  width: auto;
  min-width: 0;
  height: 100%;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}

.column:active:not(:disabled) {
  transform: none;
}

.bar {
  width: 100%;
  max-width: 24px;
  border-radius: 4px 4px 0 0;
  background: var(--main);
}

.column[aria-pressed="true"] {
  background: var(--wash);
}

.column[aria-pressed="true"] .bar {
  background: var(--main);
}

.ticks span {
  overflow: visible;
  color: var(--mut);
  font-size: 11px;
  text-align: center;
  white-space: nowrap;
}

.picked {
  min-height: 21px;
  margin: 4px 0;
  font-variant-numeric: tabular-nums;
}

summary {
  display: flex;
  align-items: center;
  min-height: 44px;
  cursor: pointer;
  font-weight: 600;
}

table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
  font-variant-numeric: tabular-nums;
}

th,
td {
  padding: 8px 4px;
  border-bottom: 1px solid var(--line);
  text-align: right;
}

th:first-child {
  text-align: left;
}
</style>
