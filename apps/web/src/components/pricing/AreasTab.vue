<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { changedFields } from '../../lib/pricing'
import { UI } from '../../messages'
import { usePricing, type AreaRow } from '../../stores/pricing'
import AreaCell from './AreaCell.vue'
import MoneyInput from './MoneyInput.vue'

// 지역 탭: 지역마다 한 줄(이름·출장비·키워드·순서·상태·삭제). 표는 모든 폭에서 table 하나다.
// 640px 미만에서는 이름·출장비만 보이고, 나머지 칸은 이름 칸의 펼침 줄에 둔다.
const store = usePricing()

const NARROW = '(max-width: 639px)'
const narrow = ref(false)
let media: MediaQueryList | null = null
function onMedia(e: MediaQueryListEvent): void {
  narrow.value = e.matches
}
onMounted(() => {
  media = window.matchMedia(NARROW)
  narrow.value = media.matches
  media.addEventListener('change', onMedia)
})
onUnmounted(() => {
  media?.removeEventListener('change', onMedia)
})

// 이름 칸 밖의 나머지 칸(좁은 화면은 펼침 줄에 같은 순서로 보인다)
const EXTRA = ['keywords', 'order', 'status', 'delete'] as const
const EXTRA_LABEL: Record<string, string> = {
  keywords: UI.pricing.colKeywords,
  order: UI.pricing.colOrder,
  status: UI.pricing.colStatus,
}

// 펼친 행(지역 id -> 펼침 여부)
const open = ref<Record<string, boolean>>({})
function toggleOpen(id: string): void {
  open.value = { ...open.value, [id]: !open.value[id] }
}

// 입력 오류 문구(키: `service_areas:${id}`). 값이 고쳐지면 지운다.
const errors = ref<Record<string, string>>({})
function setError(key: string, msg: string | null): void {
  const kept = Object.entries(errors.value).filter(([k]) => k !== key)
  errors.value = Object.fromEntries(msg === null ? kept : [...kept, [key, msg]])
}

// 출장비 칸은 저장이 실패하면 안의 글자를 다시 그려 저장된 값으로 되돌린다(MoneyInput은 스스로 되돌리지 않는다)
const rev = ref<Record<string, number>>({})
function feeKey(a: AreaRow): string {
  return `fee-${a.id}-${rev.value[a.id] ?? 0}`
}
function revertFee(id: string): void {
  rev.value = { ...rev.value, [id]: (rev.value[id] ?? 0) + 1 }
}

// 최신 적용본과 비교한 고친 칸을 한 번만 계산한다(지역 id -> 고친 열 또는 'new')
const changes = computed(() => {
  const m = new Map<string, Set<string> | 'new'>()
  for (const a of store.areas) m.set(a.id, changedFields('service_areas', { ...a }, store.published))
  return m
})
function changedOf(a: AreaRow, field: 'name' | 'fee'): boolean {
  const c = changes.value.get(a.id)
  if (c === undefined) return false
  return c === 'new' ? field === 'name' : c.has(field)
}

// 저장 성공은 화면 전체 상태 줄에 알린다. 실패는 스토어가 알린다.
function done(ok: boolean): boolean {
  if (ok) store.say(UI.pricing.saveDone)
  return ok
}

// 이름: 1~60자. 잘못되면 칸에 그대로 두고 문구를 보인다. 저장이 실패하면 원래 이름으로 되돌린다.
async function onName(a: AreaRow, event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const v = input.value.trim()
  const key = `service_areas:${a.id}`
  if (v === '' || [...v].length > 60) {
    setError(key, UI.pricing.nameInvalid)
    return
  }
  setError(key, null)
  if (v === a.name) {
    input.value = a.name
    return
  }
  const ok = done(await store.update('service_areas', a.id, { name: v }))
  if (!ok) input.value = a.name
}

async function saveFee(a: AreaRow, v: number | null): Promise<void> {
  if (v === null) return
  const ok = done(await store.update('service_areas', a.id, { fee: v }))
  if (!ok) revertFee(a.id)
}

async function addArea(): Promise<void> {
  const id = await store.add('service_areas', { name: UI.pricing.newAreaName, fee: 0 })
  await nextTick()
  if (id !== null) document.getElementById(`area-name-${id}`)?.focus()
  else document.getElementById('area-add')?.focus()
}
</script>

<template>
  <div class="areas-tab">
    <p
      v-if="store.areas.length === 0 && !store.loading && !store.loadError"
      class="empty"
    >
      {{ UI.pricing.emptyAreas }}
    </p>

    <div
      v-else
      class="table-wrap"
    >
      <table class="catalog-table">
        <thead>
          <tr>
            <th scope="col">
              {{ UI.pricing.colName }}
            </th>
            <th
              scope="col"
              class="num"
            >
              {{ UI.pricing.colFee }}
            </th>
            <template v-if="!narrow">
              <th scope="col">
                {{ UI.pricing.colKeywords }}
              </th>
              <th scope="col">
                {{ UI.pricing.colOrder }}
              </th>
              <th scope="col">
                {{ UI.pricing.colStatus }}
              </th>
              <th scope="col">
                {{ UI.pricing.colDelete }}
              </th>
            </template>
          </tr>
        </thead>
        <tbody>
          <template
            v-for="a in store.areas"
            :key="a.id"
          >
            <tr>
              <th
                scope="row"
                :class="{ changed: changedOf(a, 'name') }"
              >
                <input
                  :id="`area-name-${a.id}`"
                  type="text"
                  maxlength="60"
                  class="name-input"
                  :value="a.name"
                  :aria-invalid="errors[`service_areas:${a.id}`] ? 'true' : undefined"
                  :aria-describedby="errors[`service_areas:${a.id}`] ? `err-area-${a.id}` : undefined"
                  :disabled="store.readonly"
                  @change="onName(a, $event)"
                >
                <span
                  v-if="errors[`service_areas:${a.id}`]"
                  :id="`err-area-${a.id}`"
                  class="field-error"
                >{{ errors[`service_areas:${a.id}`] }}</span>
                <span
                  v-if="changedOf(a, 'name')"
                  class="sr-only"
                >{{ UI.pricing.changedSr }}</span>
                <button
                  v-if="narrow"
                  :id="`area-expand-${a.id}`"
                  type="button"
                  class="secondary expand"
                  :aria-expanded="open[a.id] ? 'true' : 'false'"
                  :aria-controls="`area-expand-${a.id}-row`"
                  :aria-label="UI.pricing.moreLabel(a.name)"
                  @click="toggleOpen(a.id)"
                >
                  {{ UI.pricing.moreFields }}
                </button>
              </th>
              <td class="num">
                <MoneyInput
                  :key="feeKey(a)"
                  :model-value="a.fee"
                  :label="`${a.name} ${UI.pricing.colFee}`"
                  unit="won"
                  :changed="changedOf(a, 'fee')"
                  :disabled="store.readonly"
                  @commit="(v) => saveFee(a, v)"
                />
              </td>
              <template v-if="!narrow">
                <td
                  v-for="f in EXTRA"
                  :key="f"
                >
                  <AreaCell
                    :area="a"
                    :field="f"
                  />
                </td>
              </template>
            </tr>

            <tr
              v-if="narrow && open[a.id]"
              :id="`area-expand-${a.id}-row`"
              class="expand-row"
            >
              <td colspan="2">
                <div class="narrow-fields">
                  <div
                    v-for="f in EXTRA"
                    :key="f"
                    class="narrow-field"
                  >
                    <span
                      v-if="f !== 'delete'"
                      class="field-name"
                    >{{ EXTRA_LABEL[f] }}</span>
                    <AreaCell
                      :area="a"
                      :field="f"
                    />
                  </div>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>

    <button
      id="area-add"
      type="button"
      class="secondary add"
      :disabled="store.readonly"
      @click="addArea"
    >
      {{ UI.pricing.addArea }}
    </button>
  </div>
</template>
