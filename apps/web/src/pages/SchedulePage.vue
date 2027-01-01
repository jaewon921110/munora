<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import ScheduleCard from '../components/schedule/ScheduleCard.vue'
import { openForms } from '../components/schedule/ScheduleForm.vue'
import { ask } from '../lib/ask'
import { clock } from '../lib/clock'
import { offline } from '../lib/connection'
import { byDate, dayHeading, monthDay, monthGrid, overdue, shiftDays, shiftMonth, today, withMember } from '../lib/schedule'
import { useMedia } from '../lib/useMedia'
import { UI } from '../messages'
import { useConsults } from '../stores/consults'
import { useSchedules, type ScheduleQuery } from '../stores/schedules'
import { useSession } from '../stores/session'

// 한 번에 보이는 날짜 범위(8주). 더 보기로 늘린다.
const SPAN = 56
const VIEWS = ['list', 'calendar'] as const

const store = useSchedules()
const consults = useConsults()
const session = useSession()
// 고르기 전에는 휴대폰은 목록, 넓은 화면은 캘린더. 연 뒤에 화면을 돌려도 바꾸지 않는다(수정 중인 폼이 사라진다).
const initial = useMedia('(min-width: 768px)').value ? 'calendar' : 'list'
const view = computed(() => store.view ?? initial)

const now = computed(() => today(clock.value))
const month = ref({ year: Number(now.value.slice(0, 4)), month: Number(now.value.slice(5, 7)) })
const selected = ref(now.value)
const until = ref(shiftDays(now.value, SPAN))
const member = ref('')
const notice = ref('')

const weeks = computed(() => monthGrid(month.value.year, month.value.month))
const monthKey = computed(() => `${month.value.year}-${String(month.value.month).padStart(2, '0')}`)
// 목록은 오늘부터 전부와 지난 일정, 캘린더는 보이는 달력 칸만 읽는다
const query = computed<ScheduleQuery>(() =>
  view.value === 'calendar'
    ? { from: weeks.value[0]?.[0] ?? now.value, to: weeks.value.at(-1)?.at(-1) ?? now.value }
    : { from: now.value, to: null, overdueBefore: now.value },
)

// 보기를 바꾸면 카드가 새로 그려져 열린 수정 폼이 사라진다
async function show(next: (typeof VIEWS)[number]): Promise<void> {
  if (next === view.value) return
  if ([...openForms].some((dirty) => dirty()) && !(await ask(UI.common.confirmClose))) return
  store.view = next
}

const signedIn = () => session.user !== null && session.membership !== null
const who = () => `${session.user?.id ?? ''}|${session.membership?.tenantId ?? ''}`

function load(): void {
  if (signedIn()) void store.load(query.value)
}

watch(
  who,
  () => {
    member.value = ''
    if (signedIn()) void consults.loadMembers()
  },
  { immediate: true },
)
watch(() => `${who()}|${JSON.stringify(query.value)}`, load, { immediate: true })

// 자기 일정만 보는 사람에게는 담당자 선택이 필요 없다
const showFilter = computed(() => !(session.membership?.role === 'staff' && session.membership.can.view_all !== true))
const items = computed(() => withMember(store.items, member.value === '' ? null : member.value))

const late = computed(() => overdue(items.value, now.value))
const upcoming = computed(() => byDate(items.value.filter((s) => s.onDate >= now.value && s.onDate <= until.value)))
const hasMore = computed(() => items.value.some((s) => s.onDate > until.value && s.cancelledAt === null))

const days = computed(() => new Map(byDate(items.value).map((g) => [g.date, g.items])))
const countOn = (day: string) => days.value.get(day)?.length ?? 0

function move(by: number): void {
  month.value = shiftMonth(month.value, by)
  selected.value = now.value.startsWith(monthKey.value) ? now.value : `${monthKey.value}-01`
}
</script>

<template>
  <main class="quote-page">
    <h1 tabindex="-1">
      {{ UI.schedule.heading }}
    </h1>
    <div
      class="segmented"
      role="group"
      :aria-label="UI.schedule.viewLabel"
    >
      <button
        v-for="v in VIEWS"
        :key="v"
        type="button"
        :aria-pressed="view === v"
        @click="show(v)"
      >
        {{ UI.schedule.views[v] }}
      </button>
    </div>

    <div
      v-if="showFilter"
      class="field filter"
    >
      <label for="schedule-member">{{ UI.schedule.filter }}</label>
      <select
        id="schedule-member"
        v-model="member"
      >
        <option value="">
          {{ UI.schedule.filterAll }}
        </option>
        <option
          v-for="m in consults.members"
          :key="m.userId"
          :value="m.userId"
        >
          {{ m.name }}
        </option>
      </select>
    </div>

    <p
      role="status"
      class="notice"
    >
      {{ notice }}
    </p>
    <p
      v-if="offline"
      class="notice"
    >
      {{ UI.offline.needConnection }}
    </p>
    <p
      v-if="store.loading"
      class="field-hint"
    >
      {{ UI.schedule.loading }}
    </p>
    <div
      v-else-if="store.loadError"
      class="alert-box"
    >
      <p
        role="alert"
        class="alert"
      >
        {{ UI.schedule.loadFailed }} {{ store.loadError }}
      </p>
      <button
        type="button"
        class="secondary"
        @click="load"
      >
        {{ UI.consults.retry }}
      </button>
    </div>

    <template v-if="view === 'calendar'">
      <div class="month-head">
        <button
          type="button"
          class="secondary"
          :aria-label="UI.schedule.prevMonth"
          @click="move(-1)"
        >
          ‹
        </button>
        <h2 aria-live="polite">
          {{ UI.schedule.monthTitle(month.year, month.month) }}
        </h2>
        <button
          type="button"
          class="secondary"
          :aria-label="UI.schedule.nextMonth"
          @click="move(1)"
        >
          ›
        </button>
      </div>
      <table class="month">
        <thead>
          <tr>
            <th
              v-for="w in UI.schedule.weekdays"
              :key="w"
              scope="col"
            >
              {{ w }}
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="week in weeks"
            :key="week[0]"
          >
            <td
              v-for="day in week"
              :key="day"
            >
              <button
                type="button"
                class="day"
                :class="{ out: !day.startsWith(monthKey), today: day === now }"
                :aria-pressed="day === selected"
                :aria-current="day === now ? 'date' : undefined"
                :aria-label="UI.schedule.dayLabel(monthDay(day), countOn(day))"
                @click="selected = day"
              >
                <span>{{ Number(day.slice(8)) }}</span>
                <span
                  v-if="countOn(day) > 0"
                  class="count"
                >{{ UI.schedule.count(countOn(day)) }}</span>
              </button>
            </td>
          </tr>
        </tbody>
      </table>
      <section :aria-label="dayHeading(selected)">
        <h2 class="day-title">
          {{ dayHeading(selected) }}
        </h2>
        <ul class="cards">
          <li
            v-for="s in days.get(selected) ?? []"
            :key="s.id"
          >
            <ScheduleCard
              :schedule="s"
              :members="consults.members"
              @changed="notice = $event"
            />
          </li>
        </ul>
        <p
          v-if="!store.loading && countOn(selected) === 0"
          class="notice"
        >
          {{ UI.schedule.emptyDay }}
        </p>
      </section>
    </template>

    <template v-else>
      <section
        v-if="late.length > 0"
        :aria-label="UI.schedule.overdue"
      >
        <h2 class="day-title">
          {{ UI.schedule.overdue }}
        </h2>
        <ul class="cards">
          <li
            v-for="s in late"
            :key="s.id"
          >
            <ScheduleCard
              :schedule="s"
              :members="consults.members"
              show-date
              @changed="notice = $event"
            />
          </li>
        </ul>
      </section>
      <section
        v-for="group in upcoming"
        :key="group.date"
        :aria-label="dayHeading(group.date)"
      >
        <h2 class="day-title">
          {{ dayHeading(group.date) }}
        </h2>
        <ul class="cards">
          <li
            v-for="s in group.items"
            :key="s.id"
          >
            <ScheduleCard
              :schedule="s"
              :members="consults.members"
              @changed="notice = $event"
            />
          </li>
        </ul>
      </section>
      <p
        v-if="!store.loading && !store.loadError && upcoming.length === 0 && late.length === 0"
        class="notice"
      >
        {{ UI.schedule.empty }}
      </p>
      <button
        v-if="hasMore"
        type="button"
        class="secondary more"
        @click="until = shiftDays(until, SPAN)"
      >
        {{ UI.schedule.more }}
      </button>
    </template>
  </main>
</template>

<style scoped>
h1 {
  margin: 24px 0 16px;
  font-size: 27px;
  line-height: 1.3;
}

.filter {
  max-width: 320px;
}

.notice {
  color: var(--mut);
}

/* 알림 영역은 감추지 않는다(display:none이면 나중에 넣은 글을 읽어 주지 않는다) */
.notice:empty {
  margin: 0;
}

.alert-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 16px;
}

.alert-box button,
.more {
  width: auto;
  align-self: flex-start;
}

.day-title {
  margin: 20px 0 8px;
  font-size: 16px;
  font-variant-numeric: tabular-nums;
}

.cards {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.month-head {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 16px;
  margin-bottom: 8px;
}

.month-head h2 {
  min-width: 140px;
  margin: 0;
  font-size: 18px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.month-head button {
  width: 44px;
  margin-top: 0;
  padding: 0;
}

.month {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
}

.month th {
  padding: 4px 0;
  color: var(--mut);
  font-size: 13px;
  font-weight: 600;
}

.month td {
  padding: 2px;
}

.day {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  gap: 2px;
  min-height: 64px;
  margin-top: 0;
  padding: 6px 0;
  border: 1px solid var(--line);
  background: var(--card);
  color: var(--ink);
  font-variant-numeric: tabular-nums;
}

.day.out {
  color: var(--edge);
}

.day.today {
  border: 2px solid var(--main);
}

.day[aria-pressed="true"] {
  background: var(--main);
  border-color: var(--main);
  color: #fff;
}

.count {
  font-size: 12px;
}
</style>
