<script setup lang="ts">
import { ref } from 'vue'
import { RouterLink } from 'vue-router'
import { ROLE_LABELS, UI, errorText } from '../messages'
import { useQuoteEditor } from '../stores/quoteEditor'
import { useSession } from '../stores/session'
import LegalLinks from '../components/LegalLinks.vue'

const session = useSession()
const editor = useQuoteEditor()
const busy = ref(false)
const error = ref('')

async function logout() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    // 올리지 못한 견적은 올려 보고, 남으면 확인받은 뒤에만 지운다
    if (!(await editor.prepareSignOut((n) => window.confirm(UI.offline.confirmLogout(n))))) return
    await session.signOut()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <main class="quote-page narrow">
    <h1 tabindex="-1">
      {{ UI.more.heading }}
    </h1>
    <p
      v-if="session.membership"
      class="role"
    >
      {{ session.membership.tenantName }} · {{ UI.home.myRolePrefix }}{{ ROLE_LABELS[session.membership.role] }}
    </p>
    <ul class="links">
      <li>
        <RouterLink to="/cases">
          {{ UI.cases.heading }}
        </RouterLink>
      </li>
      <li v-if="session.membership?.can.finance">
        <RouterLink to="/vendors">
          {{ UI.home.vendors }}
        </RouterLink>
      </li>
      <li v-if="session.membership?.can.finance">
        <RouterLink to="/settlement">
          {{ UI.home.settlement }}
        </RouterLink>
      </li>
      <li v-if="session.membership?.canEditPricing">
        <RouterLink to="/settings/pricing">
          {{ UI.home.pricing }}
        </RouterLink>
      </li>
      <li v-if="session.membership?.canManageMembers">
        <RouterLink to="/members">
          {{ UI.home.manageMembers }}
        </RouterLink>
      </li>
      <li v-if="session.membership?.can.settings">
        <RouterLink to="/settings/company">
          {{ UI.home.company }}
        </RouterLink>
      </li>
      <li>
        <RouterLink to="/profile">
          {{ UI.home.profile }}
        </RouterLink>
      </li>
      <li>
        <RouterLink to="/reset-password">
          {{ UI.more.password }}
        </RouterLink>
      </li>
    </ul>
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
    <LegalLinks />
  </main>
</template>

<style scoped>
.narrow {
  max-width: 560px;
}

h1 {
  margin: 24px 0 4px;
  font-size: 27px;
}

.role {
  margin: 0 0 16px;
  color: var(--mut);
}

.links {
  margin: 0 0 16px;
  padding: 0 16px;
  list-style: none;
  border: 1px solid var(--line);
  border-radius: 20px;
  background: var(--card);
}

.links li + li {
  border-top: 1px solid var(--line);
}

.links a {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 56px;
  color: var(--ink);
  font-weight: 600;
  text-decoration: none;
}

.links a::after {
  content: "›" / "";
  color: var(--mut);
  font-size: 20px;
}
</style>
