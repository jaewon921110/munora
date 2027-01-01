<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { RouterLink, onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import ConsultForm from '../components/consult/ConsultForm.vue'
import FeeSection from '../components/consult/FeeSection.vue'
import PhotoSection from '../components/consult/PhotoSection.vue'
import ServiceSection from '../components/consult/ServiceSection.vue'
import { ask } from '../lib/ask'
import { downloadCases, readCase } from '../lib/cases'
import ScheduleCard from '../components/schedule/ScheduleCard.vue'
import ScheduleForm from '../components/schedule/ScheduleForm.vue'
import { clock } from '../lib/clock'
import { offline } from '../lib/connection'
import { consultAbility, isManager } from '../lib/consultAbility'
import { confirmCall } from '../lib/contact'
import { downloadErrorText, useCaseDownload } from '../lib/useCaseDownload'
import { installBadge, today } from '../lib/schedule'
import { ERROR_MESSAGES, UI } from '../messages'
import {
  consultStatusLabel,
  dayLabel,
  isConsultValid,
  quoteStatusLabel,
  sameFields,
  totalLabel,
  trimFields,
  useConsults,
  type ConsultFields,
} from '../stores/consults'
import { useDrafts } from '../stores/drafts'
import { useQuoteEditor } from '../stores/quoteEditor'
import { useSchedules } from '../stores/schedules'
import { useSession } from '../stores/session'

const route = useRoute()
const router = useRouter()
const consults = useConsults()
const session = useSession()
const drafts = useDrafts()
const editor = useQuoteEditor()
const schedules = useSchedules()

// 이 기기에만 있는 견적 수정
const unsent = computed(() => new Set(drafts.list.map((d) => d.head.id)))
// 서버 목록에서 사라진 견적에 남은 초안. 올릴 곳이 없으므로 여기서 버린다.
const orphaned = computed(() =>
  offline.value || consults.loading
    ? []
    : drafts.list.filter(
        (d) => d.blocked !== null && d.head.consultId === consults.current?.id && !consults.quotes.some((q) => q.id === d.head.id),
      ),
)

const current = computed(() => consults.current)
const editing = ref(false)
const draft = ref<ConsultFields>({ customerName: '', customerPhone: '', siteAddress: '', memo: '', assigneeId: null })
// 저장·상태 변경·견적안 작업 중에는 다른 버튼도 누르지 못하게 한다
const busy = ref(false)
// 편집을 시작할 때 본 상담 version. 저장은 이 version으로 거른다(그 뒤 다른 사람의 수정을 덮지 않게).
const editBase = ref(0)

// 저장된 상담을 입력 칸 모양으로 바꾼다
function savedFields(c: { customerName: string; customerPhone: string; siteAddress: string; memo: string; assigneeId: string | null }): ConsultFields {
  return { customerName: c.customerName, customerPhone: c.customerPhone, siteAddress: c.siteAddress, memo: c.memo, assigneeId: c.assigneeId }
}

// 편집 칸이 저장된 상담과 다르면 저장하지 않은 변경이 있다
const dirty = computed(() => editing.value && consults.current !== null && !sameFields(draft.value, savedFields(consults.current)))

// 사진 메모 편집 중 적던 글이 저장본과 다르면 저장하지 않은 변경이다
const photoSection = ref<InstanceType<typeof PhotoSection> | null>(null)
function photoDirty(): boolean {
  return photoSection.value?.dirty === true
}

// 저장하지 않은 변경이 있으면 나가기 전에 확인한다(뒤로 가기·다른 상담 링크 포함)
function confirmLeave(): boolean | Promise<boolean> {
  return (!dirty.value && !photoDirty()) || ask(UI.consult.confirmLeave)
}
onBeforeRouteLeave(() => confirmLeave())
onBeforeRouteUpdate(() => confirmLeave())

// 탭 닫기·새로고침에도 경고한다. 화면을 떠날 때 리스너를 뗀다.
function onBeforeUnload(e: BeforeUnloadEvent): void {
  if (!dirty.value && !photoDirty()) return
  e.preventDefault()
  e.returnValue = ''
}
onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload))

// 시공을 마친 상담의 사진을 ZIP으로 내려받는다(download 권한)
const startDownload = useCaseDownload(() => route.params.id)
const downloading = ref('')
const downloadError = ref('')
async function downloadPhotos(consultId: string): Promise<void> {
  if (downloading.value) return
  const job = startDownload()
  if (!job) return
  downloadError.value = ''
  downloading.value = UI.cases.loading
  try {
    const found = await readCase(consultId)
    if (job.signal.aborted) return
    if (!found) downloadError.value = UI.cases.noPhotos
    else await downloadCases(job.tenantId, [found], (done, total) => (downloading.value = UI.cases.downloading(done, total)), job)
  } catch (e) {
    if (!job.signal.aborted && (e as Error).name !== 'AbortError') downloadError.value = downloadErrorText(e)
  } finally {
    downloading.value = ''
  }
}

const meId = computed(() => session.user?.id ?? '')
const ability = computed(() => {
  const c = consults.current
  const m = session.membership
  if (c === null || m === null || session.user === null) return null
  return consultAbility(c, { userId: session.user.id, role: m.role, can: m.can, suspended: m.suspended })
})
const draftValid = computed(() => isConsultValid(draft.value, consults.current?.customerPhone))
const conflict = computed(() => consults.error === ERROR_MESSAGES.conflict)
const names = computed(() => new Map(consults.members.map((m) => [m.userId, m.name])))

function assigneeName(id: string | null): string {
  if (id === null) return UI.consult.noAssignee
  return names.value.get(id) ?? UI.consults.unknownMember
}

// 상담 id(라우트)나 사용자·업체가 바뀌면 편집 상태를 버리고 새로 읽는다.
// 이전 상담의 편집 칸이 다른 상담에 붙지 않도록 editing을 먼저 끈다.
watch(
  () => `${String(route.params.id)}|${session.user?.id ?? ''}|${session.membership?.tenantId ?? ''}`,
  () => {
    editing.value = false
    if (session.user !== null && session.membership !== null) void consults.open(String(route.params.id))
  },
  { immediate: true },
)

// 일정 칸. 상담이 열리거나 상태가 바뀌면 그 상담의 일정을 읽는다(종료 상담의 일정은 서버가 뺀다).
const addingSchedule = ref(false)
const scheduleNotice = ref('')
watch(
  () => `${consults.current?.id ?? ''}|${consults.current?.status ?? ''}`,
  () => {
    const c = consults.current
    if (c !== null) void schedules.load({ from: null, to: null, consultId: c.id })
  },
  { immediate: true },
)
watch(
  () => String(route.params.id),
  () => {
    addingSchedule.value = false
    scheduleNotice.value = ''
  },
)
const consultSchedules = computed(() => schedules.items.filter((s) => s.consultId === consults.current?.id))
const planned = computed(() => (consults.current === null ? null : installBadge(schedules.items, consults.current.id, today(clock.value))))
// 실측 담당자 기본값은 상담 담당자(배정 권한이 있을 때)
const defaultCrew = computed(() => {
  const assignee = consults.current?.assigneeId ?? null
  return assignee !== null && session.membership?.can.crew === true ? [assignee] : []
})

// 시공 완료·취소는 상담 상태를 바꾸므로 상담도 다시 읽는다
const addButton = ref<HTMLButtonElement | null>(null)
function closeAdd(): void {
  addingSchedule.value = false
  void nextTick(() => addButton.value?.focus())
}
function added(): void {
  closeAdd()
  void scheduleChanged(UI.schedule.saved)
}
async function scheduleChanged(message: string): Promise<void> {
  scheduleNotice.value = message
  await consults.open(String(route.params.id))
}

// 한 번에 하나만 실행한다(이미 도는 중이면 무시)
async function once(task: () => Promise<void>): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    await task()
  } finally {
    busy.value = false
  }
}

function startEdit(): void {
  const c = consults.current
  if (c === null) return
  draft.value = savedFields(c)
  editBase.value = c.version
  editing.value = true
}

function cancelEdit(): void {
  editing.value = false
}

async function save(): Promise<void> {
  if (!draftValid.value) return
  const id = String(route.params.id)
  await once(async () => {
    const ok = await consults.save(trimFields(draft.value), editBase.value)
    // 저장하는 사이 다른 상담으로 갔다면 그 상담의 편집 상태를 건드리지 않는다
    if (ok && String(route.params.id) === id) editing.value = false
  })
}

// 충돌 뒤 새로 불러온다. 고친 내용은 버리고 최신 상담을 보인다.
async function reload(): Promise<void> {
  await once(async () => {
    editing.value = false
    await consults.open(String(route.params.id))
  })
}

async function changeStatus(kind: 'close' | 'reopen' | 'delete', message: string): Promise<void> {
  if (busy.value || !(await ask(message))) return
  const id = String(route.params.id)
  await once(async () => {
    const ok = await consults.act(kind)
    // 삭제 뒤에도 같은 상담 화면에 있을 때만 편집을 버리고 목록으로 간다.
    // 다른 상담으로 갔다면 그 상담의 편집과 화면은 그대로 둔다.
    if (ok && kind === 'delete' && String(route.params.id) === id) {
      editing.value = false
      await router.replace({ name: 'consults' })
    }
  })
}

async function newQuote(): Promise<void> {
  await once(async () => {
    const id = await consults.createQuote()
    if (id !== null) await router.push({ name: 'quote', params: { id } })
  })
}

async function requote(quoteId: string): Promise<void> {
  await once(async () => {
    const id = await consults.requote(quoteId)
    if (id !== null) await router.push({ name: 'quote', params: { id } })
  })
}

async function discardDraft(quoteId: string): Promise<void> {
  if (await ask(UI.offline.confirmDiscard)) await editor.discardDraft(quoteId)
}

async function removeQuote(quoteId: string): Promise<void> {
  if (busy.value || !(await ask(UI.consult.confirmDeleteQuote))) return
  await once(async () => {
    await consults.deleteQuote(quoteId)
  })
}
</script>

<template>
  <main class="quote-page">
    <p class="back">
      <RouterLink :to="{ name: 'consults' }">
        {{ UI.consult.back }}
      </RouterLink>
    </p>
    <h1 tabindex="-1">
      {{ UI.consult.heading }}
    </h1>
    <p
      v-if="session.membership?.suspended"
      class="notice"
    >
      {{ UI.consult.suspended }}
    </p>
    <p
      v-if="offline"
      class="notice"
    >
      {{ UI.offline.needConnection }}
    </p>
    <p
      v-if="consults.loading"
      class="field-hint"
    >
      {{ UI.consult.loading }}
    </p>
    <div
      v-if="consults.error"
      class="alert-box"
    >
      <p
        role="alert"
        class="alert"
      >
        {{ consults.error }}
      </p>
      <button
        v-if="conflict"
        type="button"
        class="secondary inline"
        :disabled="busy"
        @click="reload"
      >
        {{ UI.consult.reload }}
      </button>
      <button
        v-else-if="current === null"
        type="button"
        class="secondary inline"
        :disabled="consults.loading"
        @click="reload"
      >
        {{ UI.consult.retryLoad }}
      </button>
    </div>

    <template v-if="current !== null && ability !== null">
      <section
        class="block"
        aria-labelledby="consult-customer-title"
      >
        <div class="block-head">
          <h2 id="consult-customer-title">
            {{ UI.consult.sectionCustomer }}
          </h2>
          <button
            v-if="!editing && ability.write"
            type="button"
            class="secondary inline"
            :disabled="busy || offline"
            @click="startEdit"
          >
            {{ UI.consult.edit }}
          </button>
        </div>
        <dl
          v-if="!editing"
          class="summary"
        >
          <dt>{{ UI.consult.fields.customerName }}</dt>
          <dd>{{ current.customerName }}</dd>
          <dt>{{ UI.consult.fields.customerPhone }}</dt>
          <dd>
            <a
              v-if="current.customerPhone"
              class="sub-link"
              :href="`tel:${current.customerPhone.replace(/[^0-9+*#]/g, '')}`"
              @click="confirmCall($event, current.customerPhone)"
            >{{ current.customerPhone }}</a>
            <template v-else>
              {{ UI.common.none }}
            </template>
          </dd>
          <dt>{{ UI.consult.fields.siteAddress }}</dt>
          <dd>{{ current.siteAddress || UI.common.none }}</dd>
          <dt>{{ UI.consult.fields.memo }}</dt>
          <dd class="memo">
            {{ current.memo || UI.common.none }}
          </dd>
          <dt>{{ UI.consult.fields.assigneeId }}</dt>
          <dd>{{ assigneeName(current.assigneeId) }}</dd>
          <dt>{{ UI.consults.columns.status }}</dt>
          <dd>
            {{ consultStatusLabel(current.status) }}
            <span
              v-if="planned"
              class="planned"
            >{{ planned }}</span>
          </dd>
          <dt>{{ UI.consults.columns.updated }}</dt>
          <dd>{{ dayLabel(current.updatedAt) }}</dd>
        </dl>
        <form
          v-else
          @submit.prevent="save"
        >
          <ConsultForm
            v-model="draft"
            :members="consults.members"
            :me-id="meId"
            :readonly="busy"
            :can-reassign="ability.reassign"
            :saved-phone="consults.current?.customerPhone"
          />
          <div class="form-actions">
            <button
              type="submit"
              class="primary"
              :disabled="busy || offline || !draftValid"
              :aria-busy="busy"
            >
              {{ busy ? UI.consult.saving : UI.consult.save }}
            </button>
            <button
              type="button"
              class="secondary"
              :disabled="busy"
              @click="cancelEdit"
            >
              {{ UI.consult.cancel }}
            </button>
          </div>
        </form>
      </section>

      <section
        v-if="current.status !== 'closed'"
        class="block"
        aria-labelledby="consult-schedule-title"
      >
        <div class="block-head">
          <h2 id="consult-schedule-title">
            {{ UI.schedule.section }}
          </h2>
          <button
            v-if="ability.write && !addingSchedule"
            ref="addButton"
            type="button"
            class="secondary inline"
            :disabled="offline"
            @click="addingSchedule = true"
          >
            {{ UI.schedule.add }}
          </button>
        </div>
        <p
          role="status"
          class="notice"
        >
          {{ scheduleNotice }}
        </p>
        <p
          v-if="schedules.loadError"
          role="alert"
          class="alert"
        >
          {{ UI.schedule.loadFailed }} {{ schedules.loadError }}
        </p>
        <ScheduleForm
          v-if="addingSchedule && ability.write"
          :consult-id="current.id"
          :members="consults.members"
          :default-crew="defaultCrew"
          @saved="added"
          @cancel="closeAdd"
        />
        <p
          v-if="!schedules.loading && !schedules.loadError && consultSchedules.length === 0 && !addingSchedule"
          class="notice"
        >
          {{ UI.schedule.emptyConsult }}
        </p>
        <ul class="schedules">
          <li
            v-for="s in consultSchedules"
            :key="s.id"
          >
            <ScheduleCard
              :schedule="s"
              :members="consults.members"
              in-consult
              show-date
              @changed="scheduleChanged"
            />
          </li>
        </ul>
      </section>

      <section
        class="block"
        aria-labelledby="consult-quotes-title"
      >
        <div class="block-head">
          <h2 id="consult-quotes-title">
            {{ UI.consult.sectionQuotes }}
          </h2>
          <button
            v-if="ability.newQuote"
            type="button"
            class="primary inline"
            :disabled="busy || offline"
            @click="newQuote"
          >
            {{ UI.consult.newQuote }}
          </button>
          <p
            v-else-if="current.status === 'closed'"
            class="notice"
          >
            {{ UI.consult.newQuoteClosed }}
          </p>
          <p
            v-else-if="current.status === 'done'"
            class="notice"
          >
            {{ UI.consult.newQuoteDone }}
          </p>
        </div>
        <p
          v-if="consults.quotes.length === 0"
          class="notice"
        >
          {{ UI.consult.emptyQuotes }}
        </p>
        <ul
          v-else
          class="list"
        >
          <li
            v-for="q in consults.quotes"
            :key="q.id"
            class="row"
          >
            <div class="row-main">
              <RouterLink
                class="quote-link"
                :to="{ name: q.status === 'signed' ? 'quote-signed' : 'quote', params: { id: q.id } }"
              >
                {{ q.quoteNo }}
              </RouterLink>
              <p class="row-sub">
                {{ quoteStatusLabel(q) }}<template v-if="unsent.has(q.id)">
                  · {{ UI.offline.notUploaded }}
                </template>
              </p>
              <p
                v-if="q.note"
                class="row-sub revision-note"
              >
                {{ UI.quote.approval.revisionTitle }}: {{ q.note }}
              </p>
            </div>
            <span class="total">{{ totalLabel(q.total) }}</span>
            <div
              v-if="ability.newQuote"
              class="row-actions"
            >
              <button
                v-if="q.status === 'draft' || q.status === 'revision_requested'"
                type="button"
                class="secondary inline"
                :disabled="busy || offline"
                @click="removeQuote(q.id)"
              >
                {{ UI.consult.deleteQuote }}
              </button>
              <button
                v-if="q.status === 'signed'"
                type="button"
                class="secondary inline"
                :disabled="busy || offline"
                @click="requote(q.id)"
              >
                {{ UI.consult.requote }}
              </button>
            </div>
          </li>
        </ul>
        <ul
          v-if="orphaned.length > 0"
          class="list"
        >
          <li
            v-for="d in orphaned"
            :key="d.head.id"
            class="row"
          >
            <div class="row-main">
              <p class="row-title">
                {{ d.head.quoteNo }}
              </p>
              <p class="row-sub">
                {{ UI.offline.deleted }}
              </p>
            </div>
            <button
              type="button"
              class="secondary inline"
              @click="discardDraft(d.head.id)"
            >
              {{ UI.offline.discard }}
            </button>
          </li>
        </ul>
      </section>

      <PhotoSection
        :key="current.id"
        ref="photoSection"
        :consult-id="current.id"
        :can-write="ability.write && current.status !== 'closed'"
      />

      <template v-if="current.doneOn !== null">
        <div
          v-if="session.membership?.can.download"
          class="actions"
        >
          <button
            type="button"
            class="secondary"
            :disabled="downloading !== ''"
            @click="downloadPhotos(current.id)"
          >
            {{ downloading || UI.cases.downloadConsult }}
          </button>
          <p
            role="alert"
            class="alert"
          >
            {{ downloadError }}
          </p>
        </div>
        <FeeSection
          v-if="isManager(session.membership?.role)"
          :key="current.id"
          :consult-id="current.id"
        />
        <ServiceSection
          :key="current.id"
          :consult-id="current.id"
          :can-write="ability.write"
        />
      </template>

      <div
        v-if="!editing && (ability.close || ability.reopen || ability.remove)"
        class="actions"
      >
        <button
          v-if="ability.close"
          type="button"
          class="secondary inline"
          :disabled="busy || offline"
          @click="changeStatus('close', UI.consult.confirmClose)"
        >
          {{ UI.consult.close }}
        </button>
        <button
          v-if="ability.reopen"
          type="button"
          class="secondary inline"
          :disabled="busy || offline"
          @click="changeStatus('reopen', UI.consult.confirmReopen)"
        >
          {{ UI.consult.reopen }}
        </button>
        <button
          v-if="ability.remove"
          type="button"
          class="secondary inline danger"
          :disabled="busy || offline"
          @click="changeStatus('delete', UI.consult.confirmRemove)"
        >
          {{ UI.consult.remove }}
        </button>
      </div>
    </template>
  </main>
</template>

<style scoped>
.schedules {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.planned {
  margin-left: 6px;
  padding: 2px 8px;
  border: 1px solid var(--edge);
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  white-space: nowrap;
}

/* 알림 영역은 감추지 않는다(display:none이면 나중에 넣은 글을 읽어 주지 않는다) */
.notice:empty {
  margin: 0;
}

h1 {
  margin: 16px 0 16px;
  font-size: 27px;
  line-height: 1.3;
}

h2 {
  margin: 0;
  font-size: 18px;
  line-height: 1.3;
}

.back a {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--main);
  font-weight: 600;
}

.notice {
  margin: 0;
  color: var(--mut);
}

/* 고객이 쓴 수정 요청 글은 글자로만 보이고, 긴 글은 칸 안에서 줄을 바꾼다 */
.revision-note {
  overflow-wrap: anywhere;
  color: var(--bad);
}

.alert-box {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  margin-bottom: 16px;
}

.block {
  margin-top: 24px;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}

.block-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}

.summary {
  display: grid;
  grid-template-columns: 112px minmax(0, 1fr);
  align-items: baseline;
  gap: 8px 12px;
  margin: 0;
}

.summary dt {
  color: var(--mut);
}

.summary dd {
  margin: 0;
  overflow-wrap: anywhere;
}

.memo {
  white-space: pre-wrap;
}

.form-actions,
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 16px;
}

.inline,
.primary,
.form-actions button,
.actions button {
  width: auto;
  min-width: 96px;
  margin-top: 0;
}

.inline {
  min-height: 44px;
  padding: 0 16px;
}

.primary,
.form-actions .primary {
  min-height: 48px;
}

.form-actions .secondary,
.actions button {
  min-height: 48px;
}

.danger {
  color: var(--bad);
  border-color: var(--bad);
}

.quote-link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: var(--ink);
  font-weight: 600;
}

.total {
  font-size: 18px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
</style>
