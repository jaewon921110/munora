<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { ask } from '../../lib/ask'
import { changedFields, optionChanges, unitPatch } from '../../lib/pricing'
import { loadOptionImages } from '../../lib/optionImages'
import { useMedia } from '../../lib/useMedia'
import { UI } from '../../messages'
import { usePricing, type GroupRow, type OptionRow } from '../../stores/pricing'
import { useSession } from '../../stores/session'
import MoneyInput from './MoneyInput.vue'
import OptionCell from './OptionCell.vue'
import OptionImage from './OptionImage.vue'

// 옵션 탭: 그룹마다 한 덩어리(규칙·선택·필수·숨김·순서·삭제, 연결된 상품, 옵션 표).
// 옵션 표는 모든 폭에서 table 하나다. 1024px 미만에서는 이름·판매가만 보이고, 나머지 칸은 펼침 줄에 둔다.
const store = usePricing()

const narrow = useMedia('(max-width: 1023px)')
const tenantId = useSession().membership?.tenantId
// 그림을 못 읽어도 가격 설정은 그대로 쓴다
if (tenantId) loadOptionImages(tenantId).catch(() => {})

const UNITS = ['fixed', 'per_qty', 'per_length', 'percent', 'per_count'] as const
const BASES = ['leaves', 'handle_leaves', 'panes'] as const
const MODES = ['single', 'multi'] as const
// 옵션 표의 나머지 칸(이름·판매가 다음). 좁은 화면에서는 펼침 줄에 같은 칸이 든다.
const EXTRA = ['cost', 'look', 'hidden', 'order', 'status', 'delete'] as const
const EXTRA_LABEL: Record<string, string> = {
  cost: UI.pricing.colCost,
  look: UI.pricing.colLook,
  hidden: UI.pricing.colHidden,
  order: UI.pricing.colOrder,
  status: UI.pricing.colStatus,
}

// 펼친 옵션 행(옵션 id -> 펼침 여부)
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

function optionsOf(groupId: string): OptionRow[] {
  return store.options.filter((o) => o.group_id === groupId)
}

// 이 그룹을 연결한 상품(읽기 전용). 숨긴 상품도 보이고 (숨김)을 붙인다.
function linkedOf(groupId: string) {
  return store.products.filter((p) => store.links.some((l) => l.product_id === p.id && l.group_id === groupId))
}

function unitOf(g: GroupRow): 'won' | 'pct' {
  return g.unit === 'percent' ? 'pct' : 'won'
}

// 최신 적용본과 비교한 고친 칸. 'new'는 적용본에 없는 행이다.
function groupChanges(g: GroupRow): Set<string> | 'new' {
  return changedFields('option_groups', { ...g }, store.published)
}
function optChanges(o: OptionRow): Set<string> | 'new' {
  const groupHidden = store.groups.some((g) => g.id === o.group_id && g.hidden)
  return optionChanges({ ...o }, groupHidden, store.published)
}
function inSet(c: Set<string> | 'new', field: string): boolean {
  return c === 'new' ? field === 'name' : c.has(field)
}
function gChanged(g: GroupRow, field: string): boolean {
  return inSet(groupChanges(g), field)
}
function oChanged(o: OptionRow, field: string): boolean {
  return inSet(optChanges(o), field)
}

function statusOf(kind: 'option_groups' | 'options', id: string): string {
  const s = store.status[`${kind}:${id}`]
  if (s === 'saving') return UI.pricing.saving
  if (s === 'saved') return UI.pricing.saved
  if (s === 'error') return UI.pricing.saveFailed
  return ''
}

function statusClass(kind: 'option_groups' | 'options', id: string): string {
  return store.status[`${kind}:${id}`] === 'error' ? 'save-state error' : 'save-state'
}

// 저장 성공은 화면 전체 상태 줄에 알린다. 실패는 스토어가 알린다.
function done(ok: boolean): boolean {
  if (ok) store.say(UI.pricing.saveDone)
  return ok
}

function save(kind: 'option_groups' | 'options', id: string, patch: Record<string, unknown>): Promise<boolean> {
  return store.update(kind, id, patch).then(done)
}

function onName(kind: 'option_groups' | 'options', row: GroupRow | OptionRow, event: Event): void {
  const input = event.target as HTMLInputElement
  const v = input.value.trim()
  const key = `${kind}:${row.id}`
  if (v === '' || [...v].length > 60) {
    setError(key, UI.pricing.nameInvalid)
    return
  }
  setError(key, null)
  if (v === row.name) return
  // 실패하면 저장된 이름으로 되돌린다
  void save(kind, row.id, { name: v }).then((ok) => {
    const rows: { id: string; name: string }[] = kind === 'options' ? store.options : store.groups
    if (!ok) input.value = rows.find((r) => r.id === row.id)?.name ?? row.name
  })
}

// 규칙 종류를 바꿀 때는 단위와 수량 기준을 한 번에 보낸다. 실패하면 select를 저장된 값으로 되돌린다.
async function onUnit(g: GroupRow, event: Event): Promise<void> {
  const sel = event.target as HTMLSelectElement
  const next = sel.value as GroupRow['unit']
  // 앞선 저장과 다시 읽기가 끝난 값을 보고 물어야, 확인한 것과 서버에 보내는 것이 같다
  await store.idle()
  const now = store.groups.find((r) => r.id === g.id)
  if (!now) return
  // 비율 경계(비율 ↔ 그 밖)를 넘으면 옵션 금액의 뜻이 바뀌므로 먼저 묻는다
  const rows = (now.unit === 'percent') !== (next === 'percent') ? optionsOf(g.id) : []
  if (rows.length === 0 || (await ask(UI.pricing.confirmUnitReset(rows.length)))) {
    const patch = unitPatch(next, now.qty_basis)
    if (await store.switchGroupUnit(g.id, patch.unit, patch.qty_basis)) return
  }
  // 충돌이면 다시 읽은 값이 저장돼 있다
  sel.value = store.groups.find((r) => r.id === g.id)?.unit ?? g.unit
}

async function onBasis(g: GroupRow, event: Event): Promise<void> {
  const sel = event.target as HTMLSelectElement
  const ok = await save('option_groups', g.id, { qty_basis: sel.value })
  if (!ok) sel.value = g.qty_basis ?? BASES[0]
}

async function onMode(g: GroupRow, event: Event): Promise<void> {
  const sel = event.target as HTMLSelectElement
  const ok = await save('option_groups', g.id, { select_mode: sel.value })
  if (!ok) sel.value = g.select_mode
}

async function onFlag(g: GroupRow, field: 'required' | 'hidden', event: Event): Promise<void> {
  const input = event.target as HTMLInputElement
  const ok = await save('option_groups', g.id, { [field]: input.checked })
  if (!ok) input.checked = !input.checked
}

// 저장이 실패하면 칸을 다시 그려 저장된 값으로 되돌린다
const rev = ref<Record<string, number>>({})
async function savePrice(o: OptionRow, v: number | null): Promise<void> {
  if (!(await save('options', o.id, { price: v }))) rev.value = { ...rev.value, [o.id]: (rev.value[o.id] ?? 0) + 1 }
}

// 그룹 순서: 같은 버튼에 포커스를 되돌린다
async function moveGroup(g: GroupRow, dir: -1 | 1): Promise<void> {
  const idx = store.groups.findIndex((r) => r.id === g.id)
  if (idx + dir < 0 || idx + dir >= store.groups.length) return
  const ok = await store.move('option_groups', g.id, dir)
  await nextTick()
  if (!ok) return
  document.getElementById(`group-${dir < 0 ? 'up' : 'down'}-${g.id}`)?.focus()
  store.say(UI.pricing.saveDone)
}

function groupAtEnd(idx: number, dir: -1 | 1): boolean {
  return idx + dir < 0 || idx + dir >= store.groups.length
}

// 삭제 뒤 포커스: 다음 그룹, 없으면 이전 그룹, 없으면 옵션 그룹 추가 버튼
async function removeGroup(g: GroupRow): Promise<void> {
  const idx = store.groups.findIndex((r) => r.id === g.id)
  const n = optionsOf(g.id).length
  if (!(await ask(UI.pricing.confirmDelete(g.name) + UI.pricing.groupDeleteExtra(n)))) return
  const ok = await store.remove('option_groups', g.id)
  await nextTick()
  if (!ok) {
    document.getElementById(`group-delete-${g.id}`)?.focus()
    return
  }
  const next = store.groups[idx] ?? store.groups[idx - 1]
  if (next !== undefined) document.getElementById(`group-name-${next.id}`)?.focus()
  else document.getElementById('group-add')?.focus()
  store.say(UI.pricing.saveDone)
}

async function addGroup(): Promise<void> {
  const id = await store.add('option_groups', {
    name: UI.pricing.newGroupName,
    select_mode: 'single',
    required: false,
    unit: 'fixed',
  })
  await nextTick()
  if (id !== null) document.getElementById(`group-name-${id}`)?.focus()
  else document.getElementById('group-add')?.focus()
}

async function addOption(g: GroupRow): Promise<void> {
  const id = await store.add('options', { group_id: g.id, name: UI.pricing.newOptionName, price: 0 })
  await nextTick()
  if (id !== null) document.getElementById(`option-name-${id}`)?.focus()
  else document.getElementById(`group-add-option-${g.id}`)?.focus()
}

// 옵션 행의 나머지 칸 표시: 넓은 화면은 열 머리글, 좁은 화면은 칸 위의 글자
function fieldLabel(f: string): string {
  return EXTRA_LABEL[f] ?? ''
}
</script>

<template>
  <div class="groups-tab">
    <p
      v-if="store.groups.length === 0 && !store.loading && !store.loadError"
      class="empty"
    >
      {{ UI.pricing.emptyGroups }}
    </p>

    <section
      v-for="(g, gi) in store.groups"
      :key="g.id"
      class="group-card"
      :aria-labelledby="`group-name-${g.id}`"
    >
      <div class="group-fields">
        <label
          class="group-field"
          :class="{ changed: gChanged(g, 'name') }"
        >
          <span class="field-name">{{ UI.pricing.colName }}</span>
          <input
            :id="`group-name-${g.id}`"
            type="text"
            maxlength="60"
            :value="g.name"
            :aria-invalid="errors[`option_groups:${g.id}`] ? 'true' : undefined"
            :aria-describedby="errors[`option_groups:${g.id}`] ? `err-group-${g.id}` : undefined"
            :disabled="store.readonly"
            @change="onName('option_groups', g, $event)"
          >
          <span
            v-if="gChanged(g, 'name')"
            class="sr-only"
          >{{ UI.pricing.changedSr }}</span>
        </label>
        <span
          v-if="errors[`option_groups:${g.id}`]"
          :id="`err-group-${g.id}`"
          class="field-error"
        >{{ errors[`option_groups:${g.id}`] }}</span>

        <label
          class="group-field"
          :class="{ changed: gChanged(g, 'unit') }"
        >
          <span class="field-name">{{ UI.pricing.colRule }}</span>
          <select
            :value="g.unit"
            :disabled="store.readonly"
            @change="onUnit(g, $event)"
          >
            <option
              v-for="u in UNITS"
              :key="u"
              :value="u"
            >
              {{ UI.pricing.rules[u] }}
            </option>
          </select>
          <span
            v-if="gChanged(g, 'unit')"
            class="sr-only"
          >{{ UI.pricing.changedSr }}</span>
        </label>

        <label
          v-if="g.unit === 'per_qty'"
          class="group-field"
          :class="{ changed: gChanged(g, 'qty_basis') }"
        >
          <span class="field-name">{{ UI.pricing.colBasis }}</span>
          <select
            :value="g.qty_basis ?? BASES[0]"
            :disabled="store.readonly"
            @change="onBasis(g, $event)"
          >
            <option
              v-for="b in BASES"
              :key="b"
              :value="b"
            >
              {{ UI.pricing.basis[b] }}
            </option>
          </select>
          <span
            v-if="gChanged(g, 'qty_basis')"
            class="sr-only"
          >{{ UI.pricing.changedSr }}</span>
        </label>

        <label
          class="group-field"
          :class="{ changed: gChanged(g, 'select_mode') }"
        >
          <span class="field-name">{{ UI.pricing.colMode }}</span>
          <select
            :value="g.select_mode"
            :disabled="store.readonly"
            @change="onMode(g, $event)"
          >
            <option
              v-for="m in MODES"
              :key="m"
              :value="m"
            >
              {{ UI.pricing.modes[m] }}
            </option>
          </select>
          <span
            v-if="gChanged(g, 'select_mode')"
            class="sr-only"
          >{{ UI.pricing.changedSr }}</span>
        </label>

        <label
          class="group-check"
          :class="{ changed: gChanged(g, 'required') }"
        >
          <input
            type="checkbox"
            :checked="g.required"
            :disabled="store.readonly"
            @change="onFlag(g, 'required', $event)"
          >
          {{ UI.pricing.colRequired }}
          <span
            v-if="gChanged(g, 'required')"
            class="sr-only"
          >{{ UI.pricing.changedSr }}</span>
        </label>

        <label
          class="group-check"
          :class="{ changed: gChanged(g, 'hidden') }"
        >
          <input
            type="checkbox"
            :checked="g.hidden"
            :disabled="store.readonly"
            @change="onFlag(g, 'hidden', $event)"
          >
          {{ UI.pricing.colHidden }}
          <span
            v-if="gChanged(g, 'hidden')"
            class="sr-only"
          >{{ UI.pricing.changedSr }}</span>
        </label>

        <div class="group-actions">
          <span
            :class="statusClass('option_groups', g.id)"
            aria-hidden="true"
          >{{ statusOf('option_groups', g.id) }}</span>
          <button
            :id="`group-up-${g.id}`"
            type="button"
            class="secondary"
            :aria-label="UI.pricing.moveUpLabel(g.name)"
            :aria-disabled="groupAtEnd(gi, -1) || store.readonly ? 'true' : undefined"
            :disabled="store.readonly"
            @click="groupAtEnd(gi, -1) ? undefined : moveGroup(g, -1)"
          >
            {{ UI.pricing.moveUp }}
          </button>
          <button
            :id="`group-down-${g.id}`"
            type="button"
            class="secondary"
            :aria-label="UI.pricing.moveDownLabel(g.name)"
            :aria-disabled="groupAtEnd(gi, 1) || store.readonly ? 'true' : undefined"
            :disabled="store.readonly"
            @click="groupAtEnd(gi, 1) ? undefined : moveGroup(g, 1)"
          >
            {{ UI.pricing.moveDown }}
          </button>
          <button
            :id="`group-delete-${g.id}`"
            type="button"
            class="secondary"
            :aria-label="`${g.name} ${UI.pricing.deleteRow}`"
            :disabled="store.readonly"
            @click="removeGroup(g)"
          >
            {{ UI.pricing.deleteRow }}
          </button>
        </div>
      </div>

      <div class="linked">
        <span class="field-name">{{ UI.pricing.linkedProducts }}</span>
        <ul
          v-if="linkedOf(g.id).length > 0"
          class="chips"
        >
          <li
            v-for="p in linkedOf(g.id)"
            :key="p.id"
            class="chip"
          >
            {{ p.name }}<span v-if="p.hidden"> {{ UI.pricing.hiddenSuffix }}</span>
          </li>
        </ul>
        <p
          v-else
          class="empty"
        >
          {{ UI.pricing.noLinkedProducts }}
        </p>
      </div>

      <div
        v-if="optionsOf(g.id).length > 0"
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
                  {{ UI.pricing.colLook }}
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
              v-for="o in optionsOf(g.id)"
              :key="o.id"
            >
              <tr>
                <th
                  scope="row"
                  :class="{ changed: oChanged(o, 'name') }"
                >
                  <input
                    :id="`option-name-${o.id}`"
                    type="text"
                    maxlength="60"
                    class="name-input"
                    :value="o.name"
                    :aria-label="UI.pricing.colName"
                    :aria-invalid="errors[`options:${o.id}`] ? 'true' : undefined"
                    :aria-describedby="errors[`options:${o.id}`] ? `err-option-${o.id}` : undefined"
                    :disabled="store.readonly"
                    @change="onName('options', o, $event)"
                  >
                  <OptionImage
                    :option-id="o.id"
                    :name="o.name"
                    :disabled="store.readonly"
                  />
                  <span
                    v-if="errors[`options:${o.id}`]"
                    :id="`err-option-${o.id}`"
                    class="field-error"
                  >{{ errors[`options:${o.id}`] }}</span>
                  <span
                    v-if="oChanged(o, 'name')"
                    class="sr-only"
                  >{{ UI.pricing.changedSr }}</span>
                  <button
                    v-if="narrow"
                    :id="`option-expand-${o.id}`"
                    type="button"
                    class="secondary expand"
                    :aria-expanded="open[o.id] ? 'true' : 'false'"
                    :aria-controls="`option-expand-${o.id}-row`"
                    :aria-label="UI.pricing.moreLabel(o.name)"
                    @click="toggleOpen(o.id)"
                  >
                    {{ UI.pricing.moreFields }}
                  </button>
                </th>
                <td class="num">
                  <MoneyInput
                    :key="`price-${o.id}-${rev[o.id] ?? 0}`"
                    :model-value="o.price"
                    :label="`${o.name} ${UI.pricing.colPrice}`"
                    :unit="unitOf(g)"
                    :changed="oChanged(o, 'price')"
                    :disabled="store.readonly"
                    @commit="(v) => savePrice(o, v)"
                  />
                </td>
                <template v-if="!narrow">
                  <td
                    v-for="f in EXTRA"
                    :key="f"
                    :class="f === 'cost' ? 'num' : undefined"
                  >
                    <OptionCell
                      :option="o"
                      :group="g"
                      :field="f"
                      :changes="optChanges(o)"
                    />
                  </td>
                </template>
              </tr>

              <tr
                v-if="narrow && open[o.id]"
                :id="`option-expand-${o.id}-row`"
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
                      >{{ fieldLabel(f) }}</span>
                      <OptionCell
                        :option="o"
                        :group="g"
                        :field="f"
                        :changes="optChanges(o)"
                      />
                    </div>
                  </div>
                </td>
              </tr>
            </template>
          </tbody>
        </table>
      </div>
      <p
        v-else
        class="empty"
      >
        {{ UI.pricing.noOptions }}
      </p>
      <button
        :id="`group-add-option-${g.id}`"
        type="button"
        class="secondary add"
        :disabled="store.readonly"
        @click="addOption(g)"
      >
        {{ UI.pricing.addOption }}
      </button>
    </section>

    <button
      id="group-add"
      type="button"
      class="secondary add"
      :disabled="store.readonly"
      @click="addGroup"
    >
      {{ UI.pricing.addGroup }}
    </button>
  </div>
</template>
