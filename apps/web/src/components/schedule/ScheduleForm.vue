<script lang="ts">
import { reactive } from 'vue'

// 저장에 실패한 사이 카드가 옮겨 가면, 입력한 값과 오류를 새 자리의 카드가 이어받는다.
// 키는 'user id:일정 id'다. 같은 브라우저에 다른 계정이 들어와도 남의 입력이 보이지 않는다.
export const kept = reactive(
  new Map<string, { base: number | null; kind: ScheduleKind; date: string; time: string; memo: string; crew: string[]; error: string }>(),
)
// 열린 폼마다 '고친 것이 있는지'. 화면이 폼을 없애는 조작(보기 전환) 전에 묻는다.
export const openForms = new Set<() => boolean>()
</script>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import { offline } from '../../lib/connection'
import { busyText, today, type Schedule, type ScheduleKind } from '../../lib/schedule'
import { ERROR_MESSAGES, UI } from '../../messages'
import type { Member } from '../../stores/consults'
import { useSchedules } from '../../stores/schedules'
import { useSession } from '../../stores/session'

// 일정 만들기·고치기. 겹침은 알려 주기만 하고 저장은 막지 않는다.
const props = defineProps<{
  consultId: string
  schedule?: Schedule
  members: Member[]
  // 새 일정에서 미리 고를 담당자
  defaultCrew?: string[]
  // emit이 아니라 prop이다: 저장해 다시 읽으면 이 폼이 든 카드가 옮겨 가며 사라질 수 있다
  onSaved?: () => void
  // 저장에 실패했는데 그 사이 폼이 사라졌을 때(다시 읽은 목록에서 카드가 옮겨 감)
  onLost?: (message: string) => void
}>()
const emit = defineEmits<{ cancel: [] }>()

const store = useSchedules()
const session = useSession()
const id = useId()

const kind = ref<ScheduleKind>('measure')
const date = ref('')
const time = ref('')
const memo = ref('')
const crew = ref<string[]>([])
const saving = ref(false)
const error = ref('')
let gone = false
onUnmounted(() => {
  gone = true
})
const overlaps = ref<string[]>([])

// 서버가 받는 날짜 범위(0037). 끝은 서버의 current_date처럼 UTC로 센다.
const maxDate = new Date(Date.now() + 1825 * 86_400_000).toISOString().slice(0, 10)

const canAssign = computed(() => props.schedule?.canAssign ?? session.membership?.can.crew === true)
// 담당자가 배정된 일정의 종류·날짜는 배정 권한자만 바꾼다(서버도 막는다)
const locked = computed(() => !canAssign.value && (props.schedule?.crew.length ?? 0) > 0)

// 연 때의 값과 버전으로만 저장한다. 그사이 다른 사람이 고쳤으면 충돌로 남고, 입력한 값은 지우지 않는다(상담 편집과 같은 방식).
const s = props.schedule
// 폼을 연 사람의 키. 저장이 늦게 끝났을 때 그 사이 들어온 계정의 것으로 남지 않는다.
const keptKey = s ? `${session.user?.id}:${s.id}` : ''
const draft = kept.get(keptKey)
kept.delete(keptKey)
const base = draft ? draft.base : (s?.version ?? null)
kind.value = draft?.kind ?? s?.kind ?? 'measure'
date.value = draft?.date ?? s?.onDate ?? today()
time.value = draft?.time ?? s?.atTime ?? ''
memo.value = draft?.memo ?? s?.memo ?? ''
crew.value = draft?.crew ?? (s !== undefined ? s.crew.map((c) => c.userId) : [...(props.defaultCrew ?? [])])
error.value = draft?.error ?? ''

const values = () => JSON.stringify([kind.value, date.value, time.value, memo.value, crew.value])
// 이어받은 입력은 아직 저장되지 않은 것이다
const openedValues = draft ? '' : values()
const dirty = () => values() !== openedValues
openForms.add(dirty)
onUnmounted(() => openForms.delete(dirty))

const first = ref<HTMLSelectElement | null>(null)
onMounted(() => first.value?.focus())
// 미리 고른 담당자(상담 담당자)는 실측에만 해당한다. 손댄 선택은 바꾸지 않는다.
watch(kind, (k) => {
  if (props.schedule !== undefined) return
  const preset = props.defaultCrew ?? []
  if (k === 'install' && crew.value.join() === preset.join()) crew.value = []
  else if (k === 'measure' && crew.value.length === 0) crew.value = [...preset]
})

const nameOf = (userId: string) =>
  props.members.find((m) => m.userId === userId)?.name ??
  (props.schedule?.crew.find((c) => c.userId === userId)?.name || UI.schedule.unnamed)

let seq = 0
watch(
  [date, crew],
  async () => {
    const mine = ++seq
    overlaps.value = []
    if (date.value === '') return
    const lines = await Promise.all(
      crew.value.map(async (userId) => {
        const list = await store.busy(userId, date.value, props.schedule?.id ?? null)
        return list.length === 0 ? '' : UI.schedule.overlap(nameOf(userId), busyText(list))
      }),
    )
    if (mine === seq) overlaps.value = lines.filter((line) => line !== '')
  },
  { immediate: true },
)

async function save(): Promise<void> {
  if (saving.value || date.value === '') return
  saving.value = true
  error.value = ''
  const ok = await store.save(props.schedule?.id ?? null, base, {
    consultId: props.consultId,
    kind: kind.value,
    onDate: date.value,
    atTime: time.value === '' ? null : time.value,
    memo: memo.value.trim(),
    crew: canAssign.value ? crew.value : null,
  })
  saving.value = false
  if (ok) return props.onSaved?.()
  error.value = store.error === ERROR_MESSAGES.conflict ? UI.schedule.conflict : store.error
  if (!gone) return
  if (props.schedule) {
    kept.set(keptKey, {
      base, kind: kind.value, date: date.value, time: time.value, memo: memo.value, crew: crew.value, error: error.value,
    })
  }
  // 옮겨 간 곳이 화면에 없을 수 있어(달력의 다른 날짜) 안내도 띄운다
  props.onLost?.(store.error === ERROR_MESSAGES.conflict ? UI.schedule.conflictMoved : error.value)
}
</script>

<template>
  <form
    class="schedule-form"
    :aria-label="schedule ? UI.schedule.editHeading : UI.schedule.newHeading"
    @submit.prevent="save"
  >
    <div class="row">
      <div class="field">
        <label :for="`${id}-kind`">{{ UI.schedule.fields.kind }}</label>
        <select
          :id="`${id}-kind`"
          ref="first"
          v-model="kind"
          :disabled="saving || locked"
          :aria-describedby="locked ? `${id}-locked` : undefined"
        >
          <option value="measure">
            {{ UI.schedule.kinds.measure }}
          </option>
          <option value="install">
            {{ UI.schedule.kinds.install }}
          </option>
        </select>
      </div>
      <div class="field">
        <label :for="`${id}-date`">{{ UI.schedule.fields.date }}</label>
        <input
          :id="`${id}-date`"
          v-model="date"
          type="date"
          min="2020-01-01"
          :max="maxDate"
          required
          :disabled="saving || locked"
          :aria-describedby="locked ? `${id}-locked` : undefined"
        >
      </div>
      <div class="field">
        <label :for="`${id}-time`">{{ UI.schedule.fields.time }}</label>
        <input
          :id="`${id}-time`"
          v-model="time"
          type="time"
          :disabled="saving"
          :aria-describedby="`${id}-time-hint`"
        >
        <p
          :id="`${id}-time-hint`"
          class="field-hint"
        >
          {{ UI.schedule.timeHint }}
        </p>
      </div>
    </div>
    <p
      v-if="locked"
      :id="`${id}-locked`"
      class="field-hint"
    >
      {{ UI.schedule.lockedHint }}
    </p>
    <div class="field">
      <label :for="`${id}-memo`">{{ UI.schedule.fields.memo }}</label>
      <textarea
        :id="`${id}-memo`"
        v-model="memo"
        rows="3"
        maxlength="500"
        :disabled="saving"
        :aria-describedby="`${id}-memo-hint`"
      />
      <p
        :id="`${id}-memo-hint`"
        class="field-hint"
      >
        {{ UI.schedule.memoHint }}
      </p>
    </div>
    <fieldset
      v-if="canAssign && members.length > 0"
      class="crew"
      :disabled="saving"
    >
      <legend>{{ kind === 'install' ? UI.schedule.installer : UI.schedule.fields.crew }}</legend>
      <label
        v-for="m in members"
        :key="m.userId"
        class="check-row"
      >
        <input
          v-model="crew"
          type="checkbox"
          :value="m.userId"
        >
        <span>{{ m.name }}</span>
      </label>
    </fieldset>
    <div role="status">
      <p
        v-for="line in overlaps"
        :key="line"
        class="overlap"
      >
        ⚠ {{ line }}
      </p>
    </div>
    <p
      v-if="offline"
      class="field-hint"
    >
      {{ UI.offline.needConnection }}
    </p>
    <p
      role="alert"
      class="alert"
    >
      {{ error }}
    </p>
    <div class="actions">
      <button
        type="button"
        class="secondary"
        :disabled="saving"
        @click="emit('cancel')"
      >
        {{ UI.schedule.close }}
      </button>
      <button
        type="submit"
        class="primary"
        :disabled="saving || offline || date === ''"
        :aria-busy="saving"
      >
        {{ saving ? UI.schedule.saving : UI.schedule.save }}
      </button>
    </div>
  </form>
</template>

<style scoped>
.schedule-form {
  display: flex;
  flex-direction: column;
}

.row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
  column-gap: 8px;
}

.row .field-hint,
.field .field-hint {
  margin: 0;
}

.field textarea {
  box-sizing: border-box;
  min-height: 80px;
  padding: 10px 12px;
  font: inherit;
  font-size: 16px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
  resize: vertical;
}

.crew {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  margin: 0 0 16px;
  padding: 0;
  border: 0;
}

.crew legend {
  padding: 0 0 4px;
  font-weight: 600;
}

.crew label {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
}

.crew input {
  width: 20px;
  height: 20px;
  accent-color: var(--ink);
}

.overlap {
  margin: 0 0 8px;
  color: var(--ink);
  font-weight: 600;
}

.actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

.actions button {
  width: auto;
  min-width: 96px;
  min-height: 48px;
  margin-top: 0;
}
</style>
