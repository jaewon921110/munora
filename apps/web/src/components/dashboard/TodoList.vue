<script setup lang="ts">
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { ask } from '../../lib/ask'
import { clock } from '../../lib/clock'
import { confirmCall, mapHref } from '../../lib/contact'
import { expiryText, upcoming, type DashboardTodo } from '../../lib/dashboard'
import { isApp } from '../../lib/platform'
import { monthDay, type Schedule } from '../../lib/schedule'
import { monthName } from '../../lib/settlement'
import { UI } from '../../messages'
import { useSchedules } from '../../stores/schedules'

const props = defineProps<{ todo: DashboardTodo; due?: string | null }>()

const emit = defineEmits<{ changed: [] }>()
const store = useSchedules()
const working = ref(false)
const error = ref('')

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
  const now = clock.value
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
const schedules = computed(() =>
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
    dial: s.customerPhone.replace(/[^\d+]/g, ''),
    schedule: s,
  })),
)

async function finish(s: Schedule): Promise<void> {
  const question = s.kind === 'measure' ? UI.schedule.confirmFinishMeasure : UI.schedule.confirmFinishInstall(s.otherInstalls)
  if (working.value || !(await ask(question))) return
  working.value = true
  error.value = ''
  const ok = await store.done(s)
  working.value = false
  if (ok) emit('changed')
  else error.value = store.error
}

const shown = <T,>(id: string, rows: T[]) => (open.value.includes(id) ? rows : rows.slice(0, LIMIT))
const hidden = (id: string, rows: unknown[]) => !open.value.includes(id) && rows.length > LIMIT
</script>

<template>
  <div>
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
      <ul
        v-else
        class="today"
      >
        <li
          v-for="row in shown('schedules', schedules)"
          :key="row.key"
        >
          <RouterLink :to="row.to">
            <span>{{ row.name }}</span>
            <span class="note">{{ row.note }}</span>
          </RouterLink>
          <div
            v-if="row.dial || row.schedule.siteAddress || (row.schedule.canDone && row.schedule.doneAt === null)"
            class="actions"
          >
            <a
              v-if="row.dial"
              class="act call"
              :href="`tel:${row.dial}`"
              @click="confirmCall($event, row.schedule.customerPhone)"
            >{{ UI.dashboard.call }}</a>
            <a
              v-if="row.schedule.siteAddress"
              class="act call"
              :href="mapHref(row.schedule.siteAddress)"
              :target="isApp ? undefined : '_blank'"
              rel="noopener"
            >{{ UI.common.navigate }}</a>
            <button
              v-if="row.schedule.canDone && row.schedule.doneAt === null"
              type="button"
              class="act primary"
              :disabled="working"
              @click="finish(row.schedule)"
            >
              {{ UI.schedule.finish[row.schedule.kind] }}
            </button>
          </div>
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
      <p
        v-if="error"
        role="alert"
        class="alert"
      >
        {{ error }}
      </p>
    </section>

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
  margin: 24px 0 8px;
  font-size: 20px;
}

h3 {
  margin: 14px 0 6px;
  color: var(--mut);
  font-size: 14px;
}

ul {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

li {
  padding: 4px 16px;
  border: 1px solid var(--line);
  border-radius: 20px;
  background: var(--card);
}

li > a {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 4px 12px;
  min-height: 52px;
  color: var(--ink);
  font-weight: 700;
  text-decoration: none;
  overflow-wrap: anywhere;
}

.today li {
  padding-block: 8px;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding-bottom: 4px;
}

.act {
  box-sizing: border-box;
  display: inline-flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  min-height: 48px;
  margin: 0;
  border-radius: 16px;
  font-weight: 700;
  text-decoration: none;
}

.call {
  background: var(--soft);
  color: var(--ink);
}

.note {
  color: var(--mut);
  font-size: 14px;
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}

.empty {
  margin: 0;
  padding: 16px;
  border-radius: 20px;
  background: var(--ok-soft);
  color: var(--ok);
}

.more {
  width: auto;
}
</style>
