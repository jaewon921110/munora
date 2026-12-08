<script setup lang="ts">
import type { When } from '@munora/pricing'
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { changedFields } from '../../lib/pricing'
import { UI } from '../../messages'
import { usePricing } from '../../stores/pricing'
import CondEditor from './CondEditor.vue'
import RuleCell from './RuleCell.vue'

// 프로모션 탭: 할인 표와 자동 추가 항목 표. 두 표 모두 table 하나(모든 폭).
// 640px 미만에서는 이름·값(판매가) 외 열을 숨기고, 나머지 칸과 조건 편집기는 펼침 줄에 둔다.
const store = usePricing()

type RuleKind = 'promo_rules' | 'auto_items'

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

const promoColCount = computed(() => (narrow.value ? 2 : 8))
const autoColCount = computed(() => (narrow.value ? 2 : 9))

// 좁은 화면의 펼침 줄에 두는 칸(값·판매가는 이름 옆에 항상 보인다)
const PROMO_EXTRA = ['kind', 'hidden', 'order', 'status', 'delete'] as const
const AUTO_EXTRA = ['rule', 'cost', 'hidden', 'order', 'status', 'delete'] as const
const EXTRA_LABEL: Record<string, string> = {
  kind: UI.pricing.colKind,
  rule: UI.pricing.colRule,
  cost: UI.pricing.colCost,
  hidden: UI.pricing.colHidden,
  order: UI.pricing.colOrder,
  status: UI.pricing.colStatus,
}
function fieldLabel(f: string): string {
  return EXTRA_LABEL[f] ?? ''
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

// 최신 적용본과 비교한 고친 칸을 행마다 한 번 계산한다. 'new'는 적용본에 없는 행이다.
const promoChanges = computed(() => {
  const out = new Map<string, Set<string> | 'new'>()
  for (const p of store.promos) out.set(p.id, changedFields('promo_rules', { ...p }, store.published))
  return out
})
const autoChanges = computed(() => {
  const out = new Map<string, Set<string> | 'new'>()
  for (const a of store.autoItems) out.set(a.id, changedFields('auto_items', { ...a }, store.published))
  return out
})

const EMPTY = new Set<string>()
function changesOf(kind: RuleKind, id: string): Set<string> | 'new' {
  return (kind === 'promo_rules' ? promoChanges.value : autoChanges.value).get(id) ?? EMPTY
}
function has(c: Set<string> | 'new', field: string): boolean {
  return c === 'new' ? field === 'name' : c.has(field)
}
function nameChanged(kind: RuleKind, id: string): boolean {
  return has(changesOf(kind, id), 'name')
}
function whenChanged(kind: RuleKind, id: string): boolean {
  return has(changesOf(kind, id), 'when')
}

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

// 저장 성공은 화면 전체 상태 줄에 알린다. 실패는 스토어가 알린다.
function done(ok: boolean): boolean {
  if (ok) store.say(UI.pricing.saveDone)
  return ok
}

function save(kind: RuleKind, id: string, patch: Record<string, unknown>): Promise<boolean> {
  return store.update(kind, id, patch).then(done)
}

function onName(kind: RuleKind, row: { id: string; name: string }, event: Event): void {
  const input = event.target as HTMLInputElement
  const v = input.value.trim()
  const key = `${kind}:${row.id}`
  if (v === '' || [...v].length > 60) {
    setError(key, UI.pricing.nameInvalid)
    return
  }
  setError(key, null)
  if (v !== row.name) void save(kind, row.id, { name: v })
}

async function addPromo(): Promise<void> {
  const id = await store.add('promo_rules', {
    name: UI.pricing.newPromoName,
    kind: 'amount',
    amount_won: 0,
    when: { match: 'all', conds: [] },
  })
  await nextTick()
  if (id !== null) document.getElementById(`promo-name-${id}`)?.focus()
  else document.getElementById('promo-add')?.focus()
}

// 빈 조건은 항상 적용과 같아 모든 견적에 붙으므로, 자동 항목은 현장 표시 줄 하나로 시작한다.
async function addAuto(): Promise<void> {
  const id = await store.add('auto_items', {
    name: UI.pricing.newAutoName,
    price: 0,
    unit: 'fixed',
    when: { match: 'all', conds: [{ type: 'context_flag', flag: '새 표시' }] },
  })
  await nextTick()
  if (id !== null) document.getElementById(`auto-name-${id}`)?.focus()
  else document.getElementById('auto-add')?.focus()
}
</script>

<template>
  <div class="rules-tab">
    <section
      class="rules-section"
      aria-labelledby="promo-heading"
    >
      <h2
        id="promo-heading"
        class="section-title"
      >
        {{ UI.pricing.promoSection }}
      </h2>
      <p
        v-if="store.promos.length === 0 && !store.loading && !store.loadError"
        class="empty"
      >
        {{ UI.pricing.emptyPromos }}
      </p>

      <div class="table-wrap">
        <table
          v-if="store.promos.length > 0"
          class="catalog-table"
        >
          <thead>
            <tr>
              <th scope="col">
                {{ UI.pricing.colName }}
              </th>
              <th
                v-if="!narrow"
                scope="col"
              >
                {{ UI.pricing.colKind }}
              </th>
              <th
                scope="col"
                class="num"
              >
                {{ UI.pricing.colValue }}
              </th>
              <template v-if="!narrow">
                <th scope="col">
                  {{ UI.pricing.colCond }}
                </th>
                <th scope="col">
                  {{ UI.pricing.colHidden }}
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
              v-for="p in store.promos"
              :key="p.id"
            >
              <tr>
                <th
                  scope="row"
                  :class="{ changed: nameChanged('promo_rules', p.id) }"
                >
                  <input
                    :id="`promo-name-${p.id}`"
                    type="text"
                    maxlength="60"
                    class="name-input"
                    :value="p.name"
                    :aria-label="UI.pricing.colName"
                    :aria-invalid="errors[`promo_rules:${p.id}`] ? 'true' : undefined"
                    :aria-describedby="errors[`promo_rules:${p.id}`] ? `err-promo-${p.id}` : undefined"
                    :disabled="store.readonly"
                    @change="onName('promo_rules', p, $event)"
                  >
                  <span
                    v-if="errors[`promo_rules:${p.id}`]"
                    :id="`err-promo-${p.id}`"
                    class="field-error"
                  >{{ errors[`promo_rules:${p.id}`] }}</span>
                  <span
                    v-if="nameChanged('promo_rules', p.id)"
                    class="sr-only"
                  >{{ UI.pricing.changedSr }}</span>
                  <button
                    :id="`promo-expand-${p.id}`"
                    type="button"
                    class="secondary expand"
                    :aria-expanded="open[p.id] ? 'true' : 'false'"
                    :aria-controls="`promo-expand-${p.id}-row`"
                    :aria-label="UI.pricing.moreLabel(p.name)"
                    @click="toggleOpen(p.id)"
                  >
                    {{ UI.pricing.moreFields }}
                  </button>
                </th>
                <td v-if="!narrow">
                  <RuleCell
                    kind="promo_rules"
                    :row="p"
                    field="kind"
                    :changes="changesOf('promo_rules', p.id)"
                  />
                </td>
                <td class="num">
                  <RuleCell
                    kind="promo_rules"
                    :row="p"
                    field="value"
                    :changes="changesOf('promo_rules', p.id)"
                  />
                </td>
                <template v-if="!narrow">
                  <td :class="{ changed: whenChanged('promo_rules', p.id) }">
                    {{ condSummary(p.when) }}
                    <span
                      v-if="whenChanged('promo_rules', p.id)"
                      class="sr-only"
                    >{{ UI.pricing.changedSr }}</span>
                  </td>
                  <td>
                    <RuleCell
                      kind="promo_rules"
                      :row="p"
                      field="hidden"
                      :changes="changesOf('promo_rules', p.id)"
                    />
                  </td>
                  <td>
                    <RuleCell
                      kind="promo_rules"
                      :row="p"
                      field="order"
                      :changes="changesOf('promo_rules', p.id)"
                    />
                  </td>
                  <td>
                    <RuleCell
                      kind="promo_rules"
                      :row="p"
                      field="status"
                      :changes="changesOf('promo_rules', p.id)"
                    />
                  </td>
                  <td>
                    <RuleCell
                      kind="promo_rules"
                      :row="p"
                      field="delete"
                      :changes="changesOf('promo_rules', p.id)"
                    />
                  </td>
                </template>
              </tr>

              <tr
                v-if="open[p.id]"
                :id="`promo-expand-${p.id}-row`"
                class="expand-row"
              >
                <td :colspan="promoColCount">
                  <div
                    v-if="narrow"
                    class="narrow-fields"
                  >
                    <div
                      v-for="f in PROMO_EXTRA"
                      :key="f"
                      class="narrow-field"
                    >
                      <span
                        v-if="f !== 'delete'"
                        class="field-name"
                      >{{ fieldLabel(f) }}</span>
                      <RuleCell
                        kind="promo_rules"
                        :row="p"
                        :field="f"
                        :changes="changesOf('promo_rules', p.id)"
                      />
                    </div>
                  </div>
                  <div
                    class="cond-wrap"
                    :class="{ changed: whenChanged('promo_rules', p.id) }"
                  >
                    <CondEditor
                      :model-value="p.when"
                      :allow-subtotal="true"
                      :options="condOptions"
                      :label="p.name"
                      :disabled="store.readonly"
                      @commit="(w) => save('promo_rules', p.id, { when: w })"
                    />
                    <span
                      v-if="whenChanged('promo_rules', p.id)"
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
        id="promo-add"
        type="button"
        class="secondary add"
        :disabled="store.readonly"
        @click="addPromo"
      >
        {{ UI.pricing.addPromo }}
      </button>
    </section>

    <section
      class="rules-section"
      aria-labelledby="auto-heading"
    >
      <h2
        id="auto-heading"
        class="section-title"
      >
        {{ UI.pricing.autoSection }}
      </h2>
      <p class="notice">
        {{ UI.pricing.autoHint }}
      </p>
      <p
        v-if="store.autoItems.length === 0 && !store.loading && !store.loadError"
        class="empty"
      >
        {{ UI.pricing.emptyAutos }}
      </p>

      <div class="table-wrap">
        <table
          v-if="store.autoItems.length > 0"
          class="catalog-table"
        >
          <thead>
            <tr>
              <th scope="col">
                {{ UI.pricing.colName }}
              </th>
              <th
                v-if="!narrow"
                scope="col"
              >
                {{ UI.pricing.colRule }}
              </th>
              <th
                scope="col"
                class="num"
              >
                {{ UI.pricing.colPrice }}
              </th>
              <template v-if="!narrow">
                <th
                  scope="col"
                  class="num"
                >
                  {{ UI.pricing.colCost }}
                </th>
                <th scope="col">
                  {{ UI.pricing.colCond }}
                </th>
                <th scope="col">
                  {{ UI.pricing.colHidden }}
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
              v-for="a in store.autoItems"
              :key="a.id"
            >
              <tr>
                <th
                  scope="row"
                  :class="{ changed: nameChanged('auto_items', a.id) }"
                >
                  <input
                    :id="`auto-name-${a.id}`"
                    type="text"
                    maxlength="60"
                    class="name-input"
                    :value="a.name"
                    :aria-label="UI.pricing.colName"
                    :aria-invalid="errors[`auto_items:${a.id}`] ? 'true' : undefined"
                    :aria-describedby="errors[`auto_items:${a.id}`] ? `err-auto-${a.id}` : undefined"
                    :disabled="store.readonly"
                    @change="onName('auto_items', a, $event)"
                  >
                  <span
                    v-if="errors[`auto_items:${a.id}`]"
                    :id="`err-auto-${a.id}`"
                    class="field-error"
                  >{{ errors[`auto_items:${a.id}`] }}</span>
                  <span
                    v-if="nameChanged('auto_items', a.id)"
                    class="sr-only"
                  >{{ UI.pricing.changedSr }}</span>
                  <button
                    :id="`auto-expand-${a.id}`"
                    type="button"
                    class="secondary expand"
                    :aria-expanded="open[a.id] ? 'true' : 'false'"
                    :aria-controls="`auto-expand-${a.id}-row`"
                    :aria-label="UI.pricing.moreLabel(a.name)"
                    @click="toggleOpen(a.id)"
                  >
                    {{ UI.pricing.moreFields }}
                  </button>
                </th>
                <td v-if="!narrow">
                  <RuleCell
                    kind="auto_items"
                    :row="a"
                    field="rule"
                    :changes="changesOf('auto_items', a.id)"
                  />
                </td>
                <td class="num">
                  <RuleCell
                    kind="auto_items"
                    :row="a"
                    field="price"
                    :changes="changesOf('auto_items', a.id)"
                  />
                </td>
                <template v-if="!narrow">
                  <td class="num">
                    <RuleCell
                      kind="auto_items"
                      :row="a"
                      field="cost"
                      :changes="changesOf('auto_items', a.id)"
                    />
                  </td>
                  <td :class="{ changed: whenChanged('auto_items', a.id) }">
                    {{ condSummary(a.when) }}
                    <span
                      v-if="whenChanged('auto_items', a.id)"
                      class="sr-only"
                    >{{ UI.pricing.changedSr }}</span>
                  </td>
                  <td>
                    <RuleCell
                      kind="auto_items"
                      :row="a"
                      field="hidden"
                      :changes="changesOf('auto_items', a.id)"
                    />
                  </td>
                  <td>
                    <RuleCell
                      kind="auto_items"
                      :row="a"
                      field="order"
                      :changes="changesOf('auto_items', a.id)"
                    />
                  </td>
                  <td>
                    <RuleCell
                      kind="auto_items"
                      :row="a"
                      field="status"
                      :changes="changesOf('auto_items', a.id)"
                    />
                  </td>
                  <td>
                    <RuleCell
                      kind="auto_items"
                      :row="a"
                      field="delete"
                      :changes="changesOf('auto_items', a.id)"
                    />
                  </td>
                </template>
              </tr>

              <tr
                v-if="open[a.id]"
                :id="`auto-expand-${a.id}-row`"
                class="expand-row"
              >
                <td :colspan="autoColCount">
                  <div
                    v-if="narrow"
                    class="narrow-fields"
                  >
                    <div
                      v-for="f in AUTO_EXTRA"
                      :key="f"
                      class="narrow-field"
                    >
                      <span
                        v-if="f !== 'delete'"
                        class="field-name"
                      >{{ fieldLabel(f) }}</span>
                      <RuleCell
                        kind="auto_items"
                        :row="a"
                        :field="f"
                        :changes="changesOf('auto_items', a.id)"
                      />
                    </div>
                  </div>
                  <div
                    class="cond-wrap"
                    :class="{ changed: whenChanged('auto_items', a.id) }"
                  >
                    <CondEditor
                      :model-value="a.when"
                      :allow-subtotal="false"
                      :options="condOptions"
                      :label="a.name"
                      :disabled="store.readonly"
                      @commit="(w) => save('auto_items', a.id, { when: w })"
                    />
                    <span
                      v-if="whenChanged('auto_items', a.id)"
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
        id="auto-add"
        type="button"
        class="secondary add"
        :disabled="store.readonly"
        @click="addAuto"
      >
        {{ UI.pricing.addAuto }}
      </button>
    </section>
  </div>
</template>
