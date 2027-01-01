<script setup lang="ts">
import { computed, ref } from 'vue'
import { formatPhone, isValidPhone, skipDash, typed } from '../../lib/format'
import { UI } from '../../messages'
import { isConsultNameValid, type ConsultFields, type Member } from '../../stores/consults'

// 상담 입력 칸(고객·연락처·현장·메모·담당). <form>과 버튼은 부르는 화면이 둔다.
const props = defineProps<{
  modelValue: ConsultFields
  members: Member[]
  meId: string
  readonly: boolean
  // 담당을 바꿀 수 있는지(false면 담당 칸을 잠근다)
  canReassign: boolean
  // 새 상담은 만든 사람으로 고정될 뿐이라 안내하지 않는다
  isNew?: boolean
  // 이미 저장돼 있던 번호. 그대로면 모양이 달라도 오류로 보지 않는다
  savedPhone?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: ConsultFields]
}>()

const nameTouched = ref(false)
const phoneTouched = ref(false)
const phoneInvalid = computed(() => phoneTouched.value
  && props.modelValue.customerPhone !== (props.savedPhone ?? '') && !isValidPhone(props.modelValue.customerPhone))
const nameInvalid = computed(() => nameTouched.value && !isConsultNameValid(props.modelValue.customerName))
// 기존 상담의 담당이 구성원 목록에 없으면(구성원에서 빠짐) 그대로 보여 준다. 그렇지 않으면 저장할 때 담당이 사라진다.
const assigneeUnknown = computed(
  () => props.modelValue.assigneeId !== null && !props.members.some((m) => m.userId === props.modelValue.assigneeId),
)

function setText(key: 'customerName' | 'customerPhone' | 'siteAddress' | 'memo', value: string): void {
  emit('update:modelValue', { ...props.modelValue, [key]: value })
}

function setAssignee(value: string): void {
  emit('update:modelValue', { ...props.modelValue, assigneeId: value === '' ? null : value })
}

function memberLabel(m: Member): string {
  return m.userId === props.meId ? `${m.name}${UI.consult.meSuffix}` : m.name
}
</script>

<template>
  <div class="consult-fields">
    <div class="field">
      <label for="consult-name">{{ UI.consult.fields.customerName }}</label>
      <input
        id="consult-name"
        :value="modelValue.customerName"
        type="text"
        required
        :maxlength="UI.consult.maxLength.customerName"
        :disabled="readonly"
        :aria-invalid="nameInvalid"
        aria-describedby="consult-name-error"
        @input="setText('customerName', ($event.target as HTMLInputElement).value)"
        @blur="nameTouched = true"
      >
      <p
        id="consult-name-error"
        class="field-error"
        role="alert"
      >
        {{ nameInvalid ? UI.consult.nameRequired : '' }}
      </p>
    </div>
    <div class="field">
      <label for="consult-phone">{{ UI.consult.fields.customerPhone }}</label>
      <input
        id="consult-phone"
        :value="modelValue.customerPhone"
        type="tel"
        :maxlength="UI.consult.maxLength.customerPhone"
        :disabled="readonly"
        :aria-invalid="phoneInvalid"
        aria-describedby="consult-phone-error"
        @input="setText('customerPhone', typed($event, formatPhone))"
        @keydown="skipDash($event, formatPhone)"
        @blur="phoneTouched = true"
      >
      <p
        id="consult-phone-error"
        class="field-error"
        role="alert"
      >
        {{ phoneInvalid ? UI.common.phoneInvalid : '' }}
      </p>
    </div>
    <div class="field">
      <label for="consult-address">{{ UI.consult.fields.siteAddress }}</label>
      <input
        id="consult-address"
        :value="modelValue.siteAddress"
        type="text"
        :maxlength="UI.consult.maxLength.siteAddress"
        :disabled="readonly"
        @input="setText('siteAddress', ($event.target as HTMLInputElement).value)"
      >
    </div>
    <div class="field">
      <label for="consult-memo">{{ UI.consult.fields.memo }}</label>
      <textarea
        id="consult-memo"
        :value="modelValue.memo"
        rows="4"
        :maxlength="UI.consult.maxLength.memo"
        :disabled="readonly"
        @input="setText('memo', ($event.target as HTMLTextAreaElement).value)"
      />
    </div>
    <div class="field">
      <label for="consult-assignee">{{ UI.consult.fields.assigneeId }}</label>
      <select
        id="consult-assignee"
        :value="modelValue.assigneeId ?? ''"
        :disabled="readonly || !canReassign"
        aria-describedby="consult-assignee-hint"
        @change="setAssignee(($event.target as HTMLSelectElement).value)"
      >
        <option value="">
          {{ UI.consult.noAssignee }}
        </option>
        <option
          v-for="m in members"
          :key="m.userId"
          :value="m.userId"
        >
          {{ memberLabel(m) }}
        </option>
        <option
          v-if="assigneeUnknown"
          :value="modelValue.assigneeId ?? ''"
        >
          {{ UI.consult.unknownAssignee }}
        </option>
      </select>
      <p
        id="consult-assignee-hint"
        class="field-hint"
      >
        {{ canReassign || isNew ? '' : UI.consult.reassignLocked }}
      </p>
    </div>
  </div>
</template>

<style scoped>
.field textarea {
  box-sizing: border-box;
  min-height: 96px;
  padding: 10px 12px;
  font: inherit;
  font-size: 16px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
  resize: vertical;
}

.field textarea:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.field-error {
  margin: 0;
  color: var(--bad);
  font-size: 0.875rem;
  font-weight: 600;
}

.field-error:empty {
  display: none;
}

.field-hint:empty {
  display: none;
}
</style>
