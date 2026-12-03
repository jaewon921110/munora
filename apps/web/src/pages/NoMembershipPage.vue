<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { errorText } from '../messages'
import { useSession } from '../stores/session'

const session = useSession()
const router = useRouter()
const busy = ref(false)
const error = ref('')

async function retry() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await session.refresh()
    if (session.membership !== null) await router.replace('/')
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

async function logout() {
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
        소속 업체가 없습니다
      </h1>
      <template v-if="session.loadError">
        <p
          role="alert"
          class="alert"
        >
          {{ session.loadError }}
        </p>
        <button
          type="button"
          class="primary"
          :disabled="busy"
          :aria-busy="busy"
          @click="retry"
        >
          다시 시도
        </button>
      </template>
      <template v-else>
        <p>관리자에게 초대 링크를 요청하세요.</p>
      </template>
      <p
        v-if="error"
        role="alert"
        class="alert"
      >
        {{ error }}
      </p>
      <button
        type="button"
        class="secondary"
        :disabled="busy"
        @click="logout"
      >
        로그아웃
      </button>
    </section>
  </main>
</template>
