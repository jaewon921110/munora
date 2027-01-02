<script setup lang="ts">
import { computed, onMounted, ref, useId } from 'vue'
import { UI } from '../../messages'

// 고르기 시트. <dialog>를 연 채로 보인다. 한 개 고르기는 고르는 즉시 닫고, 여러 개는 완료를 눌러 닫는다.
export interface SheetItem {
  id: string
  name: string
  note: string
}

const props = defineProps<{
  title: string
  items: SheetItem[]
  selected: string[]
  multi: boolean
}>()
const emit = defineEmits<{
  pick: [ids: string[]]
  close: []
}>()

const dlg = ref<HTMLDialogElement | null>(null)
const query = ref('')
const uid = useId()
const shown = computed(() => {
  const q = query.value.trim()
  return q === '' ? props.items : props.items.filter((i) => i.name.includes(q))
})

onMounted(() => dlg.value?.showModal())

function choose(id: string): void {
  if (props.multi) {
    const next = props.selected.includes(id) ? props.selected.filter((x) => x !== id) : [...props.selected, id]
    emit('pick', next)
    return
  }
  emit('pick', [id])
  dlg.value?.close()
}

function done(): void {
  dlg.value?.close()
}
</script>

<template>
  <dialog
    ref="dlg"
    class="sheet"
    :aria-labelledby="`${uid}-title`"
    @close="emit('close')"
  >
    <div class="sheet-head">
      <h2 :id="`${uid}-title`">
        {{ title }}
      </h2>
      <button
        type="button"
        class="secondary inline"
        @click="done"
      >
        {{ multi ? UI.quote.sheetDone : UI.quote.sheetClose }}
      </button>
    </div>
    <label class="search">
      <span class="sr-only">{{ UI.quote.sheetSearch }}</span>
      <input
        v-model="query"
        type="search"
        :placeholder="UI.quote.sheetSearch"
      >
    </label>
    <p
      v-if="shown.length === 0"
      class="notice"
    >
      {{ UI.quote.sheetNoResult }}
    </p>
    <ul
      v-else
      class="items"
    >
      <li
        v-for="item in shown"
        :key="item.id"
      >
        <label
          v-if="multi"
          class="item"
        >
          <input
            type="checkbox"
            :checked="selected.includes(item.id)"
            @change="choose(item.id)"
          >
          <span class="name">{{ item.name }}</span>
          <span class="note">{{ item.note }}</span>
        </label>
        <button
          v-else
          type="button"
          class="item"
          :aria-current="selected.includes(item.id) ? 'true' : undefined"
          @click="choose(item.id)"
        >
          <span class="name">{{ item.name }}</span>
          <span class="note">{{ item.note }}</span>
          <span
            v-if="selected.includes(item.id)"
            class="check"
            aria-hidden="true"
          >✓</span>
        </button>
      </li>
    </ul>
  </dialog>
</template>

<style scoped>
.sheet {
  box-sizing: border-box;
  width: 100%;
  max-width: 560px;
  max-height: 70dvh;
  margin: auto 0 0;
  padding: 16px;
  border: 1px solid var(--edge);
  border-radius: 24px 24px 0 0;
  color: var(--ink);
  background: var(--card);
}

@media (min-width: 768px) {
  .sheet {
    margin: auto;
    border-radius: 20px;
  }
}

.sheet::backdrop {
  background: rgb(59 43 33 / 0.4);
}

.sheet-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}

h2 {
  margin: 0;
  font-size: 18px;
  line-height: 1.3;
}

.inline {
  width: auto;
  min-width: 72px;
  min-height: 44px;
  margin-top: 0;
  padding: 0 16px;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.search input {
  box-sizing: border-box;
  width: 100%;
  min-height: 44px;
  padding: 0 12px;
  font-size: 16px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
}

.notice {
  margin: 12px 0 0;
  color: var(--mut);
}

.items {
  list-style: none;
  margin: 12px 0 0;
  padding: 0;
  overflow-y: auto;
  max-height: calc(70dvh - 120px);
}

.items li + li {
  border-top: 1px solid var(--line);
}

.item {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 12px;
  width: 100%;
  min-height: 48px;
  margin: 0;
  padding: 8px 4px;
  border: 0;
  border-radius: 0;
  color: var(--ink);
  background: none;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.item input {
  width: 20px;
  height: 20px;
  margin: 0;
}

.item[aria-current='true'] {
  color: var(--main);
  font-weight: 600;
}

.note {
  margin-left: auto;
}

.name {
  flex: 1 1 auto;
  min-width: 0;
  overflow-wrap: anywhere;
}

.note,
.check {
  font-variant-numeric: tabular-nums;
  color: var(--mut);
}

.check {
  color: var(--main);
}
</style>
