<script setup lang="ts">
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { UI, errorText } from '../messages'
import { useQuoteEditor } from '../stores/quoteEditor'
import { useSession } from '../stores/session'

const session = useSession()
const editor = useQuoteEditor()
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
        {{ session.loadError ? UI.noMembership.loadFailed : UI.noMembership.heading }}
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
          {{ UI.noMembership.retry }}
        </button>
      </template>
      <template v-else>
        <p>{{ UI.noMembership.askInvite }}</p>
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
        {{ UI.common.logout }}
      </button>
    </section>
  </main>
</template>
