<script setup lang="ts">
import { ref } from 'vue'
import { RouterLink, useRouter } from 'vue-router'
import { UI, errorText } from '../messages'
import { useSession } from '../stores/session'

const session = useSession()
const router = useRouter()

// 메일의 링크 대신 인증번호를 받는다. 앱에서도 되고, 주소에 로그인 토큰이 실리지 않는다.
const step = ref<'request' | 'confirm'>('request')
const email = ref(session.user?.email ?? '')
const code = ref('')
const password = ref('')
// 인증번호는 한 번만 쓸 수 있어, 새 비밀번호가 거절되면 확인은 건너뛰고 다시 저장한다
const verified = ref(false)
const busy = ref(false)
const error = ref('')

async function run(work: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await work()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

const request = () => run(async () => {
  await session.requestPasswordReset(email.value.trim())
  step.value = 'confirm'
  code.value = ''
  verified.value = false
})

const confirm = () => run(async () => {
  if (!verified.value) {
    await session.verifyResetCode(email.value.trim(), code.value.trim())
    verified.value = true
  }
  await session.changePassword(password.value)
  await router.replace('/')
})

function again() {
  step.value = 'request'
  error.value = ''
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
        {{ UI.reset.heading }}
      </h1>
      <p class="hint">
        {{ step === 'request' ? UI.reset.requestHint : UI.reset.sent }}
      </p>

      <form
        v-if="step === 'request'"
        @submit.prevent="request"
      >
        <div class="field">
          <label for="reset-email">{{ UI.common.email }}</label>
          <input
            id="reset-email"
            v-model="email"
            type="email"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            required
          >
        </div>
        <p
          role="alert"
          class="alert"
        >
          {{ error }}
        </p>
        <button
          type="submit"
          class="primary"
          :disabled="busy"
          :aria-busy="busy"
        >
          {{ busy ? UI.common.processing : UI.reset.send }}
        </button>
      </form>

      <form
        v-else
        @submit.prevent="confirm"
      >
        <div class="field">
          <label for="reset-code">{{ UI.reset.code }}</label>
          <input
            id="reset-code"
            v-model="code"
            inputmode="numeric"
            autocomplete="one-time-code"
            :disabled="verified"
            required
          >
        </div>
        <div class="field">
          <label for="reset-password">{{ UI.reset.newPassword }}</label>
          <input
            id="reset-password"
            v-model="password"
            type="password"
            autocomplete="new-password"
            minlength="6"
            required
          >
        </div>
        <p
          role="alert"
          class="alert"
        >
          {{ error }}
        </p>
        <button
          type="submit"
          class="primary"
          :disabled="busy"
          :aria-busy="busy"
        >
          {{ busy ? UI.common.processing : UI.reset.submit }}
        </button>
        <button
          type="button"
          class="link"
          :disabled="busy"
          @click="again"
        >
          {{ UI.reset.again }}
        </button>
      </form>

      <RouterLink
        class="sub-link"
        :to="session.user ? '/' : '/login'"
      >
        {{ session.user ? UI.invite.toHome : UI.invite.toLogin }}
      </RouterLink>
    </section>
  </main>
</template>

<style scoped>
/* 아래 화면 이동 링크와 왼쪽을 맞춘다 */
.link {
  padding: 0;
}
</style>
