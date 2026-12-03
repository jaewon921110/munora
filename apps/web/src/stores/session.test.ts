import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_ERROR, ERROR_MESSAGES, NETWORK_ERROR } from '../messages'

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
}))

vi.mock('../lib/supabase', () => ({
  supabase: { auth: h.auth, rpc: h.rpc, from: h.from },
}))

import { useSession } from './session'

const SESSION = { user: { id: 'u1', email: 'owner@example.com' } }
const MEMBERSHIP_ROW = { role: 'owner', tenant_id: 't1', tenants: { name: '샘플 업체' } }

function signedInAs(session: unknown, membership: unknown) {
  h.auth.getSession.mockResolvedValue({ data: { session }, error: null })
  h.maybeSingle.mockResolvedValue({ data: membership, error: null })
}

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  h.from.mockReturnValue({ select: h.select })
  h.select.mockReturnValue({ eq: h.eq })
  h.eq.mockReturnValue({ maybeSingle: h.maybeSingle })
  h.auth.onAuthStateChange.mockReturnValue({ data: { subscription: { unsubscribe: () => {} } } })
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
