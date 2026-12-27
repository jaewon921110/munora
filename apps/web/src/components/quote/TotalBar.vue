<script setup lang="ts">
import type { PriceList } from '@munora/pricing'
import { computed, ref, useId } from 'vue'
import type { Problem, QuoteView } from '../../lib/quote'
import { useMedia } from '../../lib/useMedia'
import { UI } from '../../messages'

// 합계 띠. 휴대폰은 화면 아래 고정(접힘 56px, 탭하면 펼침), 태블릿은 오른쪽 열 하단(가로면 펼침, 세로면 접힘).
// customer면 고객에게 보이는 합계와 '서명 받기'만 보인다. 원가·마진·경고·문제 문장은 v-if로 만들지 않는다.
const props = defineProps<{
  view: QuoteView
  doc: PriceList
  canCost: boolean
  customer: boolean
  signNote: string
  problem: Problem | null
  // 승인 링크를 만드는 중이면 참. 두 번 눌러 링크가 두 개 생기지 않게 막는다.
  approving?: boolean
}>()
const emit = defineEmits<{
  problem: []
  sign: []
  approve: []
}>()

const uid = useId()
const wide = useMedia('(min-width: 768px)')
const landscape = useMedia('(orientation: landscape)')
// 사용자가 연 상태(null이면 화면 크기·방향의 기본값)
const manual = ref<boolean | null>(null)
const showBody = computed(() => props.customer || (manual.value ?? (wide.value && landscape.value)))

function toggle(): void {
  manual.value = !showBody.value
}
function close(): void {
  manual.value = false
}
// 첫 문제 버튼을 누르면 휴대폰에서는 패널을 접는다(펼친 패널이 문의 위치 칸을 가리지 않게)
function onProblem(): void {
  if (!wide.value) manual.value = false
  emit('problem')
}

const fmt = (n: number) => `${n.toLocaleString('ko-KR')}${UI.pricing.unitWon}`
const total = computed(() => props.view.total)
const totalText = computed(() => (total.value === null ? UI.quote.total.none : fmt(total.value.total)))
const vatLabel = computed(() =>
  props.doc.settings.vatDisplay === 'inclusive' ? UI.quote.total.totalInclusive : UI.quote.total.totalExclusive,
)

// 원가 추정 줄 수(원가가 보이는 자리에서만 쓴다)
const estimated = computed(() => total.value?.warnings.find((w) => w.code === 'cost_estimated')?.count ?? 0)
const margin = computed(() => (total.value === null ? 0 : total.value.supply - total.value.cost))

// 경고 문장(고객 보기에는 쓰지 않는다)
const warnings = computed(() => {
  const out: string[] = []
  for (const w of total.value?.warnings ?? []) {
    if (w.code === 'cost_estimated' && props.canCost) out.push(UI.quote.total.warnCostEstimated(w.count ?? 0))
    if (w.code === 'discount_over_threshold') out.push(UI.quote.total.warnDiscountOver)
    if (w.code === 'discount_exceeds_amount') out.push(UI.quote.total.warnDiscountExceeds(w.count ?? 0))
  }
  return out
})

// 문별 소계: 계산된 문만 보인다
const doorRows = computed(() =>
  props.view.doors.flatMap((d, i) => (d.result === null ? [] : [{ key: i, label: UI.quote.headTitle(i + 1, d.result.label), amount: d.result.subtotal }])),
)
const promoRows = computed(() =>
  props.view.doors.flatMap((d, i) => (d.result === null ? [] : d.result.promos.map((p, k) => ({ key: `${i}-${k}`, name: p.name, amount: p.amount })))),
)
const areaFee = computed(() => total.value?.extras.find((e) => e.kind === 'area')?.amount ?? 0)
const customSum = computed(() => (total.value?.extras ?? []).filter((e) => e.kind === 'custom').reduce((s, e) => s + e.amount, 0))
</script>

<template>
  <section
    class="total-bar"
    :class="{ customer }"
    :aria-labelledby="`${uid}-title`"
    @keydown.esc="showBody && !customer ? close() : undefined"
  >
    <div class="strip">
      <h2
        :id="`${uid}-title`"
        class="visually-hidden"
      >
        {{ UI.quote.total.title }}
      </h2>
      <button
        v-if="!customer"
        type="button"
        class="summary"
        :aria-expanded="showBody ? 'true' : 'false'"
        :aria-controls="`${uid}-panel`"
        @click="toggle"
      >
        <span class="label">{{ UI.quote.total.title }}</span>
        <span class="amount">{{ totalText }}</span>
      </button>
      <p
        v-else
        class="summary"
      >
        <span class="label">{{ UI.quote.total.title }}</span>
        <span class="amount">{{ totalText }}</span>
      </p>
      <button
        v-if="!customer"
        type="button"
        class="secondary approve"
        :disabled="signNote !== '' || props.approving === true"
        :aria-describedby="signNote !== '' ? `${uid}-sign` : undefined"
        @click="emit('approve')"
      >
        {{ UI.quote.approval.create }}
      </button>
      <button
        v-if="!customer || signNote === ''"
        type="button"
        class="primary sign"
        :disabled="signNote !== ''"
        :aria-describedby="signNote !== '' ? `${uid}-sign` : undefined"
        @click="emit('sign')"
      >
        {{ UI.quote.sign.button }}
      </button>
    </div>

    <div
      v-if="showBody"
      :id="`${uid}-panel`"
      class="panel"
    >
      <template v-if="!customer">
        <dl class="money">
          <template
            v-for="row in doorRows"
            :key="row.key"
          >
            <dt>{{ row.label }} ({{ UI.quote.subtotal }})</dt>
            <dd>{{ fmt(row.amount) }}</dd>
          </template>
          <template
            v-for="row in promoRows"
            :key="row.key"
          >
            <dt>{{ row.name }}</dt>
            <dd>{{ fmt(row.amount) }}</dd>
          </template>
          <template v-if="total !== null">
            <dt>{{ UI.quote.total.areaFee }}</dt>
            <dd>{{ areaFee === 0 ? UI.quote.contract.areaNone : fmt(areaFee) }}</dd>
            <dt>{{ UI.quote.total.customSum }}</dt>
            <dd>{{ fmt(customSum) }}</dd>
            <dt>{{ UI.quote.total.discount(total.discountRate) }}</dt>
            <dd>-{{ fmt(total.discount) }}</dd>
            <dt>{{ UI.quote.total.supply }}</dt>
            <dd>{{ fmt(total.supply) }}</dd>
            <dt>{{ UI.quote.total.vat }}</dt>
            <dd>{{ fmt(total.vat) }}</dd>
            <dt class="grand">
              {{ vatLabel }}
            </dt>
            <dd class="grand">
              {{ fmt(total.total) }}
            </dd>
          </template>
        </dl>

        <template v-if="canCost && total !== null">
          <p class="cost">
            {{ UI.quote.total.costMargin }}: {{ UI.quote.total.cost(fmt(total.cost)) }} · {{ UI.quote.total.margin(fmt(margin)) }}
          </p>
          <p
            v-if="estimated > 0"
            class="cost"
          >
            {{ UI.quote.total.estimated(estimated) }}
          </p>
        </template>

        <ul
          v-if="warnings.length > 0"
          class="warns"
        >
          <li
            v-for="(w, k) in warnings"
            :key="k"
          >
            {{ w }}
          </li>
        </ul>

        <button
          v-if="problem !== null"
          type="button"
          class="problem"
          @click="onProblem"
        >
          {{ problem.message }}
        </button>
        <p
          v-else-if="total === null"
          class="cost"
        >
          {{ UI.quote.emptyDoors }}
        </p>
      </template>

      <p
        v-if="signNote !== '' && !customer"
        class="sign-note"
      >
        {{ signNote }}
      </p>

      <button
        v-if="!customer"
        type="button"
        class="secondary close"
        @click="close"
      >
        {{ UI.quote.sheetClose }}
      </button>
    </div>

    <!-- 설명 대상은 패널 밖에 항상 둔다(패널이 접히면 aria-describedby가 빈 곳을 가리키지 않게) -->
    <p
      v-if="signNote !== '' && !customer"
      :id="`${uid}-sign`"
      class="visually-hidden"
    >
      {{ signNote }}
    </p>
  </section>
</template>

<style scoped>
.total-bar {
  position: fixed;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 20;
  display: flex;
  flex-direction: column-reverse;
  background: var(--card);
  border-top: 1px solid var(--edge);
  padding-bottom: env(safe-area-inset-bottom);
}

@media (min-width: 768px) {
  .total-bar {
    position: static;
    flex-direction: column;
    margin-top: 24px;
    border: 1px solid var(--edge);
    border-radius: 20px;
  }
}

.strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
  min-height: 56px;
  padding: 8px 16px;
}

.summary {
  display: flex;
  flex: 1 1 100%;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-height: 44px;
  margin: 0;
  padding: 0;
  border: 0;
  color: var(--ink);
  background: none;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

p.summary {
  cursor: default;
}

.label {
  font-size: 14px;
  color: var(--mut);
}

.amount {
  font-size: 24px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.sign {
  flex: 1;
  min-height: 48px;
  margin: 0;
  padding: 0 16px;
  font: inherit;
  font-weight: 600;
  color: #fff;
  background: var(--main);
  border: 0;
  border-radius: 16px;
}

.panel {
  box-sizing: border-box;
  max-height: 60dvh;
  overflow-y: auto;
  padding: 0 16px 16px;
}

@media (min-width: 768px) {
  .panel {
    max-height: none;
  }
}

.money {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 6px 12px;
  margin: 0 0 12px;
}

.money dt {
  color: var(--mut);
}

.money dd {
  margin: 0;
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.money .grand {
  font-size: 18px;
  font-weight: 600;
  color: var(--ink);
}

.cost,
.sign-note {
  margin: 0 0 8px;
  color: var(--mut);
  font-size: 14px;
}

.warns {
  margin: 0 0 8px;
  padding: 0;
  list-style: none;
  color: var(--bad);
  font-size: 14px;
  font-weight: 600;
}

.problem {
  display: block;
  width: 100%;
  min-height: 44px;
  margin: 0 0 8px;
  padding: 8px 12px;
  border: 1px solid var(--bad);
  border-radius: 14px;
  color: var(--bad);
  background: var(--card);
  font: inherit;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}

.approve {
  flex: 1;
  min-height: 48px;
  margin: 0;
  border: 0;
  border-radius: 16px;
  color: var(--ink);
  background: var(--soft);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.approve:disabled {
  cursor: default;
  opacity: 0.6;
}

.close {
  width: 100%;
  min-height: 44px;
  margin: 0;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
</style>
