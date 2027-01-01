<script setup lang="ts">
import { ref, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import HomeLink from '../components/HomeLink.vue'
import { ask } from '../lib/ask'
import { formatBizNo, formatPhone, skipDash, typed } from '../lib/format'
import { UI } from '../messages'
import { useCompany, type CompanyForm } from '../stores/company'
import { useSession } from '../stores/session'

const company = useCompany()
const session = useSession()
const saved = ref(false)
// 입력 순서대로 칸을 그린다(UI.company.fields 순서).
const FIELDS = Object.keys(UI.company.maxLength) as Exclude<keyof CompanyForm, 'approval_valid_days'>[]

// "-"를 넣는 칸
const FORMATS: Partial<Record<(typeof FIELDS)[number], (raw: string) => string>> = { biz_no: formatBizNo, phone: formatPhone }
function reformat(key: (typeof FIELDS)[number], event: Event): void {
  const format = FORMATS[key]
  if (format) company.form[key] = typed(event, format)
}

// 사용자나 업체가 바뀌면 스토어가 상태를 비우므로 다시 불러온다. 업체가 없으면(멤버십 없음) 부르지 않는다.
watch(
  () => `${session.user?.id ?? ''}|${session.membership?.tenantId ?? ''}`,
  (key) => {
    if (!key.endsWith('|')) void company.load()
  },
  { immediate: true },
)

// 저장하지 않은 변경이 있으면 나가기 전에 묻는다. 로그아웃 이동은 묻지 않는다.
onBeforeRouteLeave(() => !company.dirty || session.user === null || ask(UI.company.confirmLeave))

async function save() {
  saved.value = false
  if (await company.save()) saved.value = true
}
</script>

<template>
  <main class="quote-page">
    <HomeLink />
    <h1 tabindex="-1">
      {{ UI.company.heading }}
    </h1>
    <p
      v-if="session.membership?.suspended"
      class="alert"
    >
      {{ UI.company.suspended }}
    </p>
    <p
      v-if="!company.loaded && company.busy"
      class="field-hint"
    >
      {{ UI.company.loading }}
    </p>
    <template v-if="!company.loaded && !company.busy">
      <p class="alert">
        {{ UI.company.loadFailed }}
      </p>
      <button
        type="button"
        class="secondary"
        @click="company.load()"
      >
        {{ UI.company.reload }}
      </button>
    </template>
    <form @submit.prevent="save">
      <div
        v-for="key in FIELDS"
        :key="key"
        class="field"
      >
        <label :for="`company-${key}`">{{ UI.company.fields[key] }}</label>
        <input
          :id="`company-${key}`"
          v-model="company.form[key]"
          :type="key === 'phone' ? 'tel' : 'text'"
          :inputmode="key === 'biz_no' ? 'numeric' : undefined"
          :maxlength="UI.company.maxLength[key]"
          :disabled="!company.loaded || company.readonly"
          @input="reformat(key, $event)"
          @keydown="FORMATS[key] && skipDash($event, FORMATS[key])"
        >
      </div>
      <p class="field-hint">
        {{ UI.company.hint }}
      </p>
      <p
        role="alert"
        class="alert"
      >
        {{ company.error }}
      </p>
      <p
        v-if="saved && !company.dirty"
        role="status"
        class="field-hint"
      >
        {{ UI.company.saved }}
      </p>
      <button
        type="submit"
        class="primary"
        :disabled="!company.loaded || !company.dirty || company.busy || company.readonly"
        :aria-busy="company.busy"
      >
        {{ company.busy ? UI.company.saving : UI.company.save }}
      </button>
    </form>
  </main>
</template>

<style scoped>
.quote-page {
  max-width: 560px;
  margin: 0 auto;
  padding: 0 16px 48px;
}

.primary {
  min-height: 48px;
  margin-top: 8px;
}
</style>
