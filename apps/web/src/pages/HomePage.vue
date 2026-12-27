<script setup lang="ts">
import { computed, watch } from 'vue'
import SalesChart from '../components/dashboard/SalesChart.vue'
import TodoList from '../components/dashboard/TodoList.vue'
import { ROLE_LABELS, UI } from '../messages'
import { useDashboard } from '../stores/dashboard'
import { useSession } from '../stores/session'

const session = useSession()
const dashboard = useDashboard()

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
</script>

<template>
  <main class="quote-page">
    <h1 tabindex="-1">
      {{ UI.dashboard.greeting(session.membership?.displayName ?? '') }}
    </h1>
    <p
      v-if="session.membership"
      class="role"
    >
      {{ session.membership.tenantName }} · {{ UI.home.myRolePrefix }}{{ ROLE_LABELS[session.membership.role] }}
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
          @changed="dashboard.loadTodo()"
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
  </main>
</template>

<style scoped>
h1 {
  margin: 24px 0 4px;
  font-size: 27px;
  line-height: 1.3;
}

.role {
  margin: 0;
  color: var(--mut);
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
