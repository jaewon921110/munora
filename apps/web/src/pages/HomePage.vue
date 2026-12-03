<script setup lang="ts">
import { ref } from 'vue'
import { ROLE_LABELS, errorText } from '../messages'
import { useSession } from '../stores/session'

const session = useSession()
const busy = ref(false)
const error = ref('')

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
    <section class="card">
      <h1 tabindex="-1">
        {{ session.membership?.tenantName ?? '' }}
      </h1>
      <p v-if="session.membership">
        내 역할: {{ ROLE_LABELS[session.membership.role] }}
      </p>
      <p
        role="alert"
        class="alert"
      >
        {{ error }}
      </p>
      <button
        type="button"
        class="secondary"
        :disabled="busy"
        :aria-busy="busy"
        @click="logout"
      >
        로그아웃
      </button>
    </section>
  </main>
</template>
