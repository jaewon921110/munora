import { nextTick } from 'vue'
import { createRouter, type RouterHistory, type RouteRecordRaw } from 'vue-router'
import { takeAuthRedirectMessage } from './lib/authRedirect'
import { useSession } from './stores/session'
import { UI } from './messages'

declare module 'vue-router' {
  interface RouteMeta {
    title: string
    requiresAuth?: boolean
  }
}

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'home',
    component: () => import('./pages/HomePage.vue'),
    meta: { title: UI.titles.home, requiresAuth: true },
  },
  {
    path: '/login',
    name: 'login',
    component: () => import('./pages/LoginPage.vue'),
    meta: { title: UI.titles.login },
  },
  { path: '/reset-password', name: 'reset', component: () => import('./pages/ResetPasswordPage.vue'), meta: { title: UI.titles.reset } },
  { path: '/terms', name: 'terms', component: () => import('./pages/LegalPage.vue'), meta: { title: UI.titles.terms } },
  { path: '/privacy', name: 'privacy', component: () => import('./pages/LegalPage.vue'), meta: { title: UI.titles.privacy } },
  {
    path: '/invite/:token',
    name: 'invite',
    component: () => import('./pages/InviteAcceptPage.vue'),
    meta: { title: UI.titles.invite },
  },
  // 고객 승인 화면: 로그인 없이 열린다. 토큰은 해시에만 있다(세션·구성원 조회를 하지 않는다).
  {
    path: '/approve',
    name: 'approve',
    component: () => import('./pages/ApprovePage.vue'),
    meta: { title: UI.titles.approve },
  },
  {
    path: '/no-membership',
    name: 'no-membership',
    component: () => import('./pages/NoMembershipPage.vue'),
    meta: { title: UI.titles.noMembership, requiresAuth: true },
  },
  {
    path: '/more',
    name: 'more',
    component: () => import('./pages/MorePage.vue'),
    meta: { title: UI.titles.more, requiresAuth: true },
  },
  {
    path: '/members',
    name: 'members',
    component: () => import('./pages/MembersPage.vue'),
    meta: { title: UI.titles.members, requiresAuth: true },
  },
  {
    path: '/settings/pricing',
    name: 'pricing',
    component: () => import('./pages/PricingPage.vue'),
    meta: { title: UI.titles.pricing, requiresAuth: true },
  },
  {
    path: '/consults',
    name: 'consults',
    component: () => import('./pages/ConsultsPage.vue'),
    meta: { title: UI.titles.consults, requiresAuth: true },
  },
  {
    path: '/consults/:id',
    name: 'consult',
    component: () => import('./pages/ConsultPage.vue'),
    meta: { title: UI.titles.consult, requiresAuth: true },
  },
  {
    path: '/vendors',
    name: 'vendors',
    component: () => import('./pages/VendorsPage.vue'),
    meta: { title: UI.titles.vendors, requiresAuth: true },
  },
  {
    path: '/vendors/:id',
    name: 'vendor',
    component: () => import('./pages/VendorPage.vue'),
    meta: { title: UI.titles.vendor, requiresAuth: true },
  },
  {
    path: '/settlement',
    name: 'settlement',
    component: () => import('./pages/SettlementPage.vue'),
    meta: { title: UI.titles.settlement, requiresAuth: true },
  },
  {
    path: '/cases',
    name: 'cases',
    component: () => import('./pages/CasesPage.vue'),
    meta: { title: UI.titles.cases, requiresAuth: true },
  },
  {
    path: '/schedule',
    name: 'schedule',
    component: () => import('./pages/SchedulePage.vue'),
    meta: { title: UI.titles.schedule, requiresAuth: true },
  },
  {
    path: '/quotes/:id',
    name: 'quote',
    component: () => import('./pages/QuotePage.vue'),
    meta: { title: UI.titles.quote, requiresAuth: true },
  },
  {
    path: '/quotes/:id/sign',
    name: 'quote-sign',
    component: () => import('./pages/QuoteSignPage.vue'),
    meta: { title: UI.titles.quoteSign, requiresAuth: true },
  },
  {
    path: '/quotes/:id/signed',
    name: 'quote-signed',
    component: () => import('./pages/SignedQuotePage.vue'),
    meta: { title: UI.titles.quoteSigned, requiresAuth: true },
  },
  {
    path: '/settings/company',
    name: 'company',
    component: () => import('./pages/CompanyPage.vue'),
    meta: { title: UI.titles.company, requiresAuth: true },
  },
  {
    path: '/profile',
    name: 'profile',
    component: () => import('./pages/ProfilePage.vue'),
    meta: { title: UI.titles.profile, requiresAuth: true },
  },
  { path: '/:pathMatch(.*)*', redirect: '/' },
]

// 로그인·멤버십이 있어도 표시 이름이 비어 있으면 이 화면들은 /profile로 먼저 보낸다
const NAME_GATED: readonly string[] = ['home', 'members', 'pricing', 'consults', 'consult', 'quote', 'quote-sign', 'quote-signed', 'company', 'vendors', 'vendor', 'settlement', 'schedule', 'more']

// Chrome·Firefox·Safari의 동적 import 실패 문구와 Vite의 CSS 선로딩 실패 문구
const CHUNK_ERROR = /dynamically imported module|Importing a module script failed|Unable to preload CSS/i

export function createAppRouter(history: RouterHistory) {
  const router = createRouter({ history, routes })

  router.beforeEach(async (to) => {
    // 고객 승인 화면은 세션을 기다리지 않는다(로그인·멤버십 조회 없이 바로 연다)
    // 약관·처리방침도 누구나 연다
    if (to.name === 'approve' || to.name === 'terms' || to.name === 'privacy') return true
    const session = useSession()
    await session.init()
    const signedIn = session.user !== null
    const hasMembership = session.membership !== null

    if (hasMembership && session.membership?.displayName === '' && NAME_GATED.includes(String(to.name))) {
      return '/profile'
    }
    if (to.name === 'login') return signedIn ? '/' : true
    if (to.name === 'invite') return true
    if (to.name === 'no-membership') {
      if (!signedIn) return '/login'
      return hasMembership ? '/' : true
    }
    if (to.name === 'home') {
      if (!signedIn) return '/login'
      return hasMembership ? true : '/no-membership'
    }
    if (to.name === 'members') {
      if (!signedIn) return '/login'
      if (!hasMembership) return '/no-membership'
      return session.membership?.canManageMembers === true ? true : '/'
    }
    if (to.name === 'pricing') {
      if (!signedIn) return '/login'
      if (!hasMembership) return '/no-membership'
      return session.membership?.canEditPricing === true ? true : '/'
    }
    if (to.name === 'more' || to.name === 'profile' || to.name === 'consults' || to.name === 'consult' || to.name === 'quote' || to.name === 'quote-signed') {
      if (!signedIn) return '/login'
      return hasMembership ? true : '/no-membership'
    }
    // 서명 권한이 없으면 서명 화면 대신 견적으로 보낸다
    if (to.name === 'quote-sign') {
      if (!signedIn) return '/login'
      if (!hasMembership) return '/no-membership'
      return session.membership?.can.sign === true ? true : { name: 'quote', params: { id: to.params.id }, query: { customer: '1' } }
    }
    if (to.name === 'vendors' || to.name === 'vendor' || to.name === 'settlement') {
      if (!signedIn) return '/login'
      if (!hasMembership) return '/no-membership'
      return session.membership?.can.finance === true ? true : '/'
    }
    if (to.name === 'company') {
      if (!signedIn) return '/login'
      if (!hasMembership) return '/no-membership'
      return session.membership?.can.settings === true ? true : '/'
    }
    return true
  })

  // 배포 뒤 옛 탭은 화면 코드 파일이 없어 이동에 실패한다. 그 주소를 새로 열어 새 버전을 받는다.
  // 첫 화면(from.matched가 빔)에서 실패하면 새로 열어도 같으므로 되풀이하지 않는다. 끊긴 동안에는 지금 화면을 지킨다.
  router.onError((error, to, from) => {
    if (!CHUNK_ERROR.test(String(error)) || from.matched.length === 0 || !navigator.onLine) return
    location.assign(router.resolve(to).href)
  })

  router.afterEach((to, from, failure) => {
    if (failure) return
    // 인증 링크 오류 안내는 로그인 화면에서만 보인다. 다른 화면에 도착하면 버려서 나중에 엉뚱하게 뜨지 않게 한다.
    if (to.name !== 'login') takeAuthRedirectMessage()
    if (typeof document === 'undefined') return
    document.title = to.meta.title
    // 첫 로드는 포커스를 옮기지 않는다. 화면 제목 h1으로 포커스를 옮겨 스크린 리더가 새 화면을 알게 한다.
    if (from.matched.length === 0) return
    void nextTick(() => document.querySelector<HTMLElement>('main h1')?.focus())
  })

  return router
}
