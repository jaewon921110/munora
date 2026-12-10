<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { UI } from '../messages'
import { useCompany, type CompanyForm } from '../stores/company'
import { useSession } from '../stores/session'

const company = useCompany()
const session = useSession()
const saved = ref(false)
// 입력 순서대로 칸을 그린다(UI.company.fields 순서)
const FIELDS = Object.keys(UI.company.maxLength) as (keyof CompanyForm)[]

onMounted(() => {
  void company.load()
})

async function save() {
  saved.value = false
  if (await company.save()) saved.value = true
}
</script>

<template>
  <main class="quote-page">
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
      v-if="company.busy && !company.dirty"
      class="field-hint"
    >
      {{ UI.company.loading }}
    </p>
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
          type="text"
          :maxlength="UI.company.maxLength[key]"
          :disabled="company.readonly"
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
        v-if="saved"
        role="status"
        class="field-hint"
      >
        {{ UI.company.saved }}
      </p>
      <button
        type="submit"
        class="primary"
        :disabled="!company.dirty || company.busy || company.readonly"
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
