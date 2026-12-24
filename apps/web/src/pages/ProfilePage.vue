<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRouter } from 'vue-router'
import HomeLink from '../components/HomeLink.vue'
import { UI, errorText } from '../messages'
import { useSession } from '../stores/session'

const session = useSession()
const router = useRouter()
const name = ref(session.membership?.displayName ?? '')
const busy = ref(false)
const error = ref('')
const canSave = computed(() => name.value.trim().length > 0 && !busy.value)

async function save() {
  if (!canSave.value) return
  busy.value = true
  error.value = ''
  try {
    await session.saveDisplayName(name.value)
    await router.push('/')
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="quote-page">
    <HomeLink v-if="session.membership?.displayName" />
    <section class="card">
      <h1 tabindex="-1">
        {{ UI.profile.heading }}
      </h1>
      <form @submit.prevent="save">
        <div class="field">
          <label for="profile-name">{{ UI.profile.label }}</label>
          <input
            id="profile-name"
            v-model="name"
            type="text"
            autocomplete="name"
            :maxlength="UI.profile.maxLength"
            aria-describedby="profile-name-hint"
          >
        </div>
        <p id="profile-name-hint">
          {{ UI.profile.hint }}
        </p>
        <p
          role="alert"
          class="alert"
        >
          {{ error }}
        </p>
        <button
          type="submit"
          class="primary"
          :disabled="!canSave"
          :aria-busy="busy"
        >
          {{ busy ? UI.profile.saving : UI.profile.save }}
        </button>
      </form>
    </section>
  </main>
</template>
