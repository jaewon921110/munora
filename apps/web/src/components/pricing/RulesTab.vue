<script setup lang="ts">
import { computed } from 'vue'
import { changedFields } from '../../lib/pricing'
import { UI } from '../../messages'
import { usePricing } from '../../stores/pricing'
import RuleTable from './RuleTable.vue'

// 프로모션 탭: 할인 구역과 자동 추가 항목 구역. 두 표는 RuleTable 하나가 종류에 따라 그린다.
// 행마다 고친 칸을 최신 적용본과 비교해 한 번만 계산해 넘긴다. 'new'는 적용본에 없는 행이다.
const store = usePricing()

const promoChanges = computed(() => {
  const out = new Map<string, Set<string> | 'new'>()
  for (const p of store.promos) out.set(p.id, changedFields('promo_rules', { ...p }, store.published))
  return out
})
const autoChanges = computed(() => {
  const out = new Map<string, Set<string> | 'new'>()
  for (const a of store.autoItems) out.set(a.id, changedFields('auto_items', { ...a }, store.published))
  return out
})
</script>

<template>
  <div class="rules-tab">
    <section
      class="rules-section"
      aria-labelledby="promo-heading"
    >
      <h2
        id="promo-heading"
        class="section-title"
      >
        {{ UI.pricing.promoSection }}
      </h2>
      <RuleTable
        kind="promo_rules"
        :rows="store.promos"
        :changes="promoChanges"
      />
    </section>

    <section
      class="rules-section"
      aria-labelledby="auto-heading"
    >
      <h2
        id="auto-heading"
        class="section-title"
      >
        {{ UI.pricing.autoSection }}
      </h2>
      <p class="notice">
        {{ UI.pricing.autoHint }}
      </p>
      <RuleTable
        kind="auto_items"
        :rows="store.autoItems"
        :changes="autoChanges"
      />
    </section>
  </div>
</template>
