<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import AreasTab from '../components/pricing/AreasTab.vue'
import GroupsTab from '../components/pricing/GroupsTab.vue'
import ProductsTab from '../components/pricing/ProductsTab.vue'
import RulesTab from '../components/pricing/RulesTab.vue'
import SettingsTab from '../components/pricing/SettingsTab.vue'
import HomeLink from '../components/HomeLink.vue'
import { ask } from '../lib/ask'
import { UI } from '../messages'
import { usePricing } from '../stores/pricing'
import { useSession } from '../stores/session'

// 가격 설정 화면 틀: 고정 띠(미적용 변경 수와 [적용]), 탭 다섯 개, 낭독용 상태 줄 하나.
// 탭 안의 내용은 각 탭 컴포넌트가 usePricing()으로 직접 가져간다.
type TabKey = 'products' | 'groups' | 'rules' | 'areas' | 'settings'
const TABS: TabKey[] = ['products', 'groups', 'rules', 'areas', 'settings']

const session = useSession()
const store = usePricing()
const tab = ref<TabKey>('products')

const suspended = computed(() => session.membership?.suspended === true)

const barText = computed(() => {
  if (store.loading) return UI.pricing.loading
  return store.pending === null ? UI.pricing.pendingUnknown : UI.pricing.pending(store.pending)
})

// 낭독 줄은 한 곳뿐이다. 불러오는 중이면 그 문구, 아니면 스토어가 정한 결과 문구.
const statusText = computed(() => (store.loading ? UI.pricing.loading : store.announce))

// 0건이거나 읽기 전용이거나 적용 중이면 끈다. 번호를 모르는 경우(null)는 켜 둔다.
const publishOff = computed(() => store.readonly || store.pending === 0 || store.publishing)

async function publish(): Promise<void> {
  if (publishOff.value) return
  const n = store.pending
  const question = n === null ? UI.pricing.confirmPublishUnknown : UI.pricing.confirmPublish(n)
  if (!(await ask(question))) return
  const ok = await store.publish()
  if (!ok) return
  store.say(store.publishedSeq === null ? UI.pricing.publishedNoSeq : UI.pricing.published(store.publishedSeq))
}

// 탭 목록: 로빙 tabindex, 화살표·Home·End로 옮긴다(자동 활성화).
function tabId(key: TabKey): string {
  return `pricing-tab-${key}`
}

function selectTab(key: TabKey, focus: boolean): void {
  tab.value = key
  if (!focus) return
  void nextTick().then(() => document.getElementById(tabId(key))?.focus())
}

function onTabKey(event: KeyboardEvent): void {
  const i = TABS.indexOf(tab.value)
  let next: number | null = null
  if (event.key === 'ArrowRight') next = (i + 1) % TABS.length
  else if (event.key === 'ArrowLeft') next = (i - 1 + TABS.length) % TABS.length
  else if (event.key === 'Home') next = 0
  else if (event.key === 'End') next = TABS.length - 1
  if (next === null) return
  event.preventDefault()
  selectTab(TABS[next], true)
}

// 가격표에는 원가가 있다. 권한이 확인된 온라인일 때만 읽고 그리며, 아니면 메모리에서 버린다.
onMounted(() => {
  if (session.seePricing) void store.load()
})
watch(
  () => session.seePricing,
  (see) => {
    if (see) void store.load()
  },
)
</script>

<template>
  <main class="catalog">
    <HomeLink />
    <h1
      tabindex="-1"
      class="catalog-title"
    >
      {{ UI.pricing.heading }}
    </h1>

    <div class="catalog-bar">
      <p class="bar-text">
        {{ barText }}
      </p>
      <button
        type="button"
        class="primary bar-publish"
        :disabled="publishOff"
        :aria-busy="store.publishing"
        @click="publish"
      >
        {{ store.publishing ? UI.common.processing : UI.pricing.publish }}
      </button>
    </div>

    <div role="alert">
      <p
        v-if="store.loadError"
        class="alert"
      >
        {{ store.loadError }}
      </p>
      <button
        v-if="store.loadError"
        type="button"
        class="secondary"
        :disabled="store.loading"
        @click="store.load()"
      >
        {{ UI.pricing.retryLoad }}
      </button>
      <p
        v-if="store.publishError"
        class="alert"
      >
        {{ store.publishError }}
      </p>
      <p
        v-if="store.alertText"
        class="alert"
      >
        {{ store.alertText }}
      </p>
    </div>

    <p
      v-if="suspended"
      class="notice"
    >
      {{ UI.pricing.suspended }}
    </p>

    <div
      role="status"
      class="status-line"
    >
      {{ statusText }}
    </div>

    <p
      v-if="!session.seePricing"
      class="notice"
    >
      {{ UI.pricing.unconfirmed }}
    </p>

    <div
      v-if="session.seePricing"
      class="catalog-tabs"
      role="tablist"
      :aria-label="UI.pricing.tabGroup"
    >
      <button
        v-for="key in TABS"
        :id="tabId(key)"
        :key="key"
        type="button"
        role="tab"
        :aria-selected="tab === key ? 'true' : 'false'"
        :aria-controls="`pricing-panel-${key}`"
        :tabindex="tab === key ? 0 : -1"
        @click="selectTab(key, false)"
        @keydown="onTabKey"
      >
        {{ UI.pricing.tabs[key] }}
      </button>
    </div>

    <div
      v-for="key in session.seePricing ? TABS : []"
      :id="`pricing-panel-${key}`"
      :key="key"
      role="tabpanel"
      class="tab-panel"
      tabindex="0"
      :aria-labelledby="tabId(key)"
      :hidden="tab !== key"
    >
      <ProductsTab v-if="key === 'products'" />
      <GroupsTab v-if="key === 'groups'" />
      <RulesTab v-if="key === 'rules'" />
      <AreasTab v-if="key === 'areas'" />
      <SettingsTab v-if="key === 'settings'" />
    </div>
  </main>
</template>

<style>
html {
  scroll-padding-top: 72px;
}

.catalog {
  box-sizing: border-box;
  max-width: 1200px;
  margin: 0 auto;
  padding: 0 16px 48px;
}

.catalog-title {
  margin: 0;
  padding: 16px 0 8px;
  font-size: 1.375rem;
}

/* 고정 띠: 스크롤해도 미적용 변경 수와 [적용]이 보인다 */
.catalog-bar {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  box-sizing: border-box;
  min-height: 56px;
  padding: 8px 12px;
  background: var(--card);
  border-bottom: 1px solid var(--line);
}

.bar-text {
  margin: 0;
  font-weight: 600;
}

.bar-publish {
  width: auto;
  min-width: 96px;
  margin-top: 0;
}

.status-line {
  min-height: 1.5em;
  margin: 8px 0;
}

.catalog-tabs {
  display: flex;
  overflow-x: auto;
  margin: 16px 0 0;
  border-bottom: 1px solid var(--line);
}

.catalog-tabs [role="tab"] {
  flex: 0 0 auto;
  width: auto;
  min-height: 44px;
  margin: 0;
  padding: 0 12px;
  border: 0;
  border-bottom: 2px solid transparent;
  border-radius: 0;
  background: none;
  color: var(--mut);
  white-space: nowrap;
}

.catalog-tabs [role="tab"][aria-selected="true"] {
  color: var(--ink);
  border-bottom-color: var(--main);
}

.tab-panel {
  padding-top: 12px;
}

.tab-panel[hidden] {
  display: none;
}

.products-tab .add,
.groups-tab .add,
.rules-tab .add,
.areas-tab .add {
  width: auto;
  margin-top: 16px;
}

/* 설정 탭: 라벨이 있는 입력 목록 */
.settings-form {
  display: grid;
  gap: 12px;
  max-width: 560px;
}

.settings-field {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

.settings-field .field-name {
  min-width: 10em;
}

.settings-control {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.settings-select {
  box-sizing: border-box;
  min-width: 120px;
  min-height: 44px;
  padding: 0 10px;
  font: inherit;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
  color: var(--ink);
}

.settings-select.changed {
  background: var(--soft);
  box-shadow: inset 3px 0 0 var(--main);
}

/* 프로모션 탭: 구역 제목, 표 안의 선택 칸, 조건 편집기 */
.section-title {
  margin: 16px 0 8px;
  font-size: 1.125rem;
}

.rules-section + .rules-section {
  margin-top: 24px;
}

.catalog-table select,
.cond-editor select,
.cond-editor input[type="text"] {
  box-sizing: border-box;
  min-width: 120px;
  min-height: 44px;
  padding: 0 10px;
  font: inherit;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
  color: var(--ink);
}

.catalog-table select.changed {
  background: var(--soft);
  box-shadow: inset 3px 0 0 var(--main);
}

.rule-pair {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.cond-wrap {
  padding: 4px 0;
  border-radius: 14px;
}

.cond-wrap.changed {
  background: var(--soft);
  box-shadow: inset 3px 0 0 var(--main);
}

.cond-editor {
  margin: 0;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--card);
}

.cond-editor legend {
  padding: 0 4px;
  font-weight: 600;
}

.cond-editor input[type="text"] {
  width: 12em;
}

/* 금액 조건은 단위 '원'이 같은 줄에 남게 좁힌다 */
.cond-editor input[inputmode="numeric"] {
  width: 8em;
}

.cond-editor input[aria-invalid="true"],
.cond-editor select[aria-invalid="true"] {
  border-color: var(--bad);
}

.cond-match label,
.cond-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin: 8px 0;
}

.cond-hint {
  margin: 4px 0;
  color: var(--mut);
}

.cond-editor button {
  width: auto;
  min-width: 44px;
  margin-top: 0;
}

.cond-editor button.add {
  margin-top: 8px;
}

/* 옵션 탭: 그룹 한 덩어리와 그 안의 입력 */
.group-card {
  margin: 0 0 16px;
  padding: 12px;
  border: 1px solid var(--line);
  border-radius: 14px;
}

.group-fields {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 8px 12px;
}

.group-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  border-radius: 14px;
}

.group-field input[type="text"],
.group-field select {
  box-sizing: border-box;
  min-width: 120px;
  min-height: 44px;
  padding: 0 10px;
  font: inherit;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
  color: var(--ink);
}

.group-field input[aria-invalid="true"] {
  border-color: var(--bad);
}

.group-field.changed {
  background: var(--soft);
  box-shadow: inset 3px 0 0 var(--main);
}

.group-check {
  min-width: 80px;
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  border-radius: 14px;
}

.group-check input {
  width: 20px;
  height: 20px;
  margin: 0;
}

.group-check.changed {
  background: var(--soft);
  box-shadow: inset 3px 0 0 var(--main);
}

.group-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.group-actions button {
  width: auto;
  min-width: 44px;
  margin-top: 0;
}

.linked {
  margin: 12px 0;
}

.chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
}

.chip {
  padding: 6px 12px;
  border: 1px solid var(--line);
  border-radius: 999px;
  background: var(--wash);
}

.check-cell {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  border-radius: 14px;
}

.check-cell input {
  width: 44px;
  height: 44px;
  margin: 0;
}

.check-cell.changed {
  background: var(--soft);
  box-shadow: inset 3px 0 0 var(--main);
}

.cost-cell {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
}

.group-card .add {
  width: auto;
  margin-top: 8px;
}

.table-wrap {
  overflow-x: auto;
}

.catalog-table {
  width: 100%;
  border-collapse: collapse;
}

.catalog-table th,
.catalog-table td {
  padding: 8px 6px;
  border-bottom: 1px solid var(--line);
  text-align: left;
  /* 좁은 화면에서 이름 칸이 두 줄이 되어도 이름 칸과 금액 칸이 같은 높이에서 시작한다 */
  vertical-align: top;
}

.catalog-table th[scope="col"] {
  color: var(--mut);
  font-size: 0.875rem;
  font-weight: 600;
  white-space: nowrap;
}

.catalog-table .num {
  text-align: right;
  font-variant-numeric: tabular-nums;
}

.catalog-table th.changed,
.catalog-table td.changed {
  background: var(--soft);
  box-shadow: inset 3px 0 0 var(--main);
}

.catalog-table td > button,
.catalog-table th > button,
.catalog-table .order button,
.link-group button,
.narrow-fields button {
  width: auto;
  min-width: 44px;
  margin-top: 0;
}

.catalog-table .order {
  white-space: nowrap;
}

.catalog-table .order button + button {
  margin-left: 8px;
}

.catalog-table input[type="checkbox"] {
  width: 44px;
  height: 44px;
  margin: 0;
}

.catalog-table input[type="color"] {
  width: 44px;
  height: 44px;
  padding: 2px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
}

.look-cell {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.catalog-table .name-input,
.catalog-table .num-input {
  box-sizing: border-box;
  min-height: 44px;
  padding: 0 10px;
  font: inherit;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
  color: var(--ink);
}

.catalog-table .name-input {
  width: min(100%, 220px);
}

/* 열이 많은 넓은 화면에서만 이름 칸이 찌그러지지 않게 한다(휴대폰은 2열이라 넘친다) */
@media (min-width: 768px) {
  .catalog-table .name-input {
    width: clamp(220px, 30vw, 340px);
    min-width: 12em;
  }
}

/* 열이 다 보이는 폭(ProductsTab의 narrow 기준 밖)에서는 남는 폭을 이름 칸이 쓴다. 고정 폭이면 표가 화면을 넘친다 */
@media (min-width: 1024px) {
  .catalog-table .name-input {
    width: 100%;
  }
}

/* 상품 표(ProductsTab)는 열 10개가 1200px 밑에서 안 들어가 접은 모양을 쓴다 */
@media (min-width: 1024px) and (max-width: 1199px) {
  .catalog-table th:has(> .expand) > .name-input {
    width: clamp(220px, 30vw, 340px);
  }
}

/* 펼친 모양: 단추를 이름 칸 옆에 둔다. 표가 1200px 화면에 들어가게 이름 칸은 12em, 문짝 수 칸은 좁게 */
@media (min-width: 1200px) {
  .catalog-table th:has(> .expand) {
    white-space: nowrap;
  }

  .catalog-table th:has(> .expand) > .name-input {
    width: 12em;
    min-width: 0;
  }

  .catalog-table th:has(> .expand) > .field-error {
    white-space: normal;
  }

  .catalog-table th > .expand {
    margin-left: 8px;
  }

  .catalog-table:has(th > .expand) td .num-input {
    width: 3.5em;
  }
}

/* 태블릿 세로: 이름 칸과 같은 줄의 단추가 붙지 않게 띄운다 */
@media (min-width: 768px) and (max-width: 1199px) {
  .catalog-table th > .name-input ~ * {
    margin-left: 8px;
  }
}

/* 휴대폰: 이름이 잘리지 않게 이름 칸이 한 줄을 다 쓰고 금액은 아래 줄에 둔다 */
@media (max-width: 767px) {
  .catalog-table:has(.name-input),
  .catalog-table:has(.name-input) > :is(thead, tbody) {
    display: block;
  }

  .catalog-table:has(.name-input) > :is(thead, tbody) > tr {
    display: flex;
    flex-wrap: wrap;
    justify-content: space-between;
    border-bottom: 1px solid var(--line);
  }

  .catalog-table:has(.name-input) > :is(thead, tbody) > tr > :is(th, td) {
    border-bottom: 0;
    box-sizing: border-box;
  }

  .catalog-table:has(.name-input) :is(th, td):has(> .name-input) {
    display: flex;
    flex: 1 0 100%;
    flex-wrap: wrap;
    gap: 8px;
    align-items: center;
  }

  .catalog-table:has(.name-input) td.num {
    margin-left: auto;
  }

  .catalog-table:has(.name-input) .expand-row > td {
    flex: 1 0 100%;
  }

  .catalog-table .name-input {
    flex: 1 1 10em;
    min-width: 0;
  }
}

.catalog-table .num-input {
  width: 5.5em;
  text-align: right;
}

.catalog-table .num-input.changed {
  background: var(--soft);
  box-shadow: inset 3px 0 0 var(--main);
}

.catalog-table input:disabled,
.catalog-table button:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

/* 금액 칸: 칸 안에 입력, 칸 밖에 단위 */
.money {
  display: inline-flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 4px;
}

.money input {
  box-sizing: border-box;
  width: 7em;
  min-width: 4em;
  min-height: 44px;
  padding: 0 10px;
  font: inherit;
  text-align: right;
  font-variant-numeric: tabular-nums;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
  color: var(--ink);
}

.money.changed {
  background: var(--soft);
  box-shadow: inset 3px 0 0 var(--main);
  border-radius: 14px;
}

.money input[aria-invalid="true"] {
  border-color: var(--bad);
}

.money-unit {
  color: var(--mut);
}

.field-error {
  display: block;
  width: 100%;
  margin-top: 4px;
  color: var(--bad);
  font-size: 0.875rem;
  font-weight: 600;
}

.estimate {
  margin-left: 6px;
  color: var(--mut);
  font-size: 0.875rem;
}

.save-state {
  color: var(--mut);
  font-size: 0.875rem;
  white-space: nowrap;
}

.save-state.error {
  color: var(--bad);
  font-weight: 600;
}

.expand-row td {
  padding: 12px 8px 16px;
  background: var(--wash);
}

.link-group {
  margin: 0 0 8px;
  padding: 8px 12px;
  border: 1px solid var(--line);
  border-radius: 14px;
}

.link-group legend {
  padding: 0 4px;
  font-weight: 600;
}

.link-item label,
.option-list label,
.narrow-check {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
}

.option-list {
  margin: 0 0 8px 24px;
  padding: 0;
  list-style: none;
}

.narrow-fields {
  display: grid;
  gap: 8px;
  margin-bottom: 12px;
}

.narrow-check.changed {
  background: var(--soft);
  box-shadow: inset 3px 0 0 var(--main);
}

.narrow-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.field-name {
  font-weight: 600;
}

.empty {
  color: var(--mut);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
</style>
