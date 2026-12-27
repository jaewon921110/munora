<script setup lang="ts">
import { computed, nextTick, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { offline } from '../../lib/connection'
import { dayHeading, type Schedule } from '../../lib/schedule'
import { UI } from '../../messages'
import type { Member } from '../../stores/consults'
import { useSchedules } from '../../stores/schedules'
import { useSession } from '../../stores/session'
import ScheduleForm from './ScheduleForm.vue'

const props = defineProps<{
  schedule: Schedule
  members: Member[]
  // 상담 화면 안에서는 고객·주소·상담 링크를 뺀다
  inConsult?: boolean
  // 날짜별 묶음 밖(지난 일정, 상담 화면)에서는 날짜를 함께 보인다
  showDate?: boolean
}>()
// 상태가 바뀌었다(알림 문구). 상담 화면은 이때 상담을 다시 읽는다.
const emit = defineEmits<{ changed: [message: string] }>()

const store = useSchedules()
const session = useSession()

const editing = ref(false)
const working = ref(false)
const error = ref('')

const cancelled = computed(() => props.schedule.cancelledAt !== null)
const done = computed(() => props.schedule.doneAt !== null)
// 자기 일정만 보는 시공팀은 상담을 열 수 없으므로 링크를 두지 않는다
const canOpenConsult = computed(
  () => props.schedule.canEdit || !(session.membership?.role === 'staff' && session.membership.can.view_all !== true),
)
const dial = computed(() => props.schedule.customerPhone.replace(/[^\d+]/g, ''))
const crewNames = computed(() => props.schedule.crew.map((c) => c.name || UI.schedule.unnamed).join(', '))

async function act(question: string, run: () => Promise<boolean>, message: string): Promise<void> {
  if (working.value || !window.confirm(question)) return
  working.value = true
  error.value = ''
  const ok = await run()
  working.value = false
  if (ok) emit('changed', message)
  else error.value = store.error
}

const cancel = () => act(UI.schedule.confirmCancel, () => store.cancel(props.schedule), UI.schedule.cancelled)
const finish = () =>
  act(
    props.schedule.kind === 'measure'
      ? UI.schedule.confirmFinishMeasure
      : UI.schedule.confirmFinishInstall(props.schedule.otherInstalls),
    () => store.done(props.schedule),
    UI.schedule.finished,
  )
const undo = () => act(UI.schedule.confirmUndo, () => store.undone(props.schedule), UI.schedule.undone)

const editButton = ref<HTMLButtonElement | null>(null)
// 폼을 닫으면 연 단추로 포커스를 돌려준다
function close(): void {
  editing.value = false
  void nextTick(() => editButton.value?.focus())
}
function saved(): void {
  close()
  emit('changed', UI.schedule.saved)
}
</script>

<template>
  <article
    class="schedule-card"
    :class="{ off: cancelled }"
  >
    <h3 class="head">
      <span
        v-if="showDate"
        class="when"
      >{{ dayHeading(schedule.onDate) }}</span>
      <span class="when">{{ schedule.atTime ?? UI.schedule.noTime }}</span>
      <span class="kind">{{ UI.schedule.kinds[schedule.kind] }}</span>
      <span
        v-if="done"
        class="mark"
      >✓ {{ UI.schedule.doneMark }}</span>
      <span
        v-if="cancelled"
        class="mark"
      >{{ UI.schedule.cancelledMark }}</span>
    </h3>

    <template v-if="!inConsult">
      <p class="who">
        {{ schedule.customerName }}
      </p>
      <p
        v-if="schedule.siteAddress"
        class="sub"
      >
        {{ schedule.siteAddress }}
      </p>
      <a
        v-if="dial"
        class="tel"
        :href="`tel:${dial}`"
      >{{ schedule.customerPhone }}</a>
    </template>
    <p class="sub">
      {{ crewNames ? `${UI.schedule.assignee} ${crewNames}` : UI.schedule.noCrew }}
    </p>
    <p
      v-if="schedule.memo"
      class="memo"
    >
      {{ schedule.memo }}
    </p>
    <template v-if="schedule.kind === 'install' && schedule.doors.length > 0 && !cancelled">
      <p class="sub doors-title">
        {{ UI.schedule.doors }}
      </p>
      <ul class="doors">
        <li
          v-for="(d, i) in schedule.doors"
          :key="i"
        >
          {{ d.label }} · {{ d.product }} · {{ UI.schedule.doorSize(d.widthMm, d.heightMm) }}
        </li>
      </ul>
    </template>
    <RouterLink
      v-if="!inConsult && canOpenConsult"
      class="open"
      :to="{ name: 'consult', params: { id: schedule.consultId } }"
    >
      {{ UI.schedule.openConsult }}
    </RouterLink>

    <ScheduleForm
      v-if="editing && schedule.canEdit"
      :consult-id="schedule.consultId"
      :schedule="schedule"
      :members="members"
      @saved="saved"
      @cancel="close"
    />
    <div
      v-else-if="schedule.canEdit || schedule.canDone || schedule.canUndo"
      class="actions"
    >
      <button
        v-if="schedule.canDone"
        type="button"
        class="primary"
        :disabled="working || offline"
        @click="finish"
      >
        {{ UI.schedule.finish[schedule.kind] }}
      </button>
      <button
        v-if="schedule.canEdit"
        ref="editButton"
        type="button"
        class="secondary"
        :disabled="working || offline"
        @click="editing = true"
      >
        {{ UI.schedule.edit }}
      </button>
      <button
        v-if="schedule.canEdit"
        type="button"
        class="secondary"
        :disabled="working || offline"
        @click="cancel"
      >
        {{ UI.schedule.cancel }}
      </button>
      <button
        v-if="schedule.canUndo"
        type="button"
        class="secondary"
        :disabled="working || offline"
        @click="undo"
      >
        {{ UI.schedule.undo }}
      </button>
    </div>
    <p
      role="alert"
      class="alert"
    >
      {{ error }}
    </p>
  </article>
</template>

<style scoped>
.schedule-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 16px;
  border: 1px solid var(--edge);
  border-radius: 20px;
  background: var(--card);
  color: var(--ink);
}

/* 취소한 일정은 글자(취소됨)와 점선으로 구분한다 */
.schedule-card.off {
  border-style: dashed;
  color: var(--mut);
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 16px;
}

.when {
  font-variant-numeric: tabular-nums;
}

.kind,
.mark {
  padding: 2px 8px;
  border: 1px solid var(--edge);
  border-radius: 999px;
  font-size: 12px;
}

.who,
.sub,
.memo {
  margin: 0;
  overflow-wrap: anywhere;
}

.who {
  font-weight: 600;
}

.sub {
  color: var(--mut);
  font-size: 14px;
}

.memo {
  white-space: pre-wrap;
}

.doors {
  margin: 0;
  padding-left: 20px;
  font-variant-numeric: tabular-nums;
}

.tel,
.open {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  min-height: 44px;
  color: var(--ink);
  font-weight: 600;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}

.actions button {
  width: auto;
  min-height: 44px;
  margin-top: 0;
}
</style>
