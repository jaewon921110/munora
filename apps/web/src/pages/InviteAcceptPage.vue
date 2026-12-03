<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { errorText } from '../messages'
import { useSession } from '../stores/session'

type Mode = 'signup' | 'signin'

const route = useRoute()
const router = useRouter()
const session = useSession()

// 토큰은 라우트 파라미터에서만 읽는다. 로그·제목·문구에 넣지 않는다.
const token = computed(() => String(route.params.token))

const mode = ref<Mode>('signup')
const email = ref('')
const password = ref('')
const busy = ref(false)
const error = ref('')
const notice = ref('')

const submitLabel = computed(() => {
  if (busy.value) return '처리 중…'
  return mode.value === 'signup' ? '가입하고 참여' : '로그인하고 참여'
})

function setMode(next: Mode) {
  if (mode.value === next) return
  mode.value = next
  password.value = ''
  error.value = ''
  notice.value = ''
}

async function acceptNow() {
  await session.acceptInvite(token.value)
  await router.replace('/')
}

async function submitCredentials() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const address = email.value.trim()
    if (mode.value === 'signup') {
      await session.signUp(address, password.value)
      if (session.user === null) {
        notice.value = '확인 메일을 보냈습니다. 이메일을 확인한 뒤 이 초대 링크를 다시 열어 주세요.'
        return
      }
    } else {
      await session.signIn(address, password.value)
    }
    await acceptNow()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

async function acceptSignedIn() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await acceptNow()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

async function useOtherAccount() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await session.signOut()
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
        초대 수락
      </h1>
      <p class="hint">
        초대받은 이메일로 진행하세요. 초대 링크는 한 번만 쓸 수 있습니다.
      </p>

      <template v-if="session.user">
        <p>{{ session.user.email }} 계정으로 로그인했습니다.</p>
        <button
          type="button"
          class="primary"
          :disabled="busy"
          :aria-busy="busy"
          @click="acceptSignedIn"
        >
          {{ busy ? '처리 중…' : '초대 수락' }}
        </button>
        <button
          type="button"
          class="link"
          :disabled="busy"
          @click="useOtherAccount"
        >
          다른 계정 사용
        </button>
      </template>

      <form
        v-else
        @submit.prevent="submitCredentials"
      >
        <div
          class="segmented"
          role="group"
          aria-label="계정 선택"
        >
          <button
            type="button"
            :aria-pressed="mode === 'signup'"
            @click="setMode('signup')"
          >
            새로 가입
          </button>
          <button
            type="button"
            :aria-pressed="mode === 'signin'"
            @click="setMode('signin')"
          >
            기존 계정
          </button>
        </div>
        <div class="field">
          <label for="invite-email">이메일</label>
          <input
            id="invite-email"
            v-model="email"
            type="email"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            required
          >
        </div>
        <div class="field">
          <label for="invite-password">비밀번호</label>
          <input
            id="invite-password"
            v-model="password"
            type="password"
            :autocomplete="mode === 'signup' ? 'new-password' : 'current-password'"
            :minlength="mode === 'signup' ? 6 : undefined"
            required
          >
          <span
            v-if="mode === 'signup'"
            class="field-hint"
          >6자 이상</span>
        </div>
        <button
          type="submit"
          class="primary"
          :disabled="busy"
          :aria-busy="busy"
        >
          {{ submitLabel }}
        </button>
      </form>

      <p
        role="alert"
        class="alert"
      >
        {{ error }}
      </p>
      <p
        role="status"
        class="notice"
      >
        {{ notice }}
      </p>
    </section>
  </main>
</template>
