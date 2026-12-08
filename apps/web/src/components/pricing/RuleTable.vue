<script setup lang="ts">
import type { When } from '@munora/pricing'
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { UI } from '../../messages'
import { usePricing, type AutoItemRow, type PromoRow } from '../../stores/pricing'
import CondEditor from './CondEditor.vue'
import RuleCell from './RuleCell.vue'

// 할인 표 또는 자동 추가 항목 표 하나. 종류(kind)에 따라 열과 문구가 정해진다. 모든 폭에서 table 하나다.
// 640px 미만에서는 이름과 금액 칸만 보이고, 나머지 칸은 펼침 줄에, 조건 편집기도 펼침 줄에 둔다.
const props = defineProps<{
  kind: 'promo_rules' | 'auto_items'
  rows: (PromoRow | AutoItemRow)[]
  changes: Map<string, Set<string> | 'new'>
}>()

const store = usePricing()

type Col = 'kind' | 'value' | 'rule' | 'price' | 'cost' | 'cond' | 'hidden' | 'order' | 'status' | 'delete'
type Field = Exclude<Col, 'cond'>

const isPromo = props.kind === 'promo_rules'
const prefix = isPromo ? 'promo' : 'auto'
// 금액 칸: 할인은 값, 자동 항목은 판매가. 좁은 화면에서도 이 칸은 보인다.
const MONEY: Field = isPromo ? 'value' : 'price'
const COLS: Col[] = isPromo
  ? ['kind', 'value', 'cond', 'hidden', 'order', 'status', 'delete']
  : ['rule', 'price', 'cost', 'cond', 'hidden', 'order', 'status', 'delete']
// 좁은 화면의 펼침 줄에 두는 칸(금액 칸과 조건 편집기 제외)
const EXTRA: Field[] = COLS.filter((c): c is Field => c !== 'cond' && c !== MONEY)
const NUM = new Set<Col>(['value', 'price', 'cost'])
const HEAD: Record<Col, string> = {
  kind: UI.pricing.colKind,
  value: UI.pricing.colValue,
  rule: UI.pricing.colRule,
  price: UI.pricing.colPrice,
  cost: UI.pricing.colCost,
  cond: UI.pricing.colCond,
  hidden: UI.pricing.colHidden,
  order: UI.pricing.colOrder,
  status: UI.pricing.colStatus,
  delete: UI.pricing.colDelete,
}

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

const visibleCols = computed<Col[]>(() => (narrow.value ? [MONEY] : COLS))
const colCount = computed(() => (narrow.value ? 2 : COLS.length + 1))

// 조건 편집기의 옵션 목록: 보이는 그룹의 보이는 옵션만. 라벨은 "그룹 · 옵션".
const condOptions = computed(() => {
  const out: { id: string; label: string }[] = []
  for (const g of store.groups) {
    if (g.hidden) continue
    for (const o of store.options) {
      if (o.group_id === g.id && !o.hidden) out.push({ id: o.id, label: UI.pricing.condOptionLabel(g.name, o.name) })
    }
  }
  return out
})

function condSummary(w: When): string {
  return w.conds.length === 0 ? UI.pricing.condAlways : UI.pricing.condSummary(w.conds.length)
}

const EMPTY = new Set<string>()
function changesOf(id: string): Set<string> | 'new' {
  return props.changes.get(id) ?? EMPTY
}
function has(c: Set<string> | 'new', field: string): boolean {
  return c === 'new' ? field === 'name' : c.has(field)
}
function nameChanged(id: string): boolean {
  return has(changesOf(id), 'name')
}
function whenChanged(id: string): boolean {
  return has(changesOf(id), 'when')
}

// 펼친 행(행 id -> 펼침 여부)
const open = ref<Record<string, boolean>>({})
function toggleOpen(id: string): void {
  open.value = { ...open.value, [id]: !open.value[id] }
}

// 입력 오류 문구(키: `${종류}:${id}`). 값이 고쳐지면 지운다.
const errors = ref<Record<string, string>>({})
function setError(key: string, msg: string | null): void {
  const kept = Object.entries(errors.value).filter(([k]) => k !== key)
  errors.value = Object.fromEntries(msg === null ? kept : [...kept, [key, msg]])
}

// 저장 성공은 화면 전체 상태 줄에 알린다. 실패는 스토어가 알린다.
function done(ok: boolean): boolean {
  if (ok) store.say(UI.pricing.saveDone)
  return ok
}

function save(id: string, patch: Record<string, unknown>): Promise<boolean> {
  return store.update(props.kind, id, patch).then(done)
}

// 이름이 저장되지 않으면 칸을 저장된 이름으로 되돌린다(다른 칸과 같은 규칙)
function onName(row: { id: string; name: string }, event: Event): void {
  const input = event.target as HTMLInputElement
  const v = input.value.trim()
  const key = `${props.kind}:${row.id}`
  if (v === '' || [...v].length > 60) {
    setError(key, UI.pricing.nameInvalid)
    return
  }
  setError(key, null)
  if (v === row.name) return
  void save(row.id, { name: v }).then((ok) => {
    if (!ok) input.value = row.name
  })
}

// 조건 저장이 실패하면 편집기를 저장된 값으로 되돌린다(revision을 올린다)
const revs = ref<Record<string, number>>({})
async function commitWhen(id: string, w: When): Promise<void> {
  const ok = await save(id, { when: w })
  if (!ok) revs.value = { ...revs.value, [id]: (revs.value[id] ?? 0) + 1 }
}

function addDefaults(): Record<string, unknown> {
  return isPromo
    ? { name: UI.pricing.newPromoName, kind: 'amount', amount_won: 0, when: { match: 'all', conds: [] } }
    : {
        name: UI.pricing.newAutoName,
        price: 0,
        unit: 'fixed',
        // 빈 조건은 항상 적용과 같아 모든 견적에 붙으므로 현장 표시 줄 하나로 시작한다
        when: { match: 'all', conds: [{ type: 'context_flag', flag: '새 표시' }] },
      }
}

async function addRow(): Promise<void> {
  const id = await store.add(props.kind, addDefaults())
  await nextTick()
  if (id !== null) document.getElementById(`${prefix}-name-${id}`)?.focus()
  else document.getElementById(`${prefix}-add`)?.focus()
}
</script>

<template>
  <div class="rule-table">
    <p
      v-if="rows.length === 0 && !store.loading && !store.loadError"
      class="empty"
    >
      {{ isPromo ? UI.pricing.emptyPromos : UI.pricing.emptyAutos }}
    </p>

    <div class="table-wrap">
      <table
        v-if="rows.length > 0"
        class="catalog-table"
      >
        <thead>
          <tr>
            <th scope="col">
              {{ UI.pricing.colName }}
            </th>
            <th
              v-for="c in visibleCols"
              :key="c"
              scope="col"
              :class="{ num: NUM.has(c) }"
            >
              {{ HEAD[c] }}
            </th>
          </tr>
        </thead>
        <tbody>
          <template
            v-for="row in rows"
            :key="row.id"
          >
            <tr>
              <th
                scope="row"
                :class="{ changed: nameChanged(row.id) }"
              >
                <input
                  :id="`${prefix}-name-${row.id}`"
                  type="text"
                  maxlength="60"
                  class="name-input"
                  :value="row.name"
                  :aria-label="UI.pricing.colName"
                  :aria-invalid="errors[`${kind}:${row.id}`] ? 'true' : undefined"
                  :aria-describedby="errors[`${kind}:${row.id}`] ? `err-${prefix}-${row.id}` : undefined"
                  :disabled="store.readonly"
                  @change="onName(row, $event)"
                >
                <span
                  v-if="errors[`${kind}:${row.id}`]"
                  :id="`err-${prefix}-${row.id}`"
                  class="field-error"
                >{{ errors[`${kind}:${row.id}`] }}</span>
                <span
                  v-if="nameChanged(row.id)"
                  class="sr-only"
                >{{ UI.pricing.changedSr }}</span>
                <button
                  :id="`${prefix}-expand-${row.id}`"
                  type="button"
                  class="secondary expand"
                  :aria-expanded="open[row.id] ? 'true' : 'false'"
                  :aria-controls="`${prefix}-expand-${row.id}-row`"
                  :aria-label="UI.pricing.moreLabel(row.name)"
                  @click="toggleOpen(row.id)"
                >
                  {{ UI.pricing.moreFields }}
                </button>
              </th>
              <template
                v-for="c in visibleCols"
                :key="c"
              >
                <td
                  v-if="c === 'cond'"
                  :class="{ changed: whenChanged(row.id) }"
                >
                  {{ condSummary(row.when) }}
                  <span
                    v-if="whenChanged(row.id)"
                    class="sr-only"
                  >{{ UI.pricing.changedSr }}</span>
                </td>
                <td
                  v-else
                  :class="{ num: NUM.has(c) }"
                >
                  <RuleCell
                    :kind="kind"
                    :row="row"
                    :field="c"
                    :changes="changesOf(row.id)"
                  />
                </td>
              </template>
            </tr>

            <tr
              v-if="open[row.id]"
              :id="`${prefix}-expand-${row.id}-row`"
              class="expand-row"
            >
              <td :colspan="colCount">
                <div
                  v-if="narrow"
                  class="narrow-fields"
                >
                  <div
                    v-for="f in EXTRA"
                    :key="f"
                    class="narrow-field"
                  >
                    <span
                      v-if="f !== 'delete'"
                      class="field-name"
                    >{{ HEAD[f] }}</span>
                    <RuleCell
                      :kind="kind"
                      :row="row"
                      :field="f"
                      :changes="changesOf(row.id)"
                    />
                  </div>
                </div>
                <div
                  class="cond-wrap"
                  :class="{ changed: whenChanged(row.id) }"
                >
                  <CondEditor
                    :model-value="row.when"
                    :allow-subtotal="isPromo"
                    :options="condOptions"
                    :label="row.name"
                    :revision="revs[row.id] ?? 0"
                    :disabled="store.readonly"
                    @commit="(w) => commitWhen(row.id, w)"
                  />
                  <span
                    v-if="whenChanged(row.id)"
                    class="sr-only"
                  >{{ UI.pricing.changedSr }}</span>
                </div>
              </td>
            </tr>
          </template>
        </tbody>
      </table>
    </div>

    <button
      :id="`${prefix}-add`"
      type="button"
      class="secondary add"
      :disabled="store.readonly"
      @click="addRow"
    >
      {{ isPromo ? UI.pricing.addPromo : UI.pricing.addAuto }}
    </button>
  </div>
</template>
