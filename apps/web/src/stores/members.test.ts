import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ERROR_MESSAGES } from '../messages'

type AuthListener = (event: string, session: unknown) => void

const h = vi.hoisted(() => ({
  auth: {
    getSession: vi.fn(),
    onAuthStateChange: vi.fn(),
    signInWithPassword: vi.fn(),
    signOut: vi.fn(),
  },
  rpc: vi.fn(),
  from: vi.fn(),
  select: vi.fn(),
  eq: vi.fn(),
  maybeSingle: vi.fn(),
  inviteSelect: vi.fn(),
  is: vi.fn(),
  gt: vi.fn(),
  listeners: new Set<AuthListener>(),
  // 호출 순서를 확인하려고 RPC 이름과 초대 표 조회를 순서대로 남긴다
  log: [] as string[],
}))

vi.mock('../lib/supabase', () => ({
  supabase: { auth: h.auth, rpc: h.rpc, from: h.from },
}))

import { assignableRoles, canShowControls, manageableRoles, useMembers } from './members'
import { useSession } from './session'

const MEMBER_HONG = { user_id: 'u2', email: 'hong@example.com', display_name: null, role: 'counselor', created_at: '2026-11-01T00:00:00Z' }
const MEMBER_LEE = { user_id: 'u3', email: 'lee@example.com', display_name: null, role: 'staff', created_at: '2026-11-02T00:00:00Z' }
const OTHER_SESSION = { user: { id: 'u9', email: 'u9@example.com' } }
const OTHER_TENANT_OWNER = { role: 'owner', tenant_id: 't9', perms: {}, perm_sets: null, tenants: { name: '다른 업체', status: 'active' } }
const INVITE_KIM = { id: 'i1', email: 'kim@example.com', role: 'staff', expires_at: '2026-12-11T00:00:00.000Z' }

function later<T>(value: T, ms = 10): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms))
}

// 세션 스토어를 주어진 멤버십으로 채운다(세션 스토어 테스트와 같은 방식)
async function signedInAs(row: unknown, userId = 'u1') {
  h.auth.getSession.mockResolvedValue({ data: { session: { user: { id: userId, email: `${userId}@example.com` } } }, error: null })
  h.maybeSingle.mockResolvedValue({ data: row, error: null })
  const session = useSession()
  await session.init()
  return session
}

const OWNER = { role: 'owner', tenant_id: 't1', perms: {}, perm_sets: null, tenants: { name: '샘플 업체', status: 'active' } }

beforeEach(() => {
  vi.clearAllMocks()
  h.listeners.clear()
  h.log.length = 0
  setActivePinia(createPinia())
  h.auth.onAuthStateChange.mockImplementation((listener: AuthListener) => {
    h.listeners.add(listener)
    return { data: { subscription: { unsubscribe: () => h.listeners.delete(listener) } } }
  })
  h.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
  h.from.mockImplementation((table: string) => {
    if (table === 'invitations') {
      h.log.push('invitations')
      return { select: h.inviteSelect }
    }
    return { select: h.select }
  })
  h.select.mockReturnValue({ eq: h.eq })
  h.eq.mockReturnValue({ maybeSingle: h.maybeSingle })
  h.inviteSelect.mockReturnValue({ is: h.is })
  h.is.mockReturnValue({ gt: h.gt })
  h.gt.mockResolvedValue({ data: [INVITE_KIM], error: null })
  h.rpc.mockImplementation(async (name: string) => {
    h.log.push(name)
    return { data: name === 'member_list' ? [MEMBER_HONG, MEMBER_LEE] : null, error: null }
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('assignableRoles', () => {
  it('assignableRoles: 사장 4개, 관리자 counselor·staff, 그 밖 없음', () => {
    expect(assignableRoles('owner')).toEqual(['owner', 'admin', 'counselor', 'staff'])
    expect(assignableRoles('admin')).toEqual(['counselor', 'staff'])
    expect(assignableRoles('counselor')).toEqual([])
    expect(assignableRoles('staff')).toEqual([])
  })
})

describe('useMembers', () => {
  it('canEdit: 본인 행, 담당 밖 역할, 중지 업체는 false', async () => {
    // 같은 조건에서 본인 행이 아닌 대상만 다르게 두면 true가 나와야 한다
    const scenarios = [
      { row: OWNER, userId: 'u1', target: 'staff', other: 'u2', expected: true },
      { row: { ...OWNER, role: 'admin' }, userId: 'u1', target: 'staff', other: 'u2', expected: true },
      { row: { ...OWNER, role: 'admin' }, userId: 'u1', target: 'owner', other: 'u2', expected: false },
      { row: { ...OWNER, role: 'admin' }, userId: 'u1', target: 'admin', other: 'u2', expected: false },
      { row: { ...OWNER, tenants: { name: '샘플 업체', status: 'suspended' } }, userId: 'u1', target: 'staff', other: 'u2', expected: false },
      // 영업팀이 members 덮어쓰기를 받아도 담당 역할이 없으므로 수정할 수 없다
      { row: { ...OWNER, role: 'counselor', perms: { members: true } }, userId: 'u1', target: 'staff', other: 'u2', expected: false },
      // 관리자라도 members 권한이 꺼져 있으면 수정할 수 없다
      { row: { ...OWNER, role: 'admin', perms: { members: false } }, userId: 'u1', target: 'staff', other: 'u2', expected: false },
    ]
    for (const { row, userId, target, other, expected } of scenarios) {
      setActivePinia(createPinia())
      await signedInAs(row, userId)
      const members = useMembers()

      expect(members.canEdit(target as 'staff', other), `${row.role} ${String(row.tenants.status)} -> ${target}`).toBe(expected)
      expect(members.canEdit(target as 'staff', userId), `본인 행 ${row.role}`).toBe(false)
    }
  })

  it('load는 member_list와 대기 초대(미수락·미만료)를 읽는다', async () => {
    await signedInAs(OWNER)
    const members = useMembers()

    await members.load()

    expect(h.rpc).toHaveBeenCalledWith('member_list')
    expect(h.from).toHaveBeenCalledWith('invitations')
    expect(h.is).toHaveBeenCalledWith('accepted_at', null)
    // 'now'는 DB가 푼다. 취소는 만료 시각을 당기는 것이라 기기 시계로 거르면 목록이 틀린다
    expect(h.gt).toHaveBeenCalledWith('expires_at', 'now')
    expect(members.members).toEqual([
      { userId: 'u2', email: 'hong@example.com', displayName: null, role: 'counselor' },
      { userId: 'u3', email: 'lee@example.com', displayName: null, role: 'staff' },
    ])
    expect(members.invites).toEqual([{ id: 'i1', email: 'kim@example.com', role: 'staff', expiresAt: '2026-12-11T00:00:00.000Z' }])
  })

  it('remove 뒤에는 구성원과 초대를 모두 다시 읽는다', async () => {
    await signedInAs(OWNER)
    const members = useMembers()
    await members.load()
    expect(members.members).toHaveLength(2)
    h.log.length = 0
    // 제거한 뒤 서버는 한 명만 돌려준다
    h.rpc.mockImplementation(async (name: string) => {
      h.log.push(name)
      return { data: name === 'member_list' ? [MEMBER_LEE] : null, error: null }
    })

    await members.remove('u2')

    expect(h.rpc).toHaveBeenCalledWith('member_remove', { p_user: 'u2' })
    expect(h.log).toEqual(['member_remove', 'member_list', 'invitations'])
    expect(members.members.map((m) => m.userId)).toEqual(['u3'])
  })

  it('invite는 링크를 `${location.origin}/invite/<token>`으로 만들고 목록을 다시 읽는다', async () => {
    vi.stubGlobal('location', { origin: 'https://app.test' })
    await signedInAs(OWNER)
    const members = useMembers()
    h.rpc.mockImplementation(async (name: string) => {
      h.log.push(name)
      return { data: name === 'invite_create' ? 'TOKEN123' : [], error: null }
    })

    await members.invite('new@example.com', 'staff')

    expect(h.rpc).toHaveBeenCalledWith('invite_create', { p_email: 'new@example.com', p_role: 'staff' })
    expect(members.inviteLink).toBe('https://app.test/invite/TOKEN123')
    expect(h.log).toEqual(['invite_create', 'member_list', 'invitations'])
  })

  it('invite를 새로 시작하면 이전 링크를 비운다', async () => {
    vi.stubGlobal('location', { origin: 'https://app.test' })
    await signedInAs(OWNER)
    const members = useMembers()
    h.rpc.mockImplementation(async (name: string) => ({
      data: name === 'invite_create' ? 'TOKEN123' : [],
      error: null,
    }))
    await members.invite('new@example.com', 'staff')
    expect(members.inviteLink).not.toBe('')

    h.rpc.mockImplementation(async (name: string) => ({
      data: name === 'invite_create' ? null : [],
      error: name === 'invite_create' ? { message: 'invalid email', code: '' } : null,
    }))
    await members.invite('bad', 'staff')

    expect(members.inviteLink).toBe('')
    expect(members.error).toBe(ERROR_MESSAGES['invalid email'])
  })

  it('실패하면 안내 문구를 error에 넣고 목록을 다시 읽는다', async () => {
    await signedInAs(OWNER)
    const members = useMembers()
    h.rpc.mockImplementation(async (name: string) => {
      h.log.push(name)
      return name === 'member_set_role'
        ? { data: null, error: { message: 'forbidden', code: '' } }
        : { data: [MEMBER_HONG], error: null }
    })

    await members.setRole('u2', 'staff')

    expect(members.error).toBe(ERROR_MESSAGES.forbidden)
    // 실패 뒤 다시 읽어도 안내 문구는 지워지지 않는다
    expect(h.log).toEqual(['member_set_role', 'member_list', 'invitations'])
    expect(members.error).toBe(ERROR_MESSAGES.forbidden)
  })

  it('처리 중에 다시 부르면 요청이 한 번만 간다', async () => {
    await signedInAs(OWNER)
    const members = useMembers()
    h.rpc.mockImplementation(async (name: string) => {
      h.log.push(name)
      if (name === 'member_set_role') await later(null, 20)
      return { data: [], error: null }
    })

    await Promise.all([members.setRole('u2', 'staff'), members.setRole('u2', 'staff')])

    expect(h.log.filter((name) => name === 'member_set_role')).toHaveLength(1)
  })

  it("'too many pending invitations'를 안내 문구로 바꾼다", async () => {
    await signedInAs(OWNER)
    const members = useMembers()
    h.rpc.mockImplementation(async (name: string) => ({
      data: name === 'invite_create' ? null : [],
      error: name === 'invite_create' ? { message: 'too many pending invitations', code: 'P0001' } : null,
    }))

    await members.invite('new@example.com', 'staff')

    expect(members.error).toBe('대기 중인 초대가 50건입니다. 필요 없는 초대를 취소해 주세요.')
  })

  it('로그아웃하면 목록·안내 문구·초대 링크를 비운다', async () => {
    vi.stubGlobal('location', { origin: 'https://app.test' })
    await signedInAs(OWNER)
    const members = useMembers()
    h.rpc.mockImplementation(async (name: string) => {
      if (name === 'invite_create') return { data: 'TOKEN123', error: null }
      if (name === 'member_set_role') return { data: null, error: { message: 'forbidden', code: '' } }
      return { data: name === 'member_list' ? [MEMBER_HONG] : [], error: null }
    })
    await members.invite('new@example.com', 'staff')
    await members.setRole('u2', 'staff')
    expect(members.members).toHaveLength(1)
    expect(members.inviteLink).toBe('https://app.test/invite/TOKEN123')
    expect(members.error).toBe(ERROR_MESSAGES.forbidden)
    h.auth.signOut.mockResolvedValue({ error: null })

    await useSession().signOut()

    expect(members.members).toEqual([])
    expect(members.invites).toEqual([])
    expect(members.error).toBe('')
    expect(members.inviteLink).toBe('')
  })

  it('사용자가 바뀌기 전에 시작한 조회는 새 사용자의 목록을 채우지 않는다', async () => {
    await signedInAs(OWNER)
    const members = useMembers()
    h.rpc.mockImplementation(async (name: string) => {
      if (name === 'member_list') return later({ data: [MEMBER_HONG], error: null }, 30)
      return { data: [], error: null }
    })
    h.maybeSingle.mockResolvedValue({ data: OTHER_TENANT_OWNER, error: null })
    h.auth.signInWithPassword.mockResolvedValue({ data: { session: OTHER_SESSION }, error: null })
    const pending = members.load()

    await useSession().signIn('u9@example.com', 'secret1')
    await pending

    expect(members.members).toEqual([])
    expect(members.invites).toEqual([])
  })

  it('실패 안내는 다음 load가 성공하면 지워진다', async () => {
    await signedInAs(OWNER)
    const members = useMembers()
    h.rpc.mockImplementation(async (name: string) => {
      if (name === 'member_set_role') return { data: null, error: { message: 'forbidden', code: '' } }
      return { data: name === 'member_list' ? [MEMBER_HONG] : [], error: null }
    })
    await members.setRole('u2', 'staff')
    expect(members.error).toBe(ERROR_MESSAGES.forbidden)

    await members.load()

    expect(members.error).toBe('')
  })

  it('revoke는 invite_revoke를 부르고 목록을 다시 읽는다', async () => {
    await signedInAs(OWNER)
    const members = useMembers()
    h.log.length = 0

    await members.revoke('i1')

    expect(h.rpc).toHaveBeenCalledWith('invite_revoke', { p_invitation: 'i1' })
    expect(h.log).toEqual(['invite_revoke', 'member_list', 'invitations'])
  })
})

describe('ZIP 내려받기 권한', () => {
  function memberRow(perms: Record<string, boolean>, set: Record<string, boolean> | null) {
    const row = { user_id: 'u2', role: 'staff', perms, perm_sets: set === null ? null : { perms: set } }
    h.select.mockImplementation(() =>
      Object.assign(Promise.resolve({ data: [row], error: null }), {
        eq: () => ({ maybeSingle: h.maybeSingle, single: async () => ({ data: row, error: null }) }),
      }),
    )
  }

  it('권한 세트로 받은 사람도 켜진 것으로 보인다', async () => {
    await signedInAs(OWNER)
    memberRow({}, { download: true })
    const members = useMembers()
    await members.readDownloaders()
    expect(members.downloaders.has('u2')).toBe(true)
  })

  it('역할을 바꾸면 다시 읽는다', async () => {
    await signedInAs(OWNER)
    memberRow({}, { download: true })
    const members = useMembers()
    await members.setRole('u2', 'staff')
    expect(members.downloaders.has('u2')).toBe(true)
  })

  it('업체가 바뀌면 비우고, 바뀌기 전에 시작한 조회는 버린다', async () => {
    const session = await signedInAs(OWNER)
    memberRow({ download: true }, null)
    const members = useMembers()
    expect(members.downloadersLoaded).toBe(false)
    await members.readDownloaders()
    expect(members.downloadersLoaded).toBe(true)
    const late = members.readDownloaders()
    session.membership = { ...(session.membership as NonNullable<typeof session.membership>), tenantId: 't2' }
    await late
    expect(members.downloaders.size).toBe(0)
    expect(members.downloadersLoaded).toBe(false)
  })

  it('목록을 다시 읽지 못하면 알린다', async () => {
    await signedInAs(OWNER)
    h.select.mockImplementation(() => Promise.resolve({ data: null, error: { code: '42501', message: 'denied' } }))
    const members = useMembers()
    await members.readDownloaders()
    // 공용 오류에 넣으면 방금 한 저장의 성공 안내가 가려진다
    expect(members.downloadersError).not.toBe('')
    expect(members.error).toBe('')
    expect(members.downloadersLoaded).toBe(false)
  })

  // 덮어쓰기 전체를 읽어 되쓰면 그사이 바뀐 권한을 덮고, 읽는 동안 계정이 바뀔 수 있다
  it('download만 바꾸는 RPC를 누른 즉시 한 번 보낸다', async () => {
    await signedInAs(OWNER)
    memberRow({ download: true }, null)
    const saving = useMembers().setDownload('u2', false)
    expect(h.rpc.mock.calls.filter((c) => c[0] === 'member_set_download').map((c) => c[1])).toEqual([{ p_user: 'u2', p_on: false }])
    await saving
    expect(h.rpc.mock.calls.some((c) => c[0] === 'member_set_perms')).toBe(false)
  })
})

describe('manageableRoles 초대 폼 노출 규칙', () => {
  it('members 권한이 있는 사장·관리자만 고를 역할이 있다', () => {
    expect(manageableRoles({ role: 'owner', canManageMembers: true })).toEqual(['owner', 'admin', 'counselor', 'staff'])
    expect(manageableRoles({ role: 'admin', canManageMembers: true })).toEqual(['counselor', 'staff'])
  })

  it('members 권한만 받은 영업팀·시공팀과 권한 없는 사람은 고를 역할이 없다(초대 폼을 그리지 않는다)', () => {
    expect(manageableRoles({ role: 'counselor', canManageMembers: true })).toEqual([])
    expect(manageableRoles({ role: 'staff', canManageMembers: true })).toEqual([])
    expect(manageableRoles({ role: 'admin', canManageMembers: false })).toEqual([])
    expect(manageableRoles(null)).toEqual([])
  })
})

describe('초대 링크·업체 전환 (구성원 목록 재설정)', () => {
  async function issueLink(members: ReturnType<typeof useMembers>): Promise<void> {
    h.rpc.mockImplementation(async (name: string) => {
      h.log.push(name)
      if (name === 'invite_create') return { data: 'TOKEN123', error: null }
      return { data: name === 'member_list' ? [MEMBER_HONG, MEMBER_LEE] : [], error: null }
    })
    await members.invite('new@example.com', 'staff')
    expect(members.inviteLink).toBe('https://app.test/invite/TOKEN123')
  }

  it('구성원 제거가 성공하면 초대 링크를 지운다', async () => {
    vi.stubGlobal('location', { origin: 'https://app.test' })
    await signedInAs(OWNER)
    const members = useMembers()
    await members.load()
    await issueLink(members)

    await members.remove('u2')

    expect(members.inviteLink).toBe('')
  })

  it('구성원 제거가 실패하면 초대 링크를 남긴다', async () => {
    vi.stubGlobal('location', { origin: 'https://app.test' })
    await signedInAs(OWNER)
    const members = useMembers()
    await issueLink(members)
    h.rpc.mockImplementation(async (name: string) => ({
      data: name === 'member_list' ? [MEMBER_HONG] : null,
      error: name === 'member_remove' ? { message: 'forbidden', code: '' } : null,
    }))

    await members.remove('u2')

    expect(members.error).toBe(ERROR_MESSAGES.forbidden)
    expect(members.inviteLink).toBe('https://app.test/invite/TOKEN123')
  })

  it('초대 취소가 성공하면 초대 링크를 지운다', async () => {
    vi.stubGlobal('location', { origin: 'https://app.test' })
    await signedInAs(OWNER)
    const members = useMembers()
    await issueLink(members)

    await members.revoke('i1')

    expect(members.inviteLink).toBe('')
  })

  it('clearInviteLink는 링크만 지운다(목록은 그대로)', async () => {
    vi.stubGlobal('location', { origin: 'https://app.test' })
    await signedInAs(OWNER)
    const members = useMembers()
    await members.load()
    await issueLink(members)

    members.clearInviteLink()

    expect(members.inviteLink).toBe('')
    expect(members.members).toHaveLength(2)
  })

  it('업체가 바뀌면(같은 사용자) 이전 업체의 구성원·초대·링크를 비운다', async () => {
    vi.stubGlobal('location', { origin: 'https://app.test' })
    const session = await signedInAs(OWNER)
    const members = useMembers()
    await members.load()
    await issueLink(members)
    expect(members.members).toHaveLength(2)

    h.maybeSingle.mockResolvedValue({ data: { ...OWNER, tenant_id: 't2', tenants: { name: '다른 업체', status: 'active' } }, error: null })
    await session.refresh()

    expect(session.membership?.tenantId).toBe('t2')
    expect(members.members).toEqual([])
    expect(members.invites).toEqual([])
    expect(members.inviteLink).toBe('')
  })

  it('같은 업체 안의 일시적 null(재조회에서 행을 못 읽음)은 목록과 링크를 지우지 않는다', async () => {
    vi.stubGlobal('location', { origin: 'https://app.test' })
    const session = await signedInAs(OWNER)
    const members = useMembers()
    await members.load()
    await issueLink(members)

    h.maybeSingle.mockResolvedValue({ data: null, error: null })
    await session.refresh()
    expect(session.membership).toBeNull()

    h.maybeSingle.mockResolvedValue({ data: OWNER, error: null })
    await session.refresh()

    expect(members.members).toHaveLength(2)
    expect(members.inviteLink).toBe('https://app.test/invite/TOKEN123')
  })
})

describe('canShowControls 행 컨트롤 노출 행렬', () => {
  const ME = 'me'
  const OWNER_ACTOR = { role: 'owner', canManageMembers: true } as const
  const ADMIN_ACTOR = { role: 'admin', canManageMembers: true } as const
  const COUNSELOR_WITH_PERM = { role: 'counselor', canManageMembers: true } as const
  const STAFF_NO_PERM = { role: 'staff', canManageMembers: false } as const

  it('권한이 없거나 로그인하지 않았으면 아무 행에도 컨트롤을 주지 않는다', () => {
    expect(canShowControls(null, { role: 'staff', userId: 'u2' }, ME)).toBe(false)
    expect(canShowControls(STAFF_NO_PERM, { role: 'staff', userId: 'u2' }, ME)).toBe(false)
    expect(canShowControls(COUNSELOR_WITH_PERM, { role: 'staff', userId: 'u2' }, ME)).toBe(false)
  })

  it('사장은 본인 행을 뺀 모든 구성원 행에 컨트롤을 준다', () => {
    for (const role of ['owner', 'admin', 'counselor', 'staff'] as const) {
      expect(canShowControls(OWNER_ACTOR, { role, userId: 'u2' }, ME)).toBe(true)
      expect(canShowControls(OWNER_ACTOR, { role, userId: ME }, ME)).toBe(false)
    }
  })

  it('관리자는 영업팀·시공팀 구성원 행에만 컨트롤을 준다', () => {
    expect(canShowControls(ADMIN_ACTOR, { role: 'counselor', userId: 'u2' }, ME)).toBe(true)
    expect(canShowControls(ADMIN_ACTOR, { role: 'staff', userId: 'u2' }, ME)).toBe(true)
    expect(canShowControls(ADMIN_ACTOR, { role: 'admin', userId: 'u2' }, ME)).toBe(false)
    expect(canShowControls(ADMIN_ACTOR, { role: 'owner', userId: 'u2' }, ME)).toBe(false)
    expect(canShowControls(ADMIN_ACTOR, { role: 'staff', userId: ME }, ME)).toBe(false)
  })

  it('초대 행(사용자 없음)도 역할 규칙만 따른다', () => {
    expect(canShowControls(OWNER_ACTOR, { role: 'owner' }, ME)).toBe(true)
    expect(canShowControls(ADMIN_ACTOR, { role: 'staff' }, ME)).toBe(true)
    expect(canShowControls(ADMIN_ACTOR, { role: 'owner' }, ME)).toBe(false)
    expect(canShowControls(ADMIN_ACTOR, { role: 'admin' }, ME)).toBe(false)
  })
})
