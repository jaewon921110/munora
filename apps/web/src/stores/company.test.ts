import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useCompany } from './company'
import { useSession, type SessionMembership } from './session'

// 업체 정보 표(tenant_profiles)의 읽기·쓰기 호출만 흉내 낸다
const h = vi.hoisted(() => ({
  read: vi.fn(),
  insert: vi.fn(),
  update: vi.fn(),
}))

vi.mock('../lib/supabase', () => ({
  supabase: {
    from: () => ({
      select: () => ({ maybeSingle: () => h.read() }),
      insert: (values: unknown) => h.insert(values),
      // 첫 eq는 tenant_id, 뒤의 eq는 '읽은 값 그대로일 때만' 조건이다
      update: (values: unknown) => {
        const filters: [string, unknown][] = []
        const query = {
          eq: (col: string, val: unknown) => {
            filters.push([col, val])
            return query
          },
          select: () => h.update(values, filters[0][0], filters[0][1], Object.fromEntries(filters.slice(1))),
        }
        return query
      },
    }),
  },
}))

const OWNER: SessionMembership = {
  tenantId: 't1',
  tenantName: '샘플 업체',
  role: 'owner',
  canManageMembers: true,
  canEditPricing: true,
  suspended: false,
  displayName: '홍길동',
  can: { settings: true } as SessionMembership['can'],
}

const FILLED = {
  name: '샘플 상호',
  owner_name: '홍길동',
  biz_no: '123-45-67891',
  address: '서울시 강남구',
  phone: '02-1234-5678',
  footer: '문의 환영',
  approval_valid_days: 30,
}

// 세션에 사용자와 멤버십을 직접 넣는다(스토어 테스트는 인증 흐름이 필요 없다)
function signIn(membership: SessionMembership | null = OWNER) {
  const session = useSession()
  session.user = { id: 'u1', email: 'u1@example.com' }
  session.membership = membership
}

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  h.read.mockResolvedValue({ data: null, error: null })
  h.insert.mockResolvedValue({ error: null })
  h.update.mockResolvedValue({ data: [{ tenant_id: 't1' }], error: null })
})

describe('useCompany', () => {
  it('응답이 없으면 기다리기를 끝내고 오류를 알린다', async () => {
    vi.useFakeTimers()
    signIn()
    const store = useCompany()
    h.read.mockReturnValue(new Promise(() => undefined))
    const loading = store.load()
    await vi.advanceTimersByTimeAsync(8_000)
    await loading
    expect(store.busy).toBe(false)
    expect(store.error).not.toBe('')
    vi.useRealTimers()
  })

  it('검증 숫자가 틀린 사업자등록번호는 저장하지 않는다', async () => {
    signIn()
    const store = useCompany()
    await store.load()
    Object.assign(store.form, FILLED, { biz_no: '123-45-67890' })

    await expect(store.save()).resolves.toBe(false)

    expect(h.insert).not.toHaveBeenCalled()
    expect(store.error).toBe('사업자등록번호 열 자리를 확인해 주세요.')
  })

  it('행이 없으면 insert한다(update는 부르지 않는다)', async () => {
    signIn()
    const store = useCompany()
    await store.load()
    Object.assign(store.form, FILLED)

    await expect(store.save()).resolves.toBe(true)

    expect(h.insert).toHaveBeenCalledWith(FILLED)
    expect(h.update).not.toHaveBeenCalled()
  })

  it('행이 있으면 update하고 tenant_id로 거른다', async () => {
    h.read.mockResolvedValue({ data: { ...FILLED, name: '옛 상호' }, error: null })
    signIn()
    const store = useCompany()
    await store.load()
    store.form.name = '새 상호'

    await expect(store.save()).resolves.toBe(true)

    expect(h.update).toHaveBeenCalledWith({ name: '새 상호' }, 'tenant_id', 't1', { name: '옛 상호' })
    expect(h.insert).not.toHaveBeenCalled()
  })

  it('그 사이 다른 곳에서 같은 칸을 고쳤으면 덮어쓰지 않고 알리고, 다시 저장하면 바꾼다', async () => {
    h.read.mockResolvedValueOnce({ data: { ...FILLED }, error: null })
    signIn()
    const store = useCompany()
    await store.load()
    store.form.phone = '02-1111-1111'
    h.update.mockResolvedValueOnce({ data: [], error: null })
    h.read.mockResolvedValue({ data: { ...FILLED, phone: '02-2222-2222', footer: '남이 고침' }, error: null })

    await expect(store.save()).resolves.toBe(false)
    expect(store.form.phone).toBe('02-1111-1111')
    expect(store.form.footer).toBe('남이 고침')
    expect(store.error).toContain('다시 저장')

    await expect(store.save()).resolves.toBe(true)
    expect(h.update).toHaveBeenLastCalledWith({ phone: '02-1111-1111' }, 'tenant_id', 't1', { phone: '02-2222-2222' })
  })

  it('저장해서 행이 생기면 다음 저장은 update한다', async () => {
    signIn()
    const store = useCompany()
    await store.load()
    Object.assign(store.form, FILLED)
    await store.save()

    store.form.phone = '02-0000-0000'
    await store.save()

    expect(h.insert).toHaveBeenCalledTimes(1)
    expect(h.update).toHaveBeenCalledWith({ phone: '02-0000-0000' }, 'tenant_id', 't1', { phone: FILLED.phone })
  })

  it('insert가 23505면 update로 이어서 저장한다', async () => {
    h.insert.mockResolvedValue({ error: { code: '23505', message: 'duplicate key' } })
    signIn()
    const store = useCompany()
    await store.load()
    Object.assign(store.form, FILLED)

    await expect(store.save()).resolves.toBe(true)

    // 30일은 새 행의 기본값이라 바꾼 칸이 아니다
    const changed = Object.fromEntries(Object.entries(FILLED).filter(([key]) => key !== 'approval_valid_days'))
    expect(h.update).toHaveBeenCalledWith(changed, 'tenant_id', 't1', expect.any(Object))
    expect(store.error).toBe('')
  })

  it('중지 업체는 insert도 update도 부르지 않고 거짓을 돌려준다', async () => {
    signIn({ ...OWNER, suspended: true })
    const store = useCompany()
    Object.assign(store.form, FILLED)

    await expect(store.save()).resolves.toBe(false)

    expect(h.insert).not.toHaveBeenCalled()
    expect(h.update).not.toHaveBeenCalled()
  })

  it('실패하면 입력값을 그대로 두고 오류를 알린다', async () => {
    h.read.mockResolvedValue({ data: { ...FILLED }, error: null })
    h.update.mockResolvedValue({ error: { code: '42501', message: 'new row violates row-level security policy' } })
    signIn()
    const store = useCompany()
    await store.load()
    store.form.name = '고치던 상호'

    await expect(store.save()).resolves.toBe(false)

    expect(store.form.name).toBe('고치던 상호')
    expect(store.dirty).toBe(true)
    expect(store.error).toBe('이 작업을 할 권한이 없습니다.')
  })

  it('불러온 값과 같으면 바뀌지 않은 상태다', async () => {
    h.read.mockResolvedValue({ data: { ...FILLED }, error: null })
    signIn()
    const store = useCompany()

    await store.load()

    expect(store.form).toEqual(FILLED)
    expect(store.dirty).toBe(false)
  })

  it('불러오기가 실패하면 저장하지 않는다(빈 칸으로 덮어쓰지 않는다)', async () => {
    h.read.mockResolvedValue({ data: null, error: { code: '08006', message: 'connection failure' } })
    signIn()
    const store = useCompany()
    await store.load()
    Object.assign(store.form, FILLED)

    await expect(store.save()).resolves.toBe(false)

    expect(store.loaded).toBe(false)
    expect(h.insert).not.toHaveBeenCalled()
    expect(h.update).not.toHaveBeenCalled()
    expect(store.error).not.toBe('')
  })

  it('불러오는 중에는 저장하지 않는다', async () => {
    signIn()
    const store = useCompany()
    Object.assign(store.form, FILLED)

    await expect(store.save()).resolves.toBe(false)

    expect(h.insert).not.toHaveBeenCalled()
    expect(h.update).not.toHaveBeenCalled()
  })

  it.each([0, 91, 1.5, ''])('승인 링크 유효기간이 %p면 저장하지 않고 안내한다', async (days) => {
    signIn()
    const store = useCompany()
    await store.load()
    Object.assign(store.form, FILLED)
    store.form.approval_valid_days = days as number

    await expect(store.save()).resolves.toBe(false)

    expect(h.insert).not.toHaveBeenCalled()
    expect(h.update).not.toHaveBeenCalled()
    expect(store.error).toBe('유효기간은 1~90일 사이의 숫자로 입력해 주세요.')
  })

  it('승인 링크 유효기간 14일은 저장한다', async () => {
    h.read.mockResolvedValue({ data: { ...FILLED }, error: null })
    signIn()
    const store = useCompany()
    await store.load()
    store.form.approval_valid_days = 14

    await expect(store.save()).resolves.toBe(true)

    expect(h.update).toHaveBeenCalledWith({ approval_valid_days: 14 }, 'tenant_id', 't1', expect.any(Object))
  })

  it('업체가 바뀌면 불러온 상태를 버리고 저장하지 않는다', async () => {
    h.read.mockResolvedValue({ data: { ...FILLED }, error: null })
    signIn()
    const store = useCompany()
    await store.load()
    expect(store.loaded).toBe(true)

    signIn({ ...OWNER, tenantId: 't2' })
    expect(store.loaded).toBe(false)
    Object.assign(store.form, FILLED)
    await expect(store.save()).resolves.toBe(false)

    expect(h.update).not.toHaveBeenCalled()
  })
})

describe('useCompany 동시 편집', () => {
  it('바꾼 칸만 보낸다(다른 곳에서 고친 칸을 옛 값으로 되돌리지 않는다)', async () => {
    signIn()
    h.read.mockResolvedValue({ data: FILLED, error: null })
    const store = useCompany()
    await store.load()
    store.form.phone = '02-0000-0000'

    await expect(store.save()).resolves.toBe(true)

    expect(h.update).toHaveBeenCalledWith({ phone: '02-0000-0000' }, 'tenant_id', 't1', expect.any(Object))
  })
})
