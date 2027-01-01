<script setup lang="ts">
import { ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { takeAuthRedirectMessage } from '../lib/authRedirect'
import { UI, errorText } from '../messages'
import { useSession } from '../stores/session'
import LegalLinks from '../components/LegalLinks.vue'

const session = useSession()
const router = useRouter()

// 아이디(이메일)만 이 기기에 남긴다. 비밀번호는 저장하지 않는다.
const SAVED_EMAIL = 'munora.loginEmail'
// 저장소를 못 쓰는 브라우저에서도 로그인은 되어야 한다.
function readSavedEmail(): string {
  try {
    return localStorage.getItem(SAVED_EMAIL) ?? ''
  } catch {
    return ''
  }
}
function writeSavedEmail(value: string) {
  try {
    if (value) localStorage.setItem(SAVED_EMAIL, value)
    else localStorage.removeItem(SAVED_EMAIL)
  } catch {
    // 아이디 저장만 건너뛴다
  }
}
const saved = readSavedEmail()
const email = ref(saved)
const saveEmail = ref(saved !== '')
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
    writeSavedEmail(saveEmail.value ? email.value.trim() : '')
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
        <label class="agree">
          <input
            v-model="saveEmail"
            type="checkbox"
          >
          <span>{{ UI.login.saveEmail }}</span>
        </label>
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
