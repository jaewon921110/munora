import { createMemoryHistory } from 'vue-router'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { captureAuthRedirectError, takeAuthRedirectMessage } from './lib/authRedirect'
import { createAppRouter } from './router'

const h = vi.hoisted(() => ({
  auth: {
    getSession: vi.fn(),
    onAuthStateChange: vi.fn(),
  },
  maybeSingle: vi.fn(),
}))

vi.mock('./lib/supabase', () => ({
  supabase: {
    auth: h.auth,
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: h.maybeSingle }) }) }),
  },
}))

// 화면 컴포넌트는 가드만 시험하므로 변환하지 않는다
vi.mock('./pages/HomePage.vue', () => ({ default: {} }))
vi.mock('./pages/LoginPage.vue', () => ({ default: {} }))
vi.mock('./pages/InviteAcceptPage.vue', () => ({ default: {} }))
vi.mock('./pages/NoMembershipPage.vue', () => ({ default: {} }))
vi.mock('./pages/MembersPage.vue', () => ({ default: {} }))
vi.mock('./pages/PricingPage.vue', () => ({ default: {} }))

const SESSION = { user: { id: 'u1', email: 'member@example.com' } }

async function visit(path: string, session: unknown, membership: unknown): Promise<string> {
  h.auth.getSession.mockResolvedValue({ data: { session }, error: null })
  h.maybeSingle.mockResolvedValue({ data: membership, error: null })
  const router = createAppRouter(createMemoryHistory())
  await router.push(path)
  return router.currentRoute.value.fullPath
}

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  h.auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } })
})

describe('라우트 가드', () => {
  it('비로그인 / 는 /login으로 보낸다', async () => {
    expect(await visit('/', null, null)).toBe('/login')
  })

  it('로그인했지만 멤버십이 없으면 / 는 /no-membership으로 보낸다', async () => {
    expect(await visit('/', SESSION, null)).toBe('/no-membership')
  })

  it('로그인하고 멤버십이 있으면 / 를 그대로 연다', async () => {
    const membership = { role: 'owner', tenant_id: 't1', tenants: { name: '샘플 업체' } }
    expect(await visit('/', SESSION, membership)).toBe('/')
  })

  it('멤버십 조회가 실패하면(loadError) / 는 소속 없음 화면으로 보낸다', async () => {
    h.auth.getSession.mockResolvedValue({ data: { session: SESSION }, error: null })
    h.maybeSingle.mockResolvedValue({ data: null, error: { message: 'boom', code: '' } })
    const router = createAppRouter(createMemoryHistory())
    await router.push('/')
    expect(router.currentRoute.value.fullPath).toBe('/no-membership')
  })

  it('비로그인은 /no-membership에 들어갈 수 없다', async () => {
    expect(await visit('/no-membership', null, null)).toBe('/login')
  })

  it('로그인 상태로 /login에 가면 /로 보낸다', async () => {
    const membership = { role: 'staff', tenant_id: 't1', tenants: { name: '샘플 업체' } }
    expect(await visit('/login', SESSION, membership)).toBe('/')
  })

  it('초대 화면은 로그인 여부와 상관없이 연다', async () => {
    expect(await visit('/invite/abc', null, null)).toBe('/invite/abc')
  })

  it('members 권한이 없으면 /members는 /로 보낸다', async () => {
    const membership = { role: 'staff', tenant_id: 't1', tenants: { name: '샘플 업체' } }
    expect(await visit('/members', SESSION, membership)).toBe('/')
  })

  it('members 권한이 있으면 /members를 연다', async () => {
    const membership = { role: 'owner', tenant_id: 't1', perms: {}, perm_sets: null, tenants: { name: '샘플 업체', status: 'active' } }
    expect(await visit('/members', SESSION, membership)).toBe('/members')
  })

  it('비로그인 /members는 /login으로 보낸다', async () => {
    expect(await visit('/members', null, null)).toBe('/login')
  })

  it('settings와 cost가 있으면 /settings/pricing을 연다', async () => {
    expect(await visit('/settings/pricing', SESSION, { role: 'admin', tenant_id: 't1', perms: {}, perm_sets: null, tenants: { name: 'A', status: 'active' } })).toBe('/settings/pricing')
  })

  it('settings만 있고 cost가 없으면 /settings/pricing은 /로 보낸다', async () => {
    expect(await visit('/settings/pricing', SESSION, { role: 'staff', tenant_id: 't1', perms: { settings: true, cost: false }, perm_sets: null, tenants: { name: 'A', status: 'active' } })).toBe('/')
  })

  it('상담사(cost만 있음)는 /settings/pricing을 /로 보낸다', async () => {
    expect(await visit('/settings/pricing', SESSION, { role: 'counselor', tenant_id: 't1', perms: {}, perm_sets: null, tenants: { name: 'A', status: 'active' } })).toBe('/')
  })

  it('비로그인 /settings/pricing은 /login으로 보낸다', async () => {
    expect(await visit('/settings/pricing', null, null)).toBe('/login')
  })

  it('없는 경로는 /로 보낸다', async () => {
    const membership = { role: 'staff', tenant_id: 't1', tenants: { name: '샘플 업체' } }
    expect(await visit('/nope/x', SESSION, membership)).toBe('/')
  })
})

describe('인증 링크 오류 안내', () => {
  function capture(): void {
    vi.stubGlobal('location', { hash: '#error=access_denied&error_code=otp_expired', pathname: '/', search: '' })
    vi.stubGlobal('history', { state: null, replaceState: vi.fn() })
    captureAuthRedirectError()
    vi.unstubAllGlobals()
  }

  it('로그인 화면이 아닌 곳에 도착하면 안내를 버린다(나중에 엉뚱하게 뜨지 않게)', async () => {
    capture()
    const membership = { role: 'owner', tenant_id: 't1', tenants: { name: '샘플 업체' } }
    expect(await visit('/', SESSION, membership)).toBe('/')
    expect(takeAuthRedirectMessage()).toBe('')
  })

  it('로그인 화면으로 가면 안내를 남겨 둔다', async () => {
    capture()
    expect(await visit('/', null, null)).toBe('/login')
    expect(takeAuthRedirectMessage()).not.toBe('')
  })
})
