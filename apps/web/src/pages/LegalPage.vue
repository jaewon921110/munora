<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { PRIVACY, TERMS, TERMS_VERSION, isDraft } from '../lib/legal'
import { UI } from '../messages'

const route = useRoute()
const router = useRouter()
// 새 탭이나 주소로 바로 열었으면 돌아갈 곳이 없다(고객에게 직원 로그인 화면을 보이지 않는다)
const canBack = window.history.length > 1
function back(): void {
  if (window.history.state?.back) router.back()
  else void router.push('/')
}
const doc = computed(() => (route.name === 'privacy' ? PRIVACY : TERMS))
</script>

<template>
  <main class="quote-page narrow legal">
    <button
      v-if="canBack"
      type="button"
      class="link sub-link"
      @click="back"
    >
      {{ UI.legal.back }}
    </button>
    <h1 tabindex="-1">
      {{ doc.title }}
    </h1>
    <p>
      시행일 {{ TERMS_VERSION }}<template v-if="isDraft">
        · 초안(시행 전)
      </template>
    </p>
    <section
      v-for="section in doc.sections"
      :key="section.heading"
    >
      <h2>{{ section.heading }}</h2>
      <p
        v-for="line in section.lines"
        :key="line"
      >
        {{ line }}
      </p>
    </section>
  </main>
</template>

<style scoped>
.legal {
  max-width: 640px;
  line-height: 1.7;
  word-break: keep-all;
  overflow-wrap: anywhere;
}

h2 {
  margin: 24px 0 8px;
  font-size: 1.05rem;
}
</style>
