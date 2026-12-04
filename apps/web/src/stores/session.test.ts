import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ERROR, ERROR_MESSAGES, NETWORK_ERROR } from '../messages'

type AuthListener = (event: string, session: unknown) => void

const h = vi.hoisted(() => ({
  auth: {
    getSession: vi.fn(),
    signInWithPassword: vi.fn(),
    signUp: vi.fn(),
    signOut: vi.fn(),
    onAuthStateChange: vi.fn(),
  },
  rpc: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  maybeSingle: vi.fn(),
  listeners: new Set<(event: string, session: unknown) => void>(),
}))

vi.mock('../lib/supabase', () => ({
  supabase: { auth: h.auth, rpc: h.rpc, from: h.from },
}))

import { useSession } from './session'

const SESSION = { user: { id: 'u1', email: 'owner@example.com' } }
const MEMBERSHIP_ROW = { role: 'owner', tenant_id: 't1', tenants: { name: '샘플 업체' } }

// auth-js처럼 등록된 리스너 전부에 이벤트를 보낸다
function emit(event: string, session: unknown): void {
  for (const listener of h.listeners) listener(event, session)
}

// 네트워크 왕복을 흉내 내 매크로태스크 한 번 이상 뒤에 응답한다
function later<T>(value: T, ms = 10): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms))
}

function signedInAs(session: unknown, membership: unknown) {
  h.auth.getSession.mockResolvedValue({ data: { session }, error: null })
  h.maybeSingle.mockResolvedValue({ data: membership, error: null })
}

beforeEach(() => {
  vi.clearAllMocks()
  h.listeners.clear()
  setActivePinia(createPinia())
  h.from.mockReturnValue({ select: h.select })
  h.select.mockReturnValue({ eq: h.eq })
  h.eq.mockReturnValue({ maybeSingle: h.maybeSingle })
  h.auth.onAuthStateChange.mockImplementation((listener: AuthListener) => {
    h.listeners.add(listener)
    return { data: { subscription: { unsubscribe: () => h.listeners.delete(listener) } } }
  })
  h.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
})

describe('useSession', () => {
  it('init()이 세션과 본인 멤버십을 채우고 준비 완료가 된다', async () => {
    signedInAs(SESSION, MEMBERSHIP_ROW)
    const session = useSession()

    await session.init()

    expect(session.ready).toBe(true)
    expect(session.user).toEqual({ id: 'u1', email: 'owner@example.com' })
    expect(session.membership).toEqual({ tenantId: 't1', tenantName: '샘플 업체', role: 'owner' })
    expect(session.loadError).toBeNull()
  })

  it('멤버십 조회는 본인 user_id로 거른다', async () => {
    signedInAs(SESSION, MEMBERSHIP_ROW)
    await useSession().init()

    expect(h.from).toHaveBeenCalledWith('memberships')
    expect(h.select).toHaveBeenCalledWith('role, tenant_id, tenants(name)')
    expect(h.eq).toHaveBeenCalledWith('user_id', 'u1')
  })

  it('멤버십이 없으면 membership은 null이고 오류는 없다', async () => {
    signedInAs(SESSION, null)
    const session = useSession()

    await session.init()

    expect(session.membership).toBeNull()
    expect(session.loadError).toBeNull()
    expect(session.ready).toBe(true)
  })

  it('멤버십 조회가 실패하면 소속 없음이 아니라 loadError로 남는다', async () => {
    h.auth.getSession.mockResolvedValue({ data: { session: SESSION }, error: null })
    h.maybeSingle.mockResolvedValue({ data: null, error: { message: 'boom', code: '' } })
    const session = useSession()

    await session.init()

    expect(session.membership).toBeNull()
    expect(session.loadError).toBe(DEFAULT_ERROR)
    expect(session.ready).toBe(true)
  })

  it('getSession이 오류를 돌려주면 자동 로그아웃이 아니라 loadError로 남는다', async () => {
    h.auth.getSession.mockResolvedValue({
      data: { session: null },
      error: { message: 'boom', code: 'unexpected_failure', status: 500 },
    })
    const session = useSession()

    await session.init()

    expect(session.user).toBeNull()
    expect(session.loadError).toBe(DEFAULT_ERROR)
    expect(session.ready).toBe(true)
  })

  it('init 중 SIGNED_IN이 와도 init이 끝나면 멤버십이 채워져 있다', async () => {
    // auth-js는 저장된 세션을 복구하면서 SIGNED_IN을 먼저 보내고 getSession을 돌려준다
    h.auth.getSession.mockImplementation(async () => {
      emit('SIGNED_IN', SESSION)
      return { data: { session: SESSION }, error: null }
    })
    h.maybeSingle.mockImplementation(() => later({ data: MEMBERSHIP_ROW, error: null }))
    const session = useSession()

    await session.init()

    expect(session.membership).toEqual({ tenantId: 't1', tenantName: '샘플 업체', role: 'owner' })
    expect(session.loadError).toBeNull()
  })

  it('signIn 중 SIGNED_IN이 와도 signIn이 끝나면 멤버십이 채워져 있다', async () => {
    // auth-js는 세션을 저장하면서 SIGNED_IN을 보내고, 그 뒤에 signInWithPassword를 돌려준다
    h.auth.signInWithPassword.mockImplementation(async () => {
      emit('SIGNED_IN', SESSION)
      return { data: { session: SESSION }, error: null }
    })
    h.maybeSingle.mockImplementation(() => later({ data: MEMBERSHIP_ROW, error: null }))
    const session = useSession()
    await session.init()

    await session.signIn('owner@example.com', 'secret1')

    expect(session.membership).toEqual({ tenantId: 't1', tenantName: '샘플 업체', role: 'owner' })
  })

  it('예약된 자동 복구 뒤 SIGNED_OUT이 오면 사용자를 되살리지 않는다', async () => {
    const session = useSession()
    await session.init()

    emit('SIGNED_IN', SESSION)
    emit('SIGNED_OUT', null)
    await later(null, 5)

    expect(session.user).toBeNull()
    expect(session.membership).toBeNull()
  })

  it('acceptInvite는 invite_accept를 부르고 성공 뒤 멤버십을 다시 읽는다', async () => {
    signedInAs(SESSION, null)
    const session = useSession()
    await session.init()
    expect(session.membership).toBeNull()

    h.maybeSingle.mockResolvedValue({ data: MEMBERSHIP_ROW, error: null })
    h.rpc.mockResolvedValue({ data: 't1', error: null })
    await session.acceptInvite('t')

    expect(h.rpc).toHaveBeenCalledWith('invite_accept', { p_token: 't' })
    expect(session.membership).toEqual({ tenantId: 't1', tenantName: '샘플 업체', role: 'owner' })
  })

  it('invite_accept의 원문 오류는 ERROR_MESSAGES 문구로 바뀌어 던져진다', async () => {
    signedInAs(SESSION, null)
    const session = useSession()
    await session.init()
    h.rpc.mockResolvedValue({ data: null, error: { message: 'invalid invite', code: 'P0001' } })

    const error: unknown = await session.acceptInvite('t').catch((e: unknown) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toBe(ERROR_MESSAGES['invalid invite'])
  })

  it('네트워크 실패는 원문 대신 네트워크 안내 문구를 던진다', async () => {
    signedInAs(SESSION, null)
    const session = useSession()
    await session.init()
    h.rpc.mockResolvedValue({ data: null, error: { message: 'TypeError: fetch failed', code: '' } })

    await expect(session.acceptInvite('t')).rejects.toThrow(NETWORK_ERROR)
  })

  it('로그인 실패는 원문 대신 안내 문구를 던진다', async () => {
    h.auth.signInWithPassword.mockResolvedValue({
      data: { session: null },
      error: { message: 'Invalid login credentials', code: 'invalid_credentials', status: 400 },
    })
    const session = useSession()

    await expect(session.signIn('a@example.com', 'wrong')).rejects.toThrow(
      '이메일 또는 비밀번호가 올바르지 않습니다.',
    )
  })

  it('signUp이 세션 없이 돌아오면(이메일 확인 필요) user는 null로 남는다', async () => {
    h.auth.signUp.mockResolvedValue({ data: { user: { id: 'u2', identities: [{}] }, session: null }, error: null })
    const session = useSession()

    await session.signUp('new@example.com', 'secret1')

    expect(session.user).toBeNull()
  })

  it('이미 가입된 이메일(빈 identities)도 새 이메일과 똑같이 끝나 가입 여부가 드러나지 않는다', async () => {
    h.auth.signUp.mockResolvedValue({ data: { user: { id: 'u3', identities: [] }, session: null }, error: null })
    const session = useSession()

    await expect(session.signUp('taken@example.com', 'secret1')).resolves.toBeUndefined()

    expect(session.user).toBeNull()
  })

  it('(a) 갱신 전에 시작한 느린 조회가 초대 수락 뒤 끝나도 새 멤버십을 덮지 않는다', async () => {
    signedInAs(SESSION, null)
    const session = useSession()
    await session.init()
    // 첫 번째 조회(refresh)는 느리고 빈 결과, 두 번째(초대 수락 뒤)는 빠르고 멤버십이 있다
    h.maybeSingle
      .mockImplementationOnce(() => later({ data: null, error: null }, 60))
      .mockImplementationOnce(() => later({ data: MEMBERSHIP_ROW, error: null }, 5))
    h.rpc.mockResolvedValue({ data: 't1', error: null })

    const slow = session.refresh()
    await session.acceptInvite('t')
    await slow

    expect(session.membership).toEqual({ tenantId: 't1', tenantName: '샘플 업체', role: 'owner' })
  })

  it('(b) 조회 중에 다른 사용자로 로그인하면 이전 사용자의 멤버십이 남지 않는다', async () => {
    const other = { user: { id: 'u2', email: 'b@example.com' } }
    const rowA = { role: 'owner', tenant_id: 'tA', tenants: { name: 'A 업체' } }
    const rowB = { role: 'staff', tenant_id: 'tB', tenants: { name: 'B 업체' } }
    h.auth.signInWithPassword
      .mockResolvedValueOnce({ data: { session: SESSION }, error: null })
      .mockResolvedValueOnce({ data: { session: other }, error: null })
    h.eq.mockImplementation((_column: string, userId: string) => ({
      maybeSingle: () => (userId === 'u1' ? later({ data: rowA, error: null }, 60) : later({ data: rowB, error: null }, 5)),
    }))
    const session = useSession()

    const pendingA = session.signIn('a@example.com', 'secret1')
    await session.signIn('b@example.com', 'secret2')
    await pendingA

    expect(session.user?.id).toBe('u2')
    expect(session.membership).toEqual({ tenantId: 'tB', tenantName: 'B 업체', role: 'staff' })
  })

  it('(c) 새 조회에 밀린 먼저 호출자도 최신 멤버십이 채워진 뒤에 끝난다', async () => {
    const rowOld = { role: 'owner', tenant_id: 'tOld', tenants: { name: '이전 업체' } }
    const rowNew = { role: 'admin', tenant_id: 'tNew', tenants: { name: '최신 업체' } }
    h.auth.signInWithPassword.mockResolvedValue({ data: { session: SESSION }, error: null })
    h.maybeSingle
      .mockImplementationOnce(() => later({ data: rowOld, error: null }, 60))
      .mockImplementationOnce(() => later({ data: rowNew, error: null }, 5))
    const session = useSession()

    const first = session.signIn('owner@example.com', 'secret1')
    // 로그인 적용이 시작된 뒤에 새 조회를 건다
    await later(null, 1)
    await session.refresh()
    await first

    expect(session.membership).toEqual({ tenantId: 'tNew', tenantName: '최신 업체', role: 'admin' })
  })

  it('(d) 밀린 호출자는 먼저 끝난 이전 조회가 아니라 최신 조회가 끝날 때까지 기다린다', async () => {
    const rowOld = { role: 'owner', tenant_id: 'tOld', tenants: { name: '이전 업체' } }
    const rowNew = { role: 'admin', tenant_id: 'tNew', tenants: { name: '최신 업체' } }
    h.auth.signInWithPassword.mockResolvedValue({ data: { session: SESSION }, error: null })
    // 이전 조회는 빨리 끝나고, 최신 조회는 느리다
    h.maybeSingle
      .mockImplementationOnce(() => later({ data: rowOld, error: null }, 5))
      .mockImplementationOnce(() => later({ data: rowNew, error: null }, 60))
    const session = useSession()

    const first = session.signIn('owner@example.com', 'secret1')
    let firstSettled = false
    void first.then(() => {
      firstSettled = true
    })
    await later(null, 1)
    const newest = session.refresh()

    // 이전 조회가 끝난 뒤(20ms)에도 밀린 호출자는 아직 끝나지 않았고, 멤버십은 비어 있다
    await later(null, 20)
    expect(firstSettled).toBe(false)
    expect(session.membership).toBeNull()

    await first
    await newest

    expect(session.membership).toEqual({ tenantId: 'tNew', tenantName: '최신 업체', role: 'admin' })
  })

  it('signOut()이 상태를 비운다', async () => {
    signedInAs(SESSION, MEMBERSHIP_ROW)
    const session = useSession()
    await session.init()
    h.auth.signOut.mockResolvedValue({ error: null })

    await session.signOut()

    expect(session.user).toBeNull()
    expect(session.membership).toBeNull()
  })
})
