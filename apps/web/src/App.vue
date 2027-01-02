<script setup lang="ts">
import { computed, onUnmounted, watch } from 'vue'
import { RouterView, useRoute, useRouter } from 'vue-router'
import TabBar from './components/TabBar.vue'
import { isNavigatorOffline, offline, reportNetwork, within } from './lib/connection'
import { flushNotices, retryPush, startPush } from './lib/push'
import { UI } from './messages'
import { useDrafts } from './stores/drafts'
import { useQuoteCosts } from './stores/quoteCosts'
import { useQuoteEditor } from './stores/quoteEditor'
import { useSession } from './stores/session'

// 다른 탭 로그아웃이나 세션 만료로 사용자가 사라지면 보호된 화면에서 로그인으로 보낸다
const session = useSession()
const route = useRoute()
const router = useRouter()

watch(
  () => session.user,
  (user) => {
    if (user === null && route.meta.requiresAuth) void router.replace('/login')
  },
)

// 업체에 들어오면 이 기기를 일정 알림에 등록한다(앱에서만)
watch(
  () => session.membership?.tenantId,
  (tenant) => {
    if (tenant !== undefined) void startPush(() => void router.push('/schedule')).catch(() => {})
  },
  { immediate: true },
)

// 끊긴 채 켜서 로그인 화면에 있다가 연결이 돌아와 세션이 살아나면 첫 화면으로 간다
watch(
  () => session.membership,
  (membership) => {
    if (membership !== null && route.name === 'login') void router.replace('/')
  },
)

// 하단 메뉴는 업무 화면에만 둔다. 견적·서명 화면은 자체 하단 띠가 있다.
const TAB_ROUTES = ['home', 'consults', 'consult', 'schedule', 'more', 'members', 'pricing', 'company', 'profile', 'vendors', 'vendor', 'settlement', 'cases']
const tabs = computed(() => (session.membership?.displayName ?? '') !== '' && TAB_ROUTES.includes(String(route.name)))

// 올리지 못한 견적 초안은 로그인 직후, 연결이 돌아올 때, 15초마다 올린다
const editor = useQuoteEditor()
const drafts = useDrafts()
const costs = useQuoteCosts()
watch(
  () => session.membership?.tenantId,
  (tenant) => {
    if (tenant === undefined) return
    // 지난번에 못 보낸 일정 알림이 있으면 보낸다
    flushNotices()
    void editor.syncDrafts()
    // 끊긴 뒤에도 화면을 옮길 수 있게 상담·견적 화면 코드를 미리 받아 둔다
    void import('./pages/ConsultPage.vue')
    void import('./pages/QuotePage.vue')
  },
  { immediate: true },
)

// 끊겼다 돌아오면 소속과 권한을 다시 읽는다(원가는 확인한 뒤에만 보이고 보낸다)
async function confirm(): Promise<void> {
  if (session.membership === null || isNavigatorOffline()) return
  if (!session.confirmed || offline.value) await within(session.refresh()).catch(reportNetwork)
}
async function retry(): Promise<void> {
  if (session.membership === null || isNavigatorOffline()) return
  await confirm()
  // 초안을 못 쓰는 기기에서도 화면 견적의 저장 실패는 다시 보낸다
  if (drafts.list.length > 0 || costs.hasPending || editor.state === 'error') await editor.syncDrafts()
}
// 못 끝낸 알림 등록·해제(로그아웃한 뒤에도)와 남은 일정 알림
const wake = () => {
  if (isNavigatorOffline()) return
  void retryPush()
  if (session.membership !== null) flushNotices()
}
const onOnline = () => {
  wake()
  void confirm().then(() => editor.syncDrafts())
}
const onVisible = () => {
  if (document.visibilityState === 'visible') wake()
}
window.addEventListener('online', onOnline)
document.addEventListener('visibilitychange', onVisible)
const timer = setInterval(() => void retry(), 15_000)
onUnmounted(() => {
  window.removeEventListener('online', onOnline)
  document.removeEventListener('visibilitychange', onVisible)
  clearInterval(timer)
})
</script>

<template>
  <div :class="{ 'with-tabs': tabs }">
    <!-- 첫 화면이 정해지기 전(끊긴 채 켜면 몇 초 걸린다)에는 빈 화면 대신 알린다 -->
    <p
      v-if="route.matched.length === 0"
      role="status"
      class="booting"
    >
      {{ UI.common.loading }}
    </p>
    <RouterView />
  </div>
  <TabBar v-if="tabs" />
</template>

<style>
/* 따뜻하고 친근하고 쉽게: 화면 색은 여기서만 정한다(캔버스·견적서 문서는 제외) */
:root {
  --bg: #fdf3e4;
  --card: #fffaf2;
  --ink: #3d2a1e;
  --mut: #7a5f4a;
  --line: #f3e0c8;
  --edge: #a87f60;
  accent-color: var(--main);
  --main: #b04822;
  --main-hover: #983e1a;
  --soft: #ffe6d3;
  --wash: #faead6;
  --ok: #2f6b45;
  --ok-soft: #e3f1e6;
  --warn: #8a5a00;
  --warn-soft: #fdf0cf;
  --bad: #b42318;
  --bad-soft: #fef3f2;
  --title-font: "Jua", "Apple SD Gothic Neo", "Malgun Gothic", system-ui, sans-serif;
}

h1,
h2,
.title-font {
  font-family: var(--title-font);
  font-weight: 400;
}

a {
  color: var(--main);
}

/* 앱은 키보드가 화면 높이를 줄인다. 입력하는 동안에는 아래 메뉴와 합계 띠의 버튼을 감춰 입력할 자리를 남긴다 */
@media (pointer: coarse) and (max-height: 600px) {
  body:has(input:focus, textarea:focus) .tabs,
  body:has(input:focus, textarea:focus) .total-bar .strip > button:not(.summary) {
    display: none;
  }
}

/* 하단 메뉴가 있는 화면은 마지막 내용이 가려지지 않게 비운다 */
.with-tabs {
  padding-bottom: calc(96px + env(safe-area-inset-bottom));
}

/* 고정된 상단 바 아래로 앵커·포커스 대상이 가려지지 않게 한다 */
html {
  scroll-padding-top: 72px;
}

body {
  margin: 0;
  font-family: "Apple SD Gothic Neo", "Malgun Gothic", system-ui, sans-serif;
  line-height: 1.5;
  word-break: keep-all;
  color: var(--ink);
  background: var(--bg);
}

:focus-visible {
  outline: 2px solid var(--main);
  outline-offset: 2px;
}

/* 화면이 바뀔 때 화면낭독기를 위해 제목으로 옮기는 초점은 테두리를 그리지 않는다(누를 수 없는 요소다) */
/* 화면이 따로 정하지 않은 제목 크기. 화면·카드의 규칙이 더 구체적이라 그쪽이 이긴다 */
main h1 {
  font-size: 27px;
  line-height: 1.3;
}

main h1:focus-visible {
  outline: none;
}

.screen {
  min-height: 100dvh;
  box-sizing: border-box;
  padding: 24px 16px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 20px;
}

.booting {
  margin: 0;
  padding: 40vh 16px;
  text-align: center;
  color: var(--mut);
}

.logo {
  display: block;
  width: 180px;
  height: auto;
}

/* 업무 화면 공통 틀(상담·견적·업체 정보). 인증 화면은 .screen·.card를 쓴다. 업체 정보는 scoped로 560px 줄을 유지한다. */
.quote-page {
  max-width: 1200px;
  margin: 0 auto;
  padding: 0 16px 48px;
}

@media (min-width: 768px) {
  .quote-page {
    padding: 0 24px 48px;
  }
}

.quote-page > .card {
  margin-inline: auto;
}

.card {
  box-sizing: border-box;
  width: 100%;
  max-width: 380px;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 24px;
  padding: 24px;
  overflow: hidden;
  position: relative;
}

.card h1 {
  margin: 0 0 12px;
  font-size: 1.375rem;
}

.card p {
  margin: 0 0 12px;
  color: var(--mut);
}

.card p:empty {
  display: none;
}
.sub-link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
}

.agree,
.check-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  margin-bottom: 8px;
}

.agree input,
.check-row input {
  width: 20px;
  height: 20px;
  flex: none;
}

.hint {
  margin: 0 0 16px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 16px;
}

.field label {
  font-weight: 600;
}

.field input,
.field select {
  box-sizing: border-box;
  min-height: 44px;
  padding: 0 12px;
  font-size: 16px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
}

/* 비활성 입력·선택도 버튼과 같은 비활성 모양을 쓴다 */
.field input:disabled,
.field select:disabled,
.row-actions select:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.button-link {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
  color: var(--ink);
  font-weight: 600;
  text-decoration: none;
}

.list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.list > .row + .row {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--line);
}

.row-main {
  min-width: 0;
  flex: 1 1 160px;
}

.row-title,
.row-sub {
  margin: 0;
  overflow-wrap: anywhere;
}

.row-title {
  color: var(--ink);
  font-weight: 600;
}

.row-sub {
  font-size: 0.875rem;
}

.row-role {
  color: var(--mut);
}

.row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.row-actions select {
  box-sizing: border-box;
  min-height: 44px;
  padding: 0 8px;
  font: inherit;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
  color: var(--ink);
}

.row button {
  width: auto;
  min-width: 72px;
  margin-top: 0;
}

.field-hint {
  color: var(--mut);
  font-size: 0.875rem;
}

.alert {
  color: var(--bad);
  background: var(--bad-soft);
  border: 1px solid var(--bad);
  border-radius: 8px;
  padding: 10px 12px;
  font-weight: 600;
}

.alert:empty {
  display: none;
}

.notice {
  color: var(--ink);
}

.segmented {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin-bottom: 16px;
}

.segmented button {
  min-height: 44px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  background: var(--card);
  color: var(--ink);
  font: inherit;
  cursor: pointer;
}

.segmented button[aria-pressed="true"] {
  background: var(--main);
  border-color: var(--main);
  color: #fff;
}

button {
  box-sizing: border-box;
  min-height: 44px;
  width: 100%;
  margin-top: 4px;
  padding: 0 16px;
  border: 1px solid transparent;
  border-radius: 16px;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  transition: transform 120ms ease-out;
}

button:active:not(:disabled) {
  transform: scale(0.97);
}

button:disabled,
button[aria-disabled='true'] {
  opacity: 0.6;
  cursor: not-allowed;
}

.primary {
  background: var(--main);
  color: #fff;
}

/* 확인·알림 창(lib/ask) */
.ask-dialog {
  box-sizing: border-box;
  width: min(360px, calc(100% - 48px));
  margin: auto;
  padding: 24px 20px 20px;
  border: 1px solid var(--edge);
  border-radius: 24px;
  background: var(--card);
  color: var(--ink);
  text-align: center;
  box-shadow: 0 16px 40px rgb(59 43 33 / 0.2);
}

.ask-dialog::backdrop {
  background: rgb(59 43 33 / 0.45);
}

.ask-dialog img {
  width: 44px;
  height: 44px;
}

.ask-dialog p {
  margin: 12px 0 20px;
  font-size: 17px;
  white-space: pre-line;
  overflow-wrap: anywhere;
  text-wrap: balance;
}

.ask-dialog div {
  display: flex;
  gap: 8px;
}

.ask-dialog button {
  flex: 1;
  margin: 0;
}

.secondary {
  background: var(--soft);
  color: var(--ink);
  border-color: transparent;
}

.link {
  background: none;
  width: auto;
  color: var(--main);
  text-decoration: underline;
  text-underline-offset: 3px;
}

@media (hover: hover) and (pointer: fine) {
  .primary:hover:not(:disabled) {
    background: var(--main-hover);
  }

  .secondary:hover:not(:disabled) {
    background: #ffd9bf;
  }
}

@media (prefers-reduced-motion: reduce) {
  button {
    transition: none;
  }

  button:active:not(:disabled) {
    transform: none;
  }
}

/* 입력 칸은 화면에서만 숨기고 키보드로는 닿게 둔다. 포커스 링은 감싼 칸이 그린다. */
.pick {
  position: relative;
  display: inline-flex;
  flex: 1 1 0;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
  font-weight: 600;
  cursor: pointer;
}

.pick:has(input:focus-visible) {
  outline: 3px solid var(--main);
  outline-offset: 2px;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  opacity: 0;
}
</style>
