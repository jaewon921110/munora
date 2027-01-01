<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, watchEffect } from 'vue'
import { RouterLink } from 'vue-router'
import { ask } from '../../lib/ask'
import { offline } from '../../lib/connection'
import { confirmCall, mapHref } from '../../lib/contact'
import { isApp } from '../../lib/platform'
import { dayHeading, type Schedule } from '../../lib/schedule'
import { unsavedFees } from '../../lib/workItems'
import { UI } from '../../messages'
import type { Member } from '../../stores/consults'
import { useSchedules } from '../../stores/schedules'
import { useSession } from '../../stores/session'
import ScheduleForm, { kept } from './ScheduleForm.vue'

const props = defineProps<{
  schedule: Schedule
  members: Member[]
  // 상담 화면 안에서는 고객·주소·상담 링크를 뺀다
  inConsult?: boolean
  // 날짜별 묶음 밖(지난 일정, 상담 화면)에서는 날짜를 함께 보인다
  showDate?: boolean
  // 상태가 바뀌었다(알림 문구). 상담 화면은 이때 상담을 다시 읽는다.
  // emit이 아니라 prop이다: 다시 읽은 목록에서 이 카드가 빠지면 Vue가 emit을 버린다.
  onChanged?: (message: string) => void
}>()

const store = useSchedules()
const session = useSession()

const editing = ref(false)
watchEffect(() => {
  if (kept.has(`${session.user?.id}:${props.schedule.id}`)) editing.value = true
})
const working = ref(false)
const error = ref('')
let gone = false
onUnmounted(() => {
  gone = true
})

const cancelled = computed(() => props.schedule.cancelledAt !== null)
const done = computed(() => props.schedule.doneAt !== null)
// 자기 일정만 보는 시공팀은 상담을 열 수 없으므로 링크를 두지 않는다
const canOpenConsult = computed(
  () => props.schedule.canEdit || !(session.membership?.role === 'staff' && session.membership.can.view_all !== true),
)
const dial = computed(() => props.schedule.customerPhone.replace(/[^\d+]/g, ''))
// 시공 일정은 시공자가 있어야 완료한다(서버도 막는다)
const needsCrew = computed(() => props.schedule.kind === 'install' && props.schedule.crew.length === 0)
const crewNames = computed(() => props.schedule.crew.map((c) => c.name || UI.schedule.unnamed).join(', '))

async function act(question: string, run: () => Promise<boolean>, message: string): Promise<void> {
  if (working.value || !(await ask(question))) return
  working.value = true
  error.value = ''
  const ok = await run()
  working.value = false
  // 실패했는데 카드가 옮겨졌으면(다른 곳에서 날짜가 바뀐 경우) 오류를 보여 줄 곳은 화면 안내뿐이다
  if (ok || gone) props.onChanged?.(ok ? message : store.error)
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
const undo = () => act(unsavedFees.value ? UI.schedule.confirmUndoUnsaved : UI.schedule.confirmUndo, () => store.undone(props.schedule), UI.schedule.undone)

const editButton = ref<HTMLButtonElement | null>(null)
// 폼을 닫으면 연 단추로 포커스를 돌려준다
function close(): void {
  editing.value = false
  void nextTick(() => editButton.value?.focus())
}
function saved(): void {
  close()
  props.onChanged?.(UI.schedule.saved)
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
      <div class="contact">
        <a
          v-if="dial"
          class="tel"
          :href="`tel:${dial}`"
          @click="confirmCall($event, schedule.customerPhone)"
        >{{ schedule.customerPhone }}</a>
        <a
          v-if="schedule.siteAddress && !cancelled"
          class="open"
          :href="mapHref(schedule.siteAddress)"
          :target="isApp ? undefined : '_blank'"
          rel="noopener"
        >{{ UI.common.navigate }}</a>
      </div>
    </template>
    <p class="sub">
      {{ crewNames ? `${schedule.kind === 'install' ? UI.schedule.installer : UI.schedule.assignee} ${crewNames}` : UI.schedule.noCrew }}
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
      @lost="(message: string) => props.onChanged?.(message)"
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
        :disabled="working || offline || needsCrew"
        @click="finish"
      >
        {{ UI.schedule.finish[schedule.kind] }}
      </button>
      <p
        v-if="schedule.canDone && needsCrew"
        class="field-hint"
      >
        {{ UI.schedule.needsCrew }}
      </p>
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
        v-if="schedule.canEdit && (schedule.canAssign || schedule.crew.length === 0)"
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

.contact {
  display: flex;
  flex-wrap: wrap;
  column-gap: 20px;
}

.tel,
.open {
  display: inline-flex;
  min-width: 44px;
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
