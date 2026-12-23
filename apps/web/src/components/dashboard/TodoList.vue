<script setup lang="ts">
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { expiryText, upcoming, type DashboardTodo } from '../../lib/dashboard'
import { monthDay } from '../../lib/schedule'
import { monthName } from '../../lib/settlement'
import { UI } from '../../messages'

const props = defineProps<{ todo: DashboardTodo; due?: string | null }>()

const LIMIT = 5
const open = ref<string[]>([])

interface Row {
  key: string
  to: string
  name: string
  note: string
}

const named = (name: string) => name || UI.schedule.unnamed

const groups = computed(() => {
  const t = props.todo
  const now = new Date()
  const list: { id: string; title: string; rows: Row[] }[] = [
    {
      id: 'overdue',
      title: UI.dashboard.overdue,
      rows: t.overdue.map((x) => ({ key: x.scheduleId, to: `/consults/${x.consultId}`, name: named(x.customerName), note: monthDay(x.onDate) })),
    },
    {
      id: 'unscheduled',
      title: UI.dashboard.unscheduled,
      rows: t.unscheduled.map((x) => ({ key: x.consultId, to: `/consults/${x.consultId}`, name: named(x.customerName), note: '' })),
    },
    {
      id: 'revisions',
      title: UI.dashboard.revisions,
      rows: t.revisions.map((x) => ({ key: x.quoteId, to: `/quotes/${x.quoteId}`, name: named(x.customerName), note: '' })),
    },
    {
      id: 'expiring',
      title: UI.dashboard.expiring,
      rows: t.expiring.map((x) => ({ key: x.quoteId, to: `/quotes/${x.quoteId}`, name: named(x.customerName), note: expiryText(x.expiresAt, now) })),
    },
  ]
  if (props.due) {
    list.unshift({
      id: 'settlement',
      title: UI.dashboard.settlementDue,
      rows: [{ key: props.due, to: `/settlement?month=${props.due}`, name: UI.dashboard.settlementDueRow(monthName(props.due)), note: '' }],
    })
  }
  return list.filter((g) => g.rows.length > 0)
})

const fresh = computed<Row[]>(() =>
  props.todo.fresh.map((x) => ({ key: x.consultId, to: `/consults/${x.consultId}`, name: named(x.customerName), note: monthDay(x.createdOn) })),
)
const schedules = computed<Row[]>(() =>
  upcoming(props.todo.schedules).map((s) => ({
    key: s.id,
    to: '/schedule',
    name: named(s.customerName),
    note: [
      monthDay(s.onDate),
      s.atTime ?? UI.schedule.noTime,
      UI.schedule.kinds[s.kind],
      ...(s.doneAt === null ? [] : [UI.schedule.doneMark]),
    ].join(' '),
  })),
)

const shown = (id: string, rows: Row[]) => (open.value.includes(id) ? rows : rows.slice(0, LIMIT))
const hidden = (id: string, rows: Row[]) => !open.value.includes(id) && rows.length > LIMIT
</script>

<template>
  <div>
    <section aria-labelledby="todo-title">
      <h2 id="todo-title">
        {{ UI.dashboard.todo }}
      </h2>
      <p
        v-if="groups.length === 0"
        class="empty"
      >
        {{ UI.dashboard.emptyTodo }}
      </p>
      <template
        v-for="g in groups"
        :key="g.id"
      >
        <h3>{{ g.title }} ({{ g.rows.length }})</h3>
        <ul>
          <li
            v-for="row in shown(g.id, g.rows)"
            :key="row.key"
          >
            <RouterLink :to="row.to">
              <span>{{ row.name }}</span>
              <span class="note">{{ row.note }}</span>
            </RouterLink>
          </li>
        </ul>
        <button
          v-if="hidden(g.id, g.rows)"
          type="button"
          class="secondary more"
          @click="open.push(g.id)"
        >
          {{ UI.dashboard.more }}
        </button>
      </template>
    </section>

    <section aria-labelledby="today-title">
      <h2 id="today-title">
        {{ UI.dashboard.schedules }}
      </h2>
      <p
        v-if="schedules.length === 0"
        class="empty"
      >
        {{ UI.dashboard.emptySchedules }}
      </p>
      <ul v-else>
        <li
          v-for="row in shown('schedules', schedules)"
          :key="row.key"
        >
          <RouterLink :to="row.to">
            <span>{{ row.name }}</span>
            <span class="note">{{ row.note }}</span>
          </RouterLink>
        </li>
      </ul>
      <button
        v-if="hidden('schedules', schedules)"
        type="button"
        class="secondary more"
        @click="open.push('schedules')"
      >
        {{ UI.dashboard.more }}
      </button>
    </section>

    <section
      v-if="fresh.length > 0"
      aria-labelledby="fresh-title"
    >
      <h2 id="fresh-title">
        {{ UI.dashboard.fresh }} ({{ fresh.length }})
      </h2>
      <ul>
        <li
          v-for="row in shown('fresh', fresh)"
          :key="row.key"
        >
          <RouterLink :to="row.to">
            <span>{{ row.name }}</span>
            <span class="note">{{ row.note }}</span>
          </RouterLink>
        </li>
      </ul>
      <button
        v-if="hidden('fresh', fresh)"
        type="button"
        class="secondary more"
        @click="open.push('fresh')"
      >
        {{ UI.dashboard.more }}
      </button>
    </section>
  </div>
</template>

<style scoped>
h2 {
  margin: 20px 0 8px;
  font-size: 18px;
}

h3 {
  margin: 12px 0 4px;
  color: #4a5568;
  font-size: 14px;
}

ul {
  margin: 0;
  padding: 0;
  list-style: none;
}

li + li a {
  border-top: 1px solid #e5e7eb;
}

a {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
  min-height: 44px;
  color: #101c2e;
  font-weight: 600;
  text-decoration: none;
  overflow-wrap: anywhere;
}

.note {
  color: #4a5568;
  font-size: 14px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}

.empty {
  margin: 0;
  color: #4a5568;
}

.more {
  width: auto;
}
</style>
