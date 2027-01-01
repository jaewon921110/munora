<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'
import { UI, errorText } from '../messages'
import { useQuoteEditor } from '../stores/quoteEditor'
import { useSession } from '../stores/session'
import LegalLinks from '../components/LegalLinks.vue'

type Mode = 'signup' | 'signin'

const route = useRoute()
const router = useRouter()
const session = useSession()
const editor = useQuoteEditor()

// 토큰은 라우트 파라미터에서만 읽는다. 로그·제목·문구에 넣지 않는다.
const token = computed(() => String(route.params.token))

const mode = ref<Mode>('signup')
const email = ref('')
const password = ref('')
const busy = ref(false)
const error = ref('')
const notice = ref('')
// 열 때 서버에 사용 가능 여부를 묻는다. 확인하지 못하면(null) 입력칸을 보인다.
const status = ref<'checking' | 'usable' | 'unusable'>('checking')

onMounted(async () => {
  status.value = (await session.checkInvite(token.value)) === false ? 'unusable' : 'usable'
})

const submitLabel = computed(() => {
  if (busy.value) return UI.common.processing
  return mode.value === 'signup' ? UI.invite.submitSignup : UI.invite.submitSignin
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
        notice.value = UI.invite.confirmMailNotice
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
    await editor.signOutSafely()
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
        {{ UI.invite.heading }}
      </h1>
      <p class="hint">
        {{ UI.invite.hint }}
      </p>

      <p
        v-if="status === 'checking'"
        role="status"
      >
        {{ UI.invite.checking }}
      </p>

      <template v-else-if="status === 'unusable'">
        <p
          role="alert"
          class="alert"
        >
          {{ UI.invite.unusable }}
        </p>
        <RouterLink
          class="sub-link"
          :to="session.user ? '/' : '/login'"
        >
          {{ session.user ? UI.invite.toHome : UI.invite.toLogin }}
        </RouterLink>
      </template>

      <template v-else-if="session.user">
        <p>{{ session.user.email }}{{ UI.invite.signedInSuffix }}</p>
        <button
          type="button"
          class="primary"
          :disabled="busy"
          :aria-busy="busy"
          @click="acceptSignedIn"
        >
          {{ busy ? UI.common.processing : UI.invite.accept }}
        </button>
        <button
          type="button"
          class="link"
          :disabled="busy"
          @click="useOtherAccount"
        >
          {{ UI.invite.useOtherAccount }}
        </button>
      </template>

      <form
        v-else
        @submit.prevent="submitCredentials"
      >
        <div
          class="segmented"
          role="group"
          :aria-label="UI.invite.accountGroup"
        >
          <button
            type="button"
            :aria-pressed="mode === 'signup'"
            @click="setMode('signup')"
          >
            {{ UI.invite.signup }}
          </button>
          <button
            type="button"
            :aria-pressed="mode === 'signin'"
            @click="setMode('signin')"
          >
            {{ UI.invite.signin }}
          </button>
        </div>
        <label
          v-if="mode === 'signup'"
          class="agree"
        >
          <input
            type="checkbox"
            required
          >
          <span>{{ UI.legal.agree }}</span>
        </label>
        <div class="field">
          <label for="invite-email">{{ UI.common.email }}</label>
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
          <label for="invite-password">{{ UI.common.password }}</label>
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
          >{{ UI.invite.minPasswordHint }}</span>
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

      <template v-if="status === 'usable'">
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
      </template>
    </section>
    <LegalLinks />
  </main>
</template>
