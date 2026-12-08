<script setup lang="ts">
import { computed, ref } from 'vue'
import { changedSettings, DEFAULT_SETTINGS, settingsError, type SettingsRow } from '../../lib/pricing'
import { UI } from '../../messages'
import { usePricing } from '../../stores/pricing'
import MoneyInput from './MoneyInput.vue'

// 설정 탭: 업체 설정 다섯 칸을 라벨 있는 입력으로 둔다. 칸마다 바로 저장하고, 실패하면 저장된 값으로 되돌린다.
// 행이 없으면 기본값을 보인다. 교차 규칙(경고 기준은 상한을 넘을 수 없음)은 화면이 먼저 막고 서버 제약(0013)이 최종 판단한다. 거절은 스토어가 알린다.
const store = usePricing()

type PctField = 'vat_rate_pct' | 'max_discount_pct' | 'discount_warn_pct' | 'cost_estimate_pct'
const RULE_FIELDS: PctField[] = ['max_discount_pct', 'discount_warn_pct']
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

// 칸 오류 문구(키: 칸 이름). 교차 규칙을 어긴 값은 저장하지 않고 그 칸에 보인다.
const errors = ref<Record<string, string>>({})

async function onPct(k: PctField, v: number | null): Promise<void> {
  if (v === null) return
  const msg = settingsError({ ...current.value, [k]: v } as SettingsRow)
  if (msg !== null) {
    errors.value = { ...errors.value, [k]: msg }
    revert(k)
    return
  }
  // 규칙을 만족하는 값이면 두 규칙 칸의 오류를 지운다(저장이 서버에서 실패해도 규칙은 그대로 만족한다)
  if (RULE_FIELDS.includes(k)) errors.value = {}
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
        :aria-invalid="errors[f.key] ? 'true' : undefined"
        :aria-describedby="errors[f.key] ? `err-${f.key}` : undefined"
        @commit="(v) => onPct(f.key, v)"
      />
      <span
        v-if="errors[f.key]"
        :id="`err-${f.key}`"
        class="field-error"
      >{{ errors[f.key] }}</span>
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
