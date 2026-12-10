<script setup lang="ts">
import { ref } from 'vue'
import { ROLE_LABELS, UI, errorText } from '../messages'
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
        {{ UI.home.myRolePrefix }}{{ ROLE_LABELS[session.membership.role] }}
      </p>
      <RouterLink
        v-if="session.membership?.canManageMembers"
        class="button-link"
        to="/members"
      >
        {{ UI.home.manageMembers }}
      </RouterLink>
      <RouterLink
        v-if="session.membership?.canEditPricing"
        class="button-link"
        to="/settings/pricing"
      >
        {{ UI.home.pricing }}
      </RouterLink>
      <RouterLink
        v-if="session.membership"
        class="button-link"
        to="/consults"
      >
        {{ UI.home.consults }}
      </RouterLink>
      <RouterLink
        v-if="session.membership?.can.settings"
        class="button-link"
        to="/settings/company"
      >
        {{ UI.home.company }}
      </RouterLink>
      <RouterLink
        v-if="session.membership"
        class="button-link"
        to="/profile"
      >
        {{ UI.home.profile }}
      </RouterLink>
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
        {{ UI.common.logout }}
      </button>
    </section>
  </main>
</template>
