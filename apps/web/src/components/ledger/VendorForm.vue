<script setup lang="ts">
import { reactive, ref, useId } from 'vue'
import type { Vendor, VendorInput, VendorKind } from '../../lib/ledger'
import { UI } from '../../messages'
import { useLedger } from '../../stores/ledger'

// 거래처 추가·수정 대화상자. vendor가 없으면 추가.
const props = defineProps<{ vendor: Vendor | null }>()
const emit = defineEmits<{ saved: [id: string] }>()

const KINDS: VendorKind[] = ['supplier', 'customer', 'both']
const ledger = useLedger()
const id = useId()
const dialog = ref<HTMLDialogElement | null>(null)
const nameEl = ref<HTMLInputElement | null>(null)
const draft = reactive<VendorInput>({ name: '', kind: 'supplier', memo: '', active: true })
const problem = ref('')
const nameBad = ref(false)
// 열 때의 거래처. 저장이 충돌하면 다시 열기 전까지 남의 수정을 덮어쓰지 않는다.
let base: Vendor | null = null

function open(): void {
  base = props.vendor
  Object.assign(draft, {
    name: base?.name ?? '',
    kind: base?.kind ?? 'supplier',
    memo: base?.memo ?? '',
    active: base?.active ?? true,
  })
  problem.value = ''
  nameBad.value = false
  dialog.value?.showModal()
}

function close(): void {
  if (!ledger.saving) dialog.value?.close()
}

async function submit(): Promise<void> {
  if (ledger.saving) return
  problem.value = ''
  nameBad.value = draft.name.trim() === ''
  if (nameBad.value) {
    problem.value = UI.ledger.nameRequired
    nameEl.value?.focus()
    return
  }
  const saved = await ledger.saveVendor({ ...draft }, base)
  if (saved === null) {
    problem.value = ledger.error
    return
  }
  dialog.value?.close()
  emit('saved', saved)
}

defineExpose({ open })
</script>

<template>
  <dialog
    ref="dialog"
    class="vendor-dialog"
    :aria-labelledby="`${id}-title`"
    @cancel.prevent="close"
  >
    <form
      novalidate
      @submit.prevent="submit"
    >
      <h2 :id="`${id}-title`">
        {{ vendor ? UI.ledger.editVendor : UI.ledger.addVendor }}
      </h2>
      <div class="field">
        <label :for="`${id}-name`">{{ UI.ledger.name }}</label>
        <input
          :id="`${id}-name`"
          ref="nameEl"
          v-model="draft.name"
          type="text"
          maxlength="40"
          required
          autocomplete="off"
          :aria-invalid="nameBad || undefined"
          @input="nameBad = false"
        >
      </div>
      <div class="field">
        <label :for="`${id}-kind`">{{ UI.ledger.kind }}</label>
        <select
          :id="`${id}-kind`"
          v-model="draft.kind"
        >
          <option
            v-for="k in KINDS"
            :key="k"
            :value="k"
          >
            {{ UI.ledger.vendorKinds[k] }}
          </option>
        </select>
      </div>
      <div class="field">
        <label :for="`${id}-memo`">{{ UI.ledger.memo }}</label>
        <textarea
          :id="`${id}-memo`"
          v-model="draft.memo"
          rows="3"
          maxlength="500"
        />
      </div>
      <label
        v-if="vendor"
        class="check"
      >
        <input
          v-model="draft.active"
          type="checkbox"
        >
        {{ UI.ledger.active }}
      </label>
      <p
        role="alert"
        class="alert"
      >
        {{ problem }}
      </p>
      <div class="dialog-actions">
        <button
          type="button"
          class="secondary"
          :disabled="ledger.saving"
          @click="close"
        >
          {{ UI.ledger.close }}
        </button>
        <button
          type="submit"
          class="primary"
          :disabled="ledger.saving"
          :aria-busy="ledger.saving"
        >
          {{ ledger.saving ? UI.ledger.saving : UI.ledger.save }}
        </button>
      </div>
    </form>
  </dialog>
</template>

<style scoped>
.vendor-dialog {
  box-sizing: border-box;
  width: min(560px, calc(100% - 32px));
  max-height: calc(100dvh - 32px);
  overscroll-behavior: contain;
  margin: auto;
  padding: 24px;
  border: 1px solid var(--edge);
  border-radius: 20px;
  background: var(--card);
  color: var(--ink);
}

.vendor-dialog::backdrop {
  background: rgb(59 43 33 / 0.4);
}

h2 {
  margin: 0 0 16px;
  font-size: 18px;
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

.check {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
}

.check input {
  width: 20px;
  height: 20px;
  accent-color: var(--ink);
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
</style>
