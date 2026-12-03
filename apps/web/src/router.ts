import { nextTick } from 'vue'
import { createRouter, type RouterHistory, type RouteRecordRaw } from 'vue-router'
import { useSession } from './stores/session'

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
    meta: { title: '홈 | MUNORA', requiresAuth: true },
  },
  {
    path: '/login',
    name: 'login',
    component: () => import('./pages/LoginPage.vue'),
    meta: { title: '로그인 | MUNORA' },
  },
  {
    path: '/invite/:token',
    name: 'invite',
    component: () => import('./pages/InviteAcceptPage.vue'),
    meta: { title: '초대 수락 | MUNORA' },
  },
  {
    path: '/no-membership',
    name: 'no-membership',
    component: () => import('./pages/NoMembershipPage.vue'),
    meta: { title: '소속 없음 | MUNORA', requiresAuth: true },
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
    return true
  })

  router.afterEach((to, from, failure) => {
    if (failure || typeof document === 'undefined') return
    document.title = to.meta.title
    // 첫 로드는 포커스를 옮기지 않는다. 화면 제목 h1으로 포커스를 옮겨 스크린 리더가 새 화면을 알게 한다.
    if (from.matched.length === 0) return
    void nextTick(() => document.querySelector<HTMLElement>('main h1')?.focus())
  })

  return router
}
