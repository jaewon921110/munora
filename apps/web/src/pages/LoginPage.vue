<script setup lang="ts">
import { ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { takeAuthRedirectMessage } from '../lib/authRedirect'
import { UI, errorText } from '../messages'
import { useSession } from '../stores/session'
import LegalLinks from '../components/LegalLinks.vue'

const session = useSession()
const router = useRouter()

const email = ref('')
const password = ref('')
const busy = ref(false)
// 확인 메일 링크가 실패해 돌아왔으면 그 안내를 처음 한 번 보인다.
const error = ref(takeAuthRedirectMessage())

async function submit() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await session.signIn(email.value.trim(), password.value)
    await router.replace('/')
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="screen">
    <img
      class="logo"
      src="/munora-lockup.svg"
      alt="MUNORA"
      width="180"
    >
    <section class="card">
      <h1 tabindex="-1">
        {{ UI.login.heading }}
      </h1>
      <form @submit.prevent="submit">
        <div class="field">
          <label for="login-email">{{ UI.common.email }}</label>
          <input
            id="login-email"
            v-model="email"
            type="email"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            required
          >
        </div>
        <div class="field">
          <label for="login-password">{{ UI.common.password }}</label>
          <input
            id="login-password"
            v-model="password"
            type="password"
            autocomplete="current-password"
            required
          >
        </div>
        <p
          role="alert"
          class="alert"
        >
          {{ error || session.loadError || '' }}
        </p>
        <button
          type="submit"
          class="primary"
          :disabled="busy"
          :aria-busy="busy"
        >
          {{ busy ? UI.common.processing : UI.login.submit }}
        </button>
      </form>
      <RouterLink
        class="sub-link"
        to="/reset-password"
      >
        {{ UI.reset.link }}
      </RouterLink>
    </section>
    <LegalLinks />
  </main>
</template>
