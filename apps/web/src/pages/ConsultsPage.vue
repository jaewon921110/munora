<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, onBeforeRouteLeave, useRoute, useRouter } from 'vue-router'
import ConsultPath from '../components/consult/ConsultPath.vue'
import ConsultForm from '../components/consult/ConsultForm.vue'
import { ask, dismissAsk } from '../lib/ask'
import { keep, take, warnOnUnload } from '../lib/unsaved'
import { clock } from '../lib/clock'
import { installBadge, today } from '../lib/schedule'
import { UI } from '../messages'
import {
  consultStatusLabel,
  dayLabel,
  isConsultValid,
  matchConsult,
  trimFields,
  useConsults,
  type Consult,
  type ConsultFields,
} from '../stores/consults'
import { useSchedules } from '../stores/schedules'
import { useSession } from '../stores/session'

// 한 번에 그리는 상담 수. 더 보기로 100건씩 늘린다.
const PAGE = 100
type Filter = '' | Consult['status']
const FILTERS: { value: Filter; label: string }[] = [
  { value: '', label: UI.consults.filters.all },
  { value: 'open', label: UI.consults.filters.open },
  { value: 'signed', label: UI.consults.filters.signed },
  { value: 'done', label: UI.consults.filters.done },
  { value: 'closed', label: UI.consults.filters.closed },
]

const consults = useConsults()
const session = useSession()
const schedules = useSchedules()
const router = useRouter()
const route = useRoute()

const query = ref('')
const status = ref<Filter>('')
const limit = ref(PAGE)
// 목록 읽기 결과. 실패한 읽기는 '상담 없음'과 따로 보인다.
const state = ref<'ok' | 'failed'>('ok')
const loadError = ref('')
let loadSeq = 0

const meId = computed(() => session.user?.id ?? '')
const names = computed(() => new Map(consults.members.map((m) => [m.userId, m.name])))
const visible = computed(() => consults.list.filter((c) => matchConsult(c, query.value, status.value)))
const shown = computed(() => visible.value.slice(0, limit.value))

// 검색어나 상태가 바뀌면 처음 100건부터 다시 그린다
watch([query, status], () => {
  limit.value = PAGE
})

function assigneeName(id: string | null): string {
  if (id === null) return UI.consult.noAssignee
  return names.value.get(id) ?? UI.consults.unknownMember
}

// 상담의 승인 배지(승인 대기·만료·수정 요청). 없으면 undefined.
function badgeOf(id: string): string | undefined {
  return consults.approvalBadges.get(id)
}

// '시공 예정 M/D'. 일정을 못 읽어도 목록은 보인다(표시만 빠진다).
const plannedOf = (id: string) => installBadge(schedules.items, id, today(clock.value))

function nextLabel(c: Consult): string | null {
  if (c.status === 'closed') return null
  if (c.status === 'done') return UI.consults.next.done
  if (c.status === 'signed') return plannedOf(c.id) ? UI.consults.next.planned : UI.consults.next.signed
  return badgeOf(c.id) ? UI.consults.next.quoted : UI.consults.next.open
}

async function load(): Promise<void> {
  const seq = ++loadSeq
  void schedules.load({ from: today(), to: null })
  await consults.loadList()
  if (seq !== loadSeq) return
  state.value = consults.error === '' ? 'ok' : 'failed'
  loadError.value = consults.error
}

// 사용자나 업체가 바뀌면 스토어가 목록을 비우므로 다시 읽는다. 로그인·업체가 없으면 읽지 않는다.
watch(
  () => `${session.user?.id ?? ''}|${session.membership?.tenantId ?? ''}`,
  () => {
    if (session.user !== null && session.membership !== null) void load()
  },
  { immediate: true },
)

// 새 상담: 담당 기본은 나. 저장하면 상세로 간다.
const dialog = ref<HTMLDialogElement | null>(null)
const creating = ref(false)
const createError = ref('')
const draft = ref<ConsultFields>(blankFields())
const canCreate = computed(() => isConsultValid(draft.value))

function blankFields(): ConsultFields {
  return { customerName: '', customerPhone: '', siteAddress: '', memo: '', assigneeId: meId.value || null }
}

// 열 때의 빈 값과 사람·업체. 로그아웃으로 닫혀도 같은 사람이 다시 열면 적던 것을 돌려준다.
let opened = ''
let owner = ''
// 저장 요청을 보냈다(이미 만들어졌을 수 있다)
let sent = false
const dirty = () => dialog.value?.open === true && JSON.stringify(draft.value) !== opened

function openDialog(): void {
  const blank = blankFields()
  opened = JSON.stringify(blank)
  owner = `${meId.value}|${session.membership?.tenantId}`
  draft.value = take<ConsultFields>('consult', owner) ?? blank
  sent = false
  createError.value = ''
  dialog.value?.showModal()
}

// 하단 메뉴의 '새 상담'은 /consults?new=1 로 온다. 연 뒤에는 주소에서 지워 다시 누를 수 있게 한다.
function openFromQuery(): void {
  if (route.query.new === undefined || dialog.value === null) return
  if (!dialog.value.open) openDialog()
  void router.replace({ name: 'consults' })
}
onMounted(openFromQuery)
watch(() => route.query.new, openFromQuery, { flush: 'post' })

async function closeDialog(): Promise<void> {
  if (creating.value) return
  if (JSON.stringify(draft.value) !== opened && !(await ask(UI.common.confirmClose))) return
  dialog.value?.close()
}

// 브라우저 뒤로 가기는 화면을 옮기지 않고 창부터 닫는다(안드로이드 뒤로 가기와 같게)
onBeforeRouteLeave(() => {
  if (!dialog.value?.open || session.membership === null) return true
  if (!dismissAsk()) void closeDialog()
  return false
})

warnOnUnload(dirty)
onBeforeUnmount(() => {
  if (session.membership === null && !sent && dirty()) keep('consult', owner, draft.value)
})

async function createConsult(): Promise<void> {
  if (creating.value || !canCreate.value) return
  creating.value = true
  createError.value = ''
  try {
    sent = true
    const id = await consults.create(trimFields(draft.value))
    if (id === null) {
      createError.value = consults.error
      return
    }
    dialog.value?.close()
    await router.push({ name: 'consult', params: { id } })
  } finally {
    creating.value = false
  }
}
</script>

<template>
  <main class="quote-page">
    <div class="list-head">
      <h1 tabindex="-1">
        {{ UI.consults.heading }}
      </h1>
      <button
        type="button"
        class="primary new-consult"
        @click="openDialog"
      >
        {{ UI.consults.newConsult }}
      </button>
    </div>

    <div class="field">
      <label for="consult-search">{{ UI.consults.searchLabel }}</label>
      <input
        id="consult-search"
        v-model="query"
        type="search"
        :placeholder="UI.consults.searchPlaceholder"
      >
    </div>
    <div
      class="chips"
      role="group"
      :aria-label="UI.consults.filterLabel"
    >
      <button
        v-for="f in FILTERS"
        :key="f.value"
        type="button"
        class="chip"
        :aria-pressed="status === f.value"
        @click="status = f.value"
      >
        <span
          v-if="status === f.value"
          aria-hidden="true"
        >✓ </span>{{ f.label }}
      </button>
    </div>

    <p
      v-if="consults.loading"
      class="field-hint"
    >
      {{ UI.consults.loading }}
    </p>
    <div
      v-if="!consults.loading && state === 'failed'"
      class="alert-box"
    >
      <p
        role="alert"
        class="alert"
      >
        {{ UI.consults.loadFailed }} {{ loadError }}
      </p>
      <button
        type="button"
        class="secondary"
        @click="load"
      >
        {{ UI.consults.retry }}
      </button>
    </div>
    <p
      v-else-if="!consults.loading && consults.list.length === 0"
      class="notice"
    >
      {{ UI.consults.empty }}
    </p>
    <p
      v-else-if="consults.list.length > 0 && visible.length === 0"
      class="notice"
    >
      {{ UI.consults.noResult }}
    </p>

    <template v-if="visible.length > 0">
      <div class="consult-table-wrap">
        <table class="consult-table">
          <thead>
            <tr>
              <th scope="col">
                {{ UI.consults.columns.customer }}
              </th>
              <th scope="col">
                {{ UI.consults.columns.phone }}
              </th>
              <th scope="col">
                {{ UI.consults.columns.address }}
              </th>
              <th scope="col">
                {{ UI.consults.columns.assignee }}
              </th>
              <th scope="col">
                {{ UI.consults.columns.status }}
              </th>
              <th scope="col">
                {{ UI.consults.columns.updated }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="c in shown"
              :key="c.id"
            >
              <td>
                <RouterLink :to="{ name: 'consult', params: { id: c.id } }">{{ c.customerName }}</RouterLink>
              </td>
              <td>{{ c.customerPhone }}</td>
              <td>{{ c.siteAddress }}</td>
              <td>{{ assigneeName(c.assigneeId) }}</td>
              <td>
                {{ consultStatusLabel(c.status) }}
                <span
                  v-if="plannedOf(c.id)"
                  class="approval-badge"
                >{{ plannedOf(c.id) }}</span>
                <span
                  v-if="badgeOf(c.id)"
                  class="approval-badge"
                >{{ badgeOf(c.id) }}</span>
              </td>
              <td>{{ dayLabel(c.updatedAt) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <ul class="consult-cards">
        <li
          v-for="c in shown"
          :key="c.id"
        >
          <RouterLink
            class="consult-card"
            :to="{ name: 'consult', params: { id: c.id } }"
          >
            <span class="row-title title-font">{{ c.customerName }}</span>
            <ConsultPath
              :status="c.status"
              :quoted="Boolean(badgeOf(c.id))"
            />
            <span class="row-sub">{{ c.customerPhone }} · {{ c.siteAddress }}</span>
            <span class="row-sub">{{ UI.consults.columns.assignee }} {{ assigneeName(c.assigneeId) }} · {{ consultStatusLabel(c.status) }} · {{ dayLabel(c.updatedAt) }}</span>
            <span
              v-if="plannedOf(c.id)"
              class="approval-badge"
            >{{ plannedOf(c.id) }}</span>
            <span
              v-if="badgeOf(c.id)"
              class="approval-badge"
            >{{ badgeOf(c.id) }}</span>
            <span
              v-if="nextLabel(c)"
              class="next"
            >{{ nextLabel(c) }}</span>
          </RouterLink>
        </li>
      </ul>
      <button
        v-if="visible.length > shown.length"
        type="button"
        class="secondary more"
        @click="limit += PAGE"
      >
        {{ UI.consults.more }}
      </button>
    </template>

    <dialog
      ref="dialog"
      class="consult-dialog"
      aria-labelledby="consult-dialog-title"
      @cancel.prevent="closeDialog"
    >
      <form
        class="dialog-body"
        @submit.prevent="createConsult"
      >
        <h2 id="consult-dialog-title">
          {{ UI.consults.dialogTitle }}
        </h2>
        <ConsultForm
          v-model="draft"
          :members="consults.members"
          :me-id="meId"
          :readonly="creating"
          :can-reassign="false"
          is-new
        />
        <p
          v-if="createError"
          role="alert"
          class="alert"
        >
          {{ createError }}
        </p>
        <div class="dialog-actions">
          <button
            type="button"
            class="secondary"
            :disabled="creating"
            @click="closeDialog"
          >
            {{ UI.consults.cancel }}
          </button>
          <button
            type="submit"
            class="primary"
            :disabled="creating || !canCreate"
            :aria-busy="creating"
          >
            {{ creating ? UI.consults.creating : UI.consults.create }}
          </button>
        </div>
      </form>
    </dialog>
  </main>
</template>

<style scoped>
h1 {
  margin: 24px 0 16px;
  font-size: 27px;
  line-height: 1.3;
}

.list-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 24px 0 16px;
}

.list-head h1 {
  margin: 0;
}

.new-consult,
.primary {
  width: auto;
  min-height: 48px;
  min-width: 96px;
  margin-top: 0;
}

/* 한 줄로 둔다. 좁거나 글자를 키운 기기에서는 옆으로 민다 */
.chips {
  display: flex;
  overflow-x: auto;
  gap: 4px;
  margin-bottom: 16px;
}

.chip {
  flex: 1 0 auto;
  width: auto;
  min-width: 44px;
  min-height: 44px;
  margin-top: 0;
  padding: 0 4px;
  font-size: 14px;
  white-space: nowrap;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
  color: var(--ink);
}

.chip[aria-pressed="true"] {
  background: var(--main);
  border-color: var(--main);
  color: #fff;
}

.notice {
  color: var(--mut);
}

.alert-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 16px;
}

.alert-box button {
  width: auto;
  align-self: flex-start;
  margin-top: 0;
}

.more {
  width: auto;
  min-height: 48px;
  margin-top: 16px;
}

.consult-table-wrap {
  display: none;
}

.consult-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}

.consult-table th,
.consult-table td {
  padding: 12px 8px;
  text-align: left;
  vertical-align: middle;
  border-bottom: 1px solid var(--line);
  overflow-wrap: anywhere;
}

.consult-table th {
  color: var(--mut);
  font-weight: 600;
}

.consult-table td:nth-child(2),
.consult-table td:nth-child(4),
.consult-table td:nth-child(5),
.consult-table td:last-child {
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}

.consult-table a {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--ink);
  font-weight: 600;
}

.consult-cards {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.consult-card {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-height: 56px;
  padding: 12px 16px;
  border: 1px solid var(--line);
  border-radius: 20px;
  background: var(--card);
  color: var(--ink);
  text-decoration: none;
}

.consult-card .row-title {
  font-size: 20px;
}

.next {
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 48px;
  margin-top: 6px;
  border-radius: 16px;
  background: var(--soft);
  font-weight: 700;
}

.consult-card .row-sub {
  color: var(--mut);
  font-size: 14px;
}

.approval-badge {
  display: inline-block;
  align-self: flex-start;
  margin-left: 6px;
  padding: 2px 8px;
  border: 1px solid var(--edge);
  border-radius: 999px;
  color: var(--ink);
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

.consult-card .approval-badge {
  margin-left: 0;
}

.consult-dialog {
  box-sizing: border-box;
  width: min(560px, calc(100% - 32px));
  max-height: calc(100dvh - 32px);
  margin: auto;
  padding: 24px;
  border: 1px solid var(--edge);
  border-radius: 20px;
  background: var(--card);
  color: var(--ink);
}

.consult-dialog::backdrop {
  background: rgb(59 43 33 / 0.4);
}

.consult-dialog h2 {
  margin: 0 0 16px;
  font-size: 18px;
}

.dialog-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 16px;
}

.dialog-actions button {
  width: auto;
  min-width: 96px;
  min-height: 48px;
  margin-top: 0;
}

@media (min-width: 640px) {
  .consult-table-wrap {
    display: block;
  }

  .consult-cards {
    display: none;
  }
}
</style>
