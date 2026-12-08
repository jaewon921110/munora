<script setup lang="ts">
import { computed, ref } from 'vue'
import { changedSettings, DEFAULT_SETTINGS, type SettingsRow } from '../../lib/pricing'
import { UI } from '../../messages'
import { usePricing } from '../../stores/pricing'
import MoneyInput from './MoneyInput.vue'

// 설정 탭: 업체 설정 다섯 칸을 라벨 있는 입력으로 둔다. 칸마다 바로 저장하고, 실패하면 저장된 값으로 되돌린다.
// 행이 없으면 기본값을 보인다. 할인 경고 기준과 상한은 서로 독립이다. 경고는 프로모션과 상담자 할인을 합한 총 할인으로 판단하고,
// 상한은 상담자 할인만 제한한다. 값의 범위 CHECK는 서버가 최종 판단하며, 거절은 스토어가 알린다.
const store = usePricing()

type PctField = 'vat_rate_pct' | 'max_discount_pct' | 'discount_warn_pct' | 'cost_estimate_pct'
const PCT_FIELDS: { key: PctField; label: string }[] = [
  { key: 'vat_rate_pct', label: UI.pricing.settingsVatRate },
  { key: 'max_discount_pct', label: UI.pricing.settingsMaxDiscount },
  { key: 'discount_warn_pct', label: UI.pricing.settingsDiscountWarn },
  { key: 'cost_estimate_pct', label: UI.pricing.settingsCostEstimate },
]

const current = computed<SettingsRow>(() => store.settings ?? DEFAULT_SETTINGS)
const changed = computed(() => changedSettings(store.settings, store.published))
// 설정 행을 못 읽었으면 기본값을 저장된 값처럼 보이지 않도록 모든 칸을 잠근다. 이유는 PricingPage의 읽기 실패 안내에 있다.
const unknown = computed(() => store.settings === null && store.loadError !== '')
const locked = computed(() => store.readonly || unknown.value)

// 저장이 실패하면 칸을 다시 그려 저장된 값으로 되돌린다(MoneyInput은 안의 글자를 스스로 되돌리지 않는다)
const rev = ref<Record<string, number>>({})
function keyOf(k: string): string {
  return `${k}-${rev.value[k] ?? 0}`
}
function revert(k: string): void {
  rev.value = { ...rev.value, [k]: (rev.value[k] ?? 0) + 1 }
}

// 저장 성공은 화면 전체 상태 줄에 알린다. 실패는 스토어가 알린다.
function save(patch: Partial<SettingsRow>): Promise<boolean> {
  return store.saveSettings(patch).then((ok) => {
    if (ok) store.say(UI.pricing.saveDone)
    return ok
  })
}

async function onPct(k: PctField, v: number | null): Promise<void> {
  if (v === null) return
  const ok = await save({ [k]: v } as Partial<SettingsRow>)
  if (!ok) revert(k)
}

async function onVat(event: Event): Promise<void> {
  const sel = event.target as HTMLSelectElement
  const ok = await save({ vat_display: sel.value as SettingsRow['vat_display'] })
  if (!ok) sel.value = current.value.vat_display
}
</script>

<template>
  <form
    class="settings-form"
    @submit.prevent
  >
    <div
      v-for="f in PCT_FIELDS"
      :key="f.key"
      class="settings-field"
    >
      <label
        class="field-name"
        :for="`set-${f.key}`"
      >{{ f.label }}</label>
      <MoneyInput
        :id="`set-${f.key}`"
        :key="keyOf(f.key)"
        :model-value="current[f.key]"
        :label="f.label"
        unit="pct"
        :changed="changed.has(f.key)"
        :disabled="locked"
        @commit="(v) => onPct(f.key, v)"
      />
    </div>

    <div class="settings-field">
      <label
        class="field-name"
        for="set-vat_display"
      >{{ UI.pricing.settingsVatDisplay }}</label>
      <span class="settings-control">
        <select
          id="set-vat_display"
          class="settings-select"
          :class="{ changed: changed.has('vat_display') }"
          :value="current.vat_display"
          :disabled="locked"
          @change="onVat"
        >
          <option value="exclusive">
            {{ UI.pricing.vatExclusive }}
          </option>
          <option value="inclusive">
            {{ UI.pricing.vatInclusive }}
          </option>
        </select>
        <span
          v-if="changed.has('vat_display')"
          class="sr-only"
        >{{ UI.pricing.changedSr }}</span>
      </span>
    </div>
  </form>
</template>
