<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import HomeLink from '../components/HomeLink.vue'
import { ask } from '../lib/ask'
import { formatWon, parseWon } from '../lib/pricing'
import { listDoorKinds, listWorkItems, removeWorkItem, saveWorkItem, type WorkItem } from '../lib/workItems'
import { messageFor, UI } from '../messages'
import { useSession } from '../stores/session'

const session = useSession()
const t = UI.workItems

const items = ref<WorkItem[] | null>(null)
const busy = ref(false)
const error = ref('')
// 고치는 중인 항목. null이면 새로 추가한다.
const editing = ref<WorkItem | null>(null)
const name = ref('')
const amount = ref('')
const unit = ref<WorkItem['unit']>('site')
const work = ref<WorkItem['work']>('install')
const billed = ref(false)
// 문 종류별 금액 칸의 글자
const doorKinds = ref<{ id: string; name: string }[]>([])
const doorText = ref<Record<string, string>>({})
const perKind = computed(() => unit.value === 'door' && !billed.value)
const textsOf = (amounts: Record<string, number>) => Object.fromEntries(Object.entries(amounts).map(([id, v]) => [id, String(v)]))
const doorValid = computed(() => !perKind.value || Object.values(doorText.value).every((s) => {
  const v = parseWon(s)
  return s === '' || (v !== null && v <= 100_000_000)
}))
const doorDirty = computed(() => {
  const was = textsOf(editing.value?.doorAmounts ?? {})
  return doorKinds.value.some((k) => (doorText.value[k.id] ?? '') !== (was[k.id] ?? ''))
})
// 목록에 없는(숨긴) 문 종류의 금액은 그대로 둔다
function doorAmounts(): Record<string, number> {
  if (!perKind.value) return {}
  const next = new Map(Object.entries(editing.value?.doorAmounts ?? {}))
  for (const { id } of doorKinds.value) {
    const v = parseWon(doorText.value[id] ?? '')
    if (v === null) next.delete(id)
    else next.set(id, v)
  }
  return Object.fromEntries(next)
}

const readonly = computed(() => session.membership?.suspended !== false)
const won = computed(() => parseWon(amount.value))
const valid = computed(() => name.value.trim() !== '' && won.value !== null && won.value <= 100_000_000 && doorValid.value)
const dirty = computed(() => {
  const e = editing.value
  if (e === null) return name.value !== '' || amount.value !== ''
  return name.value !== e.name || won.value !== e.amount || unit.value !== e.unit || work.value !== e.work || billed.value !== e.billed
    || doorDirty.value
})

function fill(item: WorkItem | null): void {
  editing.value = item
  name.value = item?.name ?? ''
  amount.value = item === null ? '' : String(item.amount)
  unit.value = item?.unit ?? 'site'
  work.value = item?.work ?? 'install'
  billed.value = item?.billed ?? false
  doorText.value = textsOf(item?.doorAmounts ?? {})
}

async function load(): Promise<void> {
  try {
    ;[items.value, doorKinds.value] = await Promise.all([listWorkItems(), listDoorKinds()])
  } catch (e) {
    error.value = messageFor(e)
  }
}
onMounted(load)

// 쓰고 나면 목록을 다시 읽는다. 실패하면 입력값은 그대로 둔다.
async function write(run: () => Promise<void>, clear: boolean): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await run()
    if (clear) fill(null)
    await load()
  } catch (e) {
    // 그 사이 바뀌었으면 적던 값을 버리고 지금 항목을 보인다
    if ((e as { code?: unknown }).code === 'conflict') {
      await load()
      if (editing.value !== null) fill(items.value?.find((w) => w.id === editing.value?.id) ?? null)
    }
    error.value = messageFor(e)
  } finally {
    busy.value = false
  }
}

async function save(): Promise<void> {
  const value = won.value
  if (!valid.value || value === null) return
  await write(() => saveWorkItem(editing.value,
    { name: name.value.trim(), amount: value, unit: unit.value, work: work.value, billed: billed.value, doorAmounts: doorAmounts() }), true)
}

async function remove(item: WorkItem): Promise<void> {
  // 다른 항목을 적던 중이면 그 입력은 남긴다
  if (await ask(t.confirmRemove(item.name))) await write(() => removeWorkItem(item), editing.value?.id === item.id)
}

async function edit(item: WorkItem): Promise<void> {
  if (dirty.value && !await ask(UI.common.confirmClose)) return
  fill(item)
}

onBeforeRouteLeave(() => !dirty.value || session.user === null || ask(UI.common.confirmClose))
</script>

<template>
  <main class="quote-page">
    <HomeLink />
    <h1 tabindex="-1">
      {{ t.heading }}
    </h1>
    <p class="field-hint">
      {{ t.hint }}
    </p>
    <p
      v-if="items?.length === 0"
      class="field-hint"
    >
      {{ t.empty }}
    </p>
    <ul
      v-if="items?.length"
      class="items"
    >
      <li
        v-for="item in items"
        :key="item.id"
      >
        <span class="name">{{ item.name }}</span>
        <span class="detail">{{ formatWon(item.amount) }}원 · {{ t.units[item.unit] }} · {{ t.works[item.work] }}<template v-if="item.billed"> · {{ t.billedShort }}</template><template v-if="Object.keys(item.doorAmounts).length"> · {{ t.doorAmounts }}</template></span>
        <span class="actions">
          <button
            type="button"
            class="secondary"
            :disabled="readonly || busy"
            :aria-label="t.editItem(item.name)"
            @click="edit(item)"
          >
            {{ t.edit }}
          </button>
          <button
            type="button"
            class="secondary"
            :disabled="readonly || busy"
            :aria-label="t.removeItem(item.name)"
            @click="remove(item)"
          >
            {{ t.remove }}
          </button>
        </span>
      </li>
    </ul>
    <form @submit.prevent="save">
      <h2>{{ editing === null ? t.add : t.editItem(editing.name) }}</h2>
      <div class="field">
        <label for="work-name">{{ t.name }}</label>
        <input
          id="work-name"
          v-model="name"
          type="text"
          maxlength="30"
          :disabled="readonly || busy"
        >
      </div>
      <div class="field">
        <label for="work-amount">{{ t.amount }}</label>
        <input
          id="work-amount"
          v-model="amount"
          type="text"
          inputmode="numeric"
          autocomplete="off"
          :disabled="readonly || busy"
        >
      </div>
      <div class="field">
        <label for="work-unit">{{ t.unit }}</label>
        <select
          id="work-unit"
          v-model="unit"
          :disabled="readonly || busy"
        >
          <option
            v-for="(label, key) in t.units"
            :key="key"
            :value="key"
          >
            {{ label }}
          </option>
        </select>
      </div>
      <div class="field">
        <label for="work-work">{{ t.work }}</label>
        <select
          id="work-work"
          v-model="work"
          :disabled="readonly || busy"
        >
          <option
            v-for="(label, key) in t.works"
            :key="key"
            :value="key"
          >
            {{ label }}
          </option>
        </select>
      </div>
      <label class="check-row">
        <input
          v-model="billed"
          type="checkbox"
          :disabled="readonly || busy"
        >
        {{ t.billed }}
      </label>
      <fieldset
        v-if="perKind && doorKinds.length"
        class="kinds"
        :disabled="readonly || busy"
      >
        <legend>{{ t.doorAmounts }}</legend>
        <p class="field-hint">
          {{ t.doorAmountsHint }}
        </p>
        <div
          v-for="k in doorKinds"
          :key="k.id"
          class="field"
        >
          <label :for="`work-kind-${k.id}`">{{ k.name }}</label>
          <input
            :id="`work-kind-${k.id}`"
            v-model="doorText[k.id]"
            type="text"
            inputmode="numeric"
            autocomplete="off"
          >
        </div>
      </fieldset>
      <p
        role="alert"
        class="alert"
      >
        {{ error }}
      </p>
      <div class="actions">
        <button
          type="submit"
          class="primary"
          :disabled="readonly || busy || !valid || !dirty"
          :aria-busy="busy"
        >
          {{ t.save }}
        </button>
        <button
          v-if="editing !== null"
          type="button"
          class="secondary"
          :disabled="busy"
          @click="fill(null)"
        >
          {{ t.cancel }}
        </button>
      </div>
    </form>
  </main>
</template>

<style scoped>
.kinds {
  margin: 0;
  padding: 0;
  border: 0;
}

.kinds legend {
  font-weight: 700;
}

.quote-page {
  max-width: 560px;
  margin: 0 auto;
  padding: 0 16px 48px;
}

.items {
  margin: 0 0 24px;
  padding: 0;
  list-style: none;
}

.items li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
}

.name {
  font-weight: 700;
}

.detail {
  color: var(--mut);
}

.actions {
  display: flex;
  gap: 8px;
  margin-left: auto;
}

form .actions {
  margin: 0;
}

.check {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
}
</style>
