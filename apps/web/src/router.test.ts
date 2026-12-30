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
  profileMaybeSingle: vi.fn(),
}))

// 표 이름에 따라 memberships와 profiles 응답을 나눈다
vi.mock('./lib/supabase', () => ({
  supabase: {
    auth: h.auth,
    from: (table: string) => ({
      select: () => ({ eq: () => ({ maybeSingle: table === 'profiles' ? h.profileMaybeSingle : h.maybeSingle }) }),
    }),
  },
}))

// 화면 컴포넌트는 가드만 시험하므로 변환하지 않는다
vi.mock('./pages/LegalPage.vue', () => ({ default: {} }))
vi.mock('./pages/HomePage.vue', () => ({ default: {} }))
vi.mock('./pages/LoginPage.vue', () => ({ default: {} }))
vi.mock('./pages/InviteAcceptPage.vue', () => ({ default: {} }))
vi.mock('./pages/NoMembershipPage.vue', () => ({ default: {} }))
vi.mock('./pages/MembersPage.vue', () => ({ default: {} }))
vi.mock('./pages/PricingPage.vue', () => ({ default: {} }))
vi.mock('./pages/ProfilePage.vue', () => ({ default: {} }))
vi.mock('./pages/ConsultsPage.vue', () => ({ default: {} }))
vi.mock('./pages/ConsultPage.vue', () => ({ default: {} }))
vi.mock('./pages/QuotePage.vue', () => ({ default: {} }))
vi.mock('./pages/SignedQuotePage.vue', () => ({ default: {} }))
vi.mock('./pages/QuoteSignPage.vue', () => ({ default: {} }))
vi.mock('./pages/CompanyPage.vue', () => ({ default: {} }))
vi.mock('./pages/ApprovePage.vue', () => ({ default: {} }))
vi.mock('./pages/VendorsPage.vue', () => ({ default: {} }))
vi.mock('./pages/VendorPage.vue', () => ({ default: {} }))
vi.mock('./pages/SettlementPage.vue', () => ({ default: {} }))

const SESSION = { user: { id: 'u1', email: 'member@example.com' } }

// displayName이 빈 값이면 이름 관문에 걸린다. 기본은 이름이 있는 행이다.
async function visit(path: string, session: unknown, membership: unknown, displayName: string | null = '김영업'): Promise<string> {
  h.auth.getSession.mockResolvedValue({ data: { session }, error: null })
  h.maybeSingle.mockResolvedValue({ data: membership, error: null })
  h.profileMaybeSingle.mockResolvedValue({ data: { display_name: displayName }, error: null })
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

describe('상담·견적·내 이름 경로', () => {
  const OWNER = { role: 'owner', tenant_id: 't1', perms: {}, perm_sets: null, tenants: { name: '샘플 업체', status: 'active' } }
  const COUNSELOR = { role: 'counselor', tenant_id: 't1', perms: {}, perm_sets: null, tenants: { name: '샘플 업체', status: 'active' } }

  it.each(['/consults', '/consults/c1', '/quotes/q1', '/settings/company', '/profile'])('사장은 %s를 그대로 연다', async (path) => {
    expect(await visit(path, SESSION, OWNER)).toBe(path)
  })

  it('비로그인은 새 경로에서 /login으로 보낸다', async () => {
    expect(await visit('/consults', null, null)).toBe('/login')
    expect(await visit('/quotes/q1', null, null)).toBe('/login')
    expect(await visit('/settings/company', null, null)).toBe('/login')
  })

  it('멤버십이 없으면 새 경로는 /no-membership으로 보낸다', async () => {
    expect(await visit('/consults', SESSION, null)).toBe('/no-membership')
  })

  it('상담사의 /settings/company는 /로 보낸다', async () => {
    expect(await visit('/settings/company', SESSION, COUNSELOR)).toBe('/')
  })

  it.each(['/', '/consults', '/members', '/settings/pricing'])('이름이 비었으면 %s는 /profile로 보낸다', async (path) => {
    expect(await visit(path, SESSION, OWNER, null)).toBe('/profile')
  })

  it.each(['/consults/c1', '/quotes/q1', '/settings/company'])('이름이 비었으면 %s도 /profile로 보낸다', async (path) => {
    expect(await visit(path, SESSION, OWNER, null)).toBe('/profile')
  })

  it('이름이 있으면 /를 그대로 연다', async () => {
    expect(await visit('/', SESSION, OWNER, '김영업')).toBe('/')
  })

  it('이름이 비어도 /profile은 연다', async () => {
    expect(await visit('/profile', SESSION, OWNER, null)).toBe('/profile')
  })

describe('서명본 경로', () => {
  const STAFF_NO_SIGN = { role: 'staff', tenant_id: 't1', perms: { sign: false }, perm_sets: null, tenants: { name: '샘플 업체', status: 'active' } }

  it('서명본은 sign 권한 없이도 연다', async () => {
    expect(await visit('/quotes/q1/signed', SESSION, STAFF_NO_SIGN)).toBe('/quotes/q1/signed')
  })

  it('이름이 없으면 서명본도 /profile로 보낸다', async () => {
    const OWNER = { role: 'owner', tenant_id: 't1', perms: {}, perm_sets: null, tenants: { name: '샘플 업체', status: 'active' } }
    expect(await visit('/quotes/q1/signed', SESSION, OWNER, null)).toBe('/profile')
  })

  it('로그인하지 않으면 /login', async () => {
    expect(await visit('/quotes/q1/signed', null, null)).toBe('/login')
  })
})

describe('서명 화면 경로', () => {
  const OWNER = { role: 'owner', tenant_id: 't1', perms: {}, perm_sets: null, tenants: { name: '샘플 업체', status: 'active' } }
  const STAFF_NO_SIGN = { role: 'staff', tenant_id: 't1', perms: { sign: false }, perm_sets: null, tenants: { name: '샘플 업체', status: 'active' } }

  it('서명 권한이 없으면 서명 화면 대신 견적으로 보낸다', async () => {
    expect(await visit('/quotes/q1/sign', SESSION, STAFF_NO_SIGN)).toBe('/quotes/q1?customer=1')
  })

  it('이름이 없으면 서명 화면도 /profile로 보낸다', async () => {
    expect(await visit('/quotes/q1/sign', SESSION, OWNER, null)).toBe('/profile')
  })

  it('로그인하지 않으면 /login', async () => {
    expect(await visit('/quotes/q1/sign', null, null)).toBe('/login')
  })

  it('서명 권한이 있으면 서명 화면을 연다', async () => {
    expect(await visit('/quotes/q1/sign', SESSION, OWNER)).toBe('/quotes/q1/sign')
  })
})
  it('이름이 비어도 /no-membership은 가드에 걸리지 않는다(멤버십 없음)', async () => {
    expect(await visit('/no-membership', SESSION, null, null)).toBe('/no-membership')
  })
})

describe('고객 승인 경로', () => {
  const STAFF_NO_NAME = { role: 'staff', tenant_id: 't1', perms: {}, perm_sets: null, tenants: { name: '샘플 업체', status: 'active' } }

  it('로그인 없이 /approve#t를 연다', async () => {
    expect(await visit('/approve#t', null, null)).toBe('/approve#t')
  })

  it('표시 이름이 없는 직원도 /approve#t를 그대로 연다', async () => {
    expect(await visit('/approve#t', SESSION, STAFF_NO_NAME, null)).toBe('/approve#t')
  })

  it('승인 경로는 세션과 구성원 정보를 읽지 않는다', async () => {
    await visit('/approve#t', null, null)
    expect(h.auth.getSession).not.toHaveBeenCalled()
    expect(h.maybeSingle).not.toHaveBeenCalled()
    expect(h.profileMaybeSingle).not.toHaveBeenCalled()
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

describe('거래처 화면 가드', () => {
  const member = (role: string, perms: Record<string, boolean> = {}) => ({ role, perms, tenant_id: 't1', tenants: { name: '샘플 업체' } })

  it.each([
    ['사장', '/vendors', SESSION, member('owner'), '김사장', '/vendors'],
    ['finance를 받은 시공', '/vendors/x', SESSION, member('staff', { finance: true }), '김시공', '/vendors/x'],
    ['상담', '/vendors', SESSION, member('counselor'), '김상담', '/'],
    ['시공', '/vendors/x', SESSION, member('staff'), '김시공', '/'],
    ['로그인 전', '/vendors', null, null, '', '/login'],
    ['표시 이름이 빈 사장', '/vendors/x', SESSION, member('owner'), '', '/profile'],
    ['사장의 정산', '/settlement?month=2026-11', SESSION, member('owner'), '김사장', '/settlement?month=2026-11'],
    ['상담의 정산', '/settlement', SESSION, member('counselor'), '김상담', '/'],
    ['로그인 전 정산', '/settlement', null, null, '', '/login'],
    ['표시 이름이 빈 사장의 정산', '/settlement', SESSION, member('owner'), '', '/profile'],
  ])('%s: %s', async (_who, path, session, membership, name, expected) => {
    expect(await visit(path, session, membership, name)).toBe(expected)
  })
})

describe('화면 코드를 받지 못할 때', () => {
  const fail = () => Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/x.js'))
  const assign = vi.fn()

  async function visit(onLine: boolean, initial: boolean) {
    assign.mockClear()
    vi.stubGlobal('location', { assign })
    vi.stubGlobal('navigator', { onLine })
    const router = createAppRouter(createMemoryHistory())
    router.addRoute({ path: '/broken', component: fail, meta: { title: '' } })
    if (!initial) await router.push('/terms')
    await router.push('/broken?a=1').catch(() => {})
    vi.unstubAllGlobals()
  }

  it('이동 중이면 그 주소를 새로 연다', async () => {
    await visit(true, false)
    expect(assign).toHaveBeenCalledWith('/broken?a=1')
  })

  it('첫 화면이거나 끊겼으면 새로 열지 않는다', async () => {
    await visit(true, true)
    expect(assign).not.toHaveBeenCalled()
    await visit(false, false)
    expect(assign).not.toHaveBeenCalled()
  })
})

vi.mock('./pages/SchedulePage.vue', () => ({ default: {} }))

describe('일정 화면 가드', () => {
  it('비로그인은 /schedule에서 /login으로 보낸다', async () => {
    expect(await visit('/schedule', null, null)).toBe('/login')
  })

  it('멤버십이 없으면 /schedule은 /no-membership으로 보낸다', async () => {
    expect(await visit('/schedule', SESSION, null)).toBe('/no-membership')
  })
})
