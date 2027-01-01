<script setup lang="ts">
import { computed, nextTick } from 'vue'
import { ask } from '../../lib/ask'
import { UI } from '../../messages'
import { usePricing, type AreaRow } from '../../stores/pricing'

// 지역 한 줄의 나머지 칸 하나(키워드·순서·상태·삭제). 넓은 화면은 td, 좁은 화면은 펼침 줄의 칸에 담는다.
// 칸 모양과 동작은 이 파일에서만 정해 두 폭이 어긋나지 않게 한다. 키워드는 바뀐 칸 표시를 하지 않는다(판정 1).
const props = defineProps<{
  area: AreaRow
  field: 'keywords' | 'order' | 'status' | 'delete'
}>()

const store = usePricing()
const id = computed(() => props.area.id)
const at = computed(() => store.areas.findIndex((a) => a.id === props.area.id))
// 저장된 키워드를 쉼표 구분 한 칸으로 보인다
const shown = computed(() => props.area.keywords.join(', '))

const statusKey = computed(() => `service_areas:${id.value}`)
const statusText = computed(() => {
  const s = store.status[statusKey.value]
  if (s === 'saving') return UI.pricing.saving
  if (s === 'saved') return UI.pricing.saved
  if (s === 'error') return UI.pricing.saveFailed
  return ''
})
const statusClass = computed(() => (store.status[statusKey.value] === 'error' ? 'save-state error' : 'save-state'))

// 저장 성공은 화면 전체 상태 줄에 알린다. 실패는 스토어가 알린다.
function done(ok: boolean): boolean {
  if (ok) store.say(UI.pricing.saveDone)
  return ok
}

// 쉼표(, 또는 전각 ，)로 나누고, 다듬고, 빈 값과 중복을 뺀다(판정 1)
function parseKeywords(text: string): string[] {
  const out: string[] = []
  for (const part of text.split(/[,，]/)) {
    const k = part.trim()
    if (k !== '' && !out.includes(k)) out.push(k)
  }
  return out
}

// 결과가 저장된 목록과 같으면 보내지 않는다. 칸은 저장 결과(실패면 원래 값)로 다시 맞춘다.
async function onKeywords(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const next = parseKeywords(input.value)
  if (JSON.stringify(next) !== JSON.stringify(props.area.keywords)) {
    done(await store.update('service_areas', id.value, { keywords: next }))
  }
  input.value = shown.value
}

function atEnd(dir: -1 | 1): boolean {
  return at.value + dir < 0 || at.value + dir >= store.areas.length
}

// 같은 버튼에 포커스를 되돌린다(행이 옮겨져도 버튼은 같다)
async function move(dir: -1 | 1): Promise<void> {
  if (atEnd(dir)) return
  const ok = await store.move('service_areas', id.value, dir)
  await nextTick()
  if (!ok) return
  document.getElementById(`area-${dir < 0 ? 'up' : 'down'}-${id.value}`)?.focus()
  store.say(UI.pricing.saveDone)
}

// 삭제 뒤 포커스: 다음 행, 없으면 이전 행, 없으면 지역 추가 버튼
async function remove(): Promise<void> {
  const i = at.value
  if (!(await ask(UI.pricing.confirmDelete(props.area.name)))) return
  const ok = await store.remove('service_areas', id.value)
  await nextTick()
  if (!ok) {
    document.getElementById(`area-delete-${id.value}`)?.focus()
    return
  }
  const next = store.areas[i] ?? store.areas[i - 1]
  if (next !== undefined) document.getElementById(`area-name-${next.id}`)?.focus()
  else document.getElementById('area-add')?.focus()
  store.say(UI.pricing.saveDone)
}
</script>

<template>
  <input
    v-if="field === 'keywords'"
    :id="`area-keywords-${area.id}`"
    type="text"
    class="name-input"
    :value="shown"
    :aria-label="`${area.name} ${UI.pricing.colKeywords}`"
    :disabled="store.readonly"
    @change="onKeywords"
  >
  <span
    v-else-if="field === 'order'"
    class="order"
  >
    <button
      :id="`area-up-${area.id}`"
      type="button"
      class="secondary"
      :aria-label="UI.pricing.moveUpLabel(area.name)"
      :aria-disabled="atEnd(-1) || store.readonly ? 'true' : undefined"
      :disabled="store.readonly"
      @click="atEnd(-1) ? undefined : move(-1)"
    >
      {{ UI.pricing.moveUp }}
    </button>
    <button
      :id="`area-down-${area.id}`"
      type="button"
      class="secondary"
      :aria-label="UI.pricing.moveDownLabel(area.name)"
      :aria-disabled="atEnd(1) || store.readonly ? 'true' : undefined"
      :disabled="store.readonly"
      @click="atEnd(1) ? undefined : move(1)"
    >
      {{ UI.pricing.moveDown }}
    </button>
  </span>
  <span
    v-else-if="field === 'status'"
    :class="statusClass"
    aria-hidden="true"
  >{{ statusText }}</span>
  <button
    v-else
    :id="`area-delete-${area.id}`"
    type="button"
    class="secondary"
    :aria-label="`${area.name} ${UI.pricing.deleteRow}`"
    :disabled="store.readonly"
    @click="remove"
  >
    {{ UI.pricing.deleteRow }}
  </button>
</template>
