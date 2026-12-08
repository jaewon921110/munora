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
  {
    path: '/invite/:token',
    name: 'invite',
    component: () => import('./pages/InviteAcceptPage.vue'),
    meta: { title: UI.titles.invite },
  },
  {
    path: '/no-membership',
    name: 'no-membership',
    component: () => import('./pages/NoMembershipPage.vue'),
    meta: { title: UI.titles.noMembership, requiresAuth: true },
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
  { path: '/:pathMatch(.*)*', redirect: '/' },
]

export function createAppRouter(history: RouterHistory) {
  const router = createRouter({ history, routes })

  router.beforeEach(async (to) => {
    const session = useSession()
    await session.init()
    const signedIn = session.user !== null
    const hasMembership = session.membership !== null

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
    return true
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
