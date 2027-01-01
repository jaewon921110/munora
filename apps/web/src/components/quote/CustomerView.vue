<script setup lang="ts">
import type { PriceList, QuoteInput } from '@munora/pricing'
import { computed } from 'vue'
import type { QuoteView } from '../../lib/quote'
import { UI } from '../../messages'

// 고객 보기: 고객에게 보이는 문별 안내와 계약 합계. 원가·마진·경고·문제 문장은 만들지 않는다(입력 모양에서 금액만 가져온다).
const props = defineProps<{
  doc: PriceList
  input: QuoteInput
  view: QuoteView
}>()

const fmt = (n: number) => `${n.toLocaleString('ko-KR')}${UI.pricing.unitWon}`
const total = computed(() => props.view.total)
const areaFee = computed(() => total.value?.extras.find((e) => e.kind === 'area')?.amount ?? null)
const customLines = computed(() => (total.value?.extras ?? []).filter((e) => e.kind === 'custom'))

function productName(productId: string): string {
  return props.doc.products.find((p) => p.id === productId)?.name ?? UI.quote.noProduct
}
function optionNames(door: QuoteInput['doors'][number]): string {
  const ids = Object.values(door.options).flat()
  const counted = new Set(props.doc.groups.filter((g) => g.unit === 'per_count').map((g) => g.id))
  const names = props.doc.options
    .filter((o) => ids.includes(o.id))
    .map((o) => (counted.has(o.groupId) ? `${o.name} ×${door.counts?.[o.id] ?? 1}` : o.name))
  return names.length === 0 ? UI.quote.customer.optionsNone : names.join(', ')
}
</script>

<template>
  <section
    class="customer"
    aria-labelledby="customer-title"
  >
    <h2 id="customer-title">
      {{ UI.quote.customer.title }}
    </h2>
    <ol class="doors">
      <li
        v-for="(door, i) in input.doors"
        :key="i"
        class="door"
      >
        <h3>{{ UI.quote.headTitle(i + 1, door.label) }}</h3>
        <p class="product">
          {{ productName(door.productId) }}
        </p>
        <p class="option">
          {{ optionNames(door) }}
        </p>
        <p class="size">
          {{ UI.quote.sizeText(String(door.context.widthMm), String(door.context.heightMm)) }} {{ UI.quote.unitMm }}
        </p>
        <p class="amount">
          <span>{{ UI.quote.customer.amount }}</span>
          <span>{{ view.doors[i]?.result ? fmt(view.doors[i].result!.net) : UI.quote.noPrice }}</span>
        </p>
      </li>
    </ol>

    <dl
      v-if="total !== null"
      class="money"
    >
      <template v-if="areaFee !== null">
        <dt>{{ UI.quote.total.areaFee }}</dt>
        <dd>{{ fmt(areaFee) }}</dd>
      </template>
      <template
        v-for="(line, k) in customLines"
        :key="k"
      >
        <dt>{{ line.name }}</dt>
        <dd>{{ fmt(line.amount) }}</dd>
      </template>
      <template v-if="total.discount > 0">
        <dt>{{ UI.quote.total.discount(total.discountRate) }}</dt>
        <dd>-{{ fmt(total.discount) }}</dd>
      </template>
      <template v-if="total.vat > 0">
        <dt>{{ UI.quote.total.supply }}</dt>
        <dd>{{ fmt(total.supply) }}</dd>
        <dt>{{ UI.quote.total.vat }}</dt>
        <dd>{{ fmt(total.vat) }}</dd>
      </template>
      <dt class="grand">
        {{ total.vat > 0 ? UI.quote.total.totalWithVat : UI.quote.total.totalNoVat }}
      </dt>
      <dd class="grand">
        {{ fmt(total.total) }}
      </dd>
    </dl>
  </section>
</template>

<style scoped>
h2 {
  margin: 0 0 12px;
  font-size: 22px;
  line-height: 1.3;
}

h3 {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  line-height: 1.3;
}

/* 휴대폰: 아래 고정 합계 띠가 서명 이유 문장까지 덮으므로 여백을 더 둔다 */
.customer {
  padding-bottom: 48px;
}

@media (min-width: 768px) {
  .customer {
    padding-bottom: 0;
  }
}

.doors {
  list-style: none;
  margin: 0 0 24px;
  padding: 0;
  display: grid;
  gap: 12px;
}

.door {
  padding: 16px;
  border: 1px solid var(--edge);
  border-radius: 20px;
  background: var(--card);
}

.door p {
  margin: 4px 0 0;
  color: var(--mut);
  font-size: 14px;
  overflow-wrap: anywhere;
}

.door .product {
  color: var(--ink);
  font-size: 16px;
}

.door .amount {
  display: flex;
  justify-content: space-between;
  color: var(--ink);
  font-size: 16px;
  font-weight: 600;
}

.door .amount span:last-child {
  font-variant-numeric: tabular-nums;
}

.money {
  display: grid;
  grid-template-columns: 1fr auto;
  gap: 6px 12px;
  margin: 0;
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
</style>
