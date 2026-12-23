<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import SalesChart from '../components/dashboard/SalesChart.vue'
import TodoList from '../components/dashboard/TodoList.vue'
import { ROLE_LABELS, UI, errorText } from '../messages'
import { useDashboard } from '../stores/dashboard'
import { useQuoteEditor } from '../stores/quoteEditor'
import { useSession } from '../stores/session'

const session = useSession()
const editor = useQuoteEditor()
const dashboard = useDashboard()
const busy = ref(false)
const error = ref('')

// 매출은 stats가 있을 때만 그리고 읽는다(서버도 다시 막는다)
const stats = computed(() => session.membership?.can.stats ?? false)
watch(
  () => session.membership?.tenantId,
  (tenant) => {
    if (tenant === undefined) return
    void dashboard.loadTodo()
    if (stats.value) void dashboard.loadSales()
  },
  { immediate: true },
)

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
  <main class="quote-page">
    <h1 tabindex="-1">
      {{ session.membership?.tenantName ?? '' }}
    </h1>
    <p
      v-if="session.membership"
      class="role"
    >
      {{ UI.home.myRolePrefix }}{{ ROLE_LABELS[session.membership.role] }}
    </p>

    <div
      class="board"
      :class="{ two: stats }"
    >
      <div>
        <div
          v-if="dashboard.todoError"
          class="alert-box"
        >
          <p
            role="alert"
            class="alert"
          >
            {{ UI.dashboard.loadFailed }} {{ dashboard.todoError }}
          </p>
          <button
            type="button"
            class="secondary"
            @click="dashboard.loadTodo()"
          >
            {{ UI.dashboard.retry }}
          </button>
        </div>
        <TodoList
          v-if="dashboard.todo"
          :todo="dashboard.todo"
          :due="dashboard.due"
        />
        <p
          v-else-if="dashboard.loadingTodo"
          class="field-hint"
        >
          {{ UI.dashboard.loading }}
        </p>
      </div>

      <div v-if="stats">
        <div
          v-if="dashboard.salesError"
          class="alert-box"
        >
          <p
            role="alert"
            class="alert"
          >
            {{ UI.dashboard.salesFailed }} {{ dashboard.salesError }}
          </p>
          <button
            type="button"
            class="secondary"
            @click="dashboard.loadSales()"
          >
            {{ UI.dashboard.retry }}
          </button>
        </div>
        <SalesChart
          v-if="dashboard.sales"
          :sales="dashboard.sales"
        />
        <p
          v-else-if="dashboard.loadingSales"
          class="field-hint"
        >
          {{ UI.dashboard.loading }}
        </p>
      </div>
    </div>

    <nav
      :aria-label="UI.home.menu"
      class="menu"
    >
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
        v-if="session.membership?.can.finance"
        class="button-link"
        to="/vendors"
      >
        {{ UI.home.vendors }}
      </RouterLink>
      <RouterLink
        v-if="session.membership?.can.finance"
        class="button-link"
        to="/settlement"
      >
        {{ UI.home.settlement }}
      </RouterLink>
      <RouterLink
        v-if="session.membership"
        class="button-link"
        to="/consults"
      >
        {{ UI.home.consults }}
      </RouterLink>
      <RouterLink
        v-if="session.membership"
        class="button-link"
        to="/schedule"
      >
        {{ UI.home.schedule }}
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
    </nav>
  </main>
</template>

<style scoped>
h1 {
  margin: 24px 0 4px;
  font-size: 22px;
  line-height: 1.3;
}

.role {
  margin: 0;
  color: #4a5568;
}

.alert-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 16px 0;
}

.alert-box button {
  width: auto;
  align-self: flex-start;
}

.menu {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
  gap: 8px;
  margin-top: 32px;
  padding-top: 16px;
  border-top: 1px solid #e5e7eb;
}

.menu button {
  margin-top: 0;
}

.menu .alert {
  grid-column: 1 / -1;
  margin: 0;
}

.board {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
}

@media (min-width: 768px) {
  .board.two {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    gap: 32px;
  }
}
</style>
