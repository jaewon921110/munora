import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  registration: null as null | ((t: { value: string }) => Promise<void>),
  registrationError: null as null | (() => void),
  unregister: vi.fn(async () => {}),
  register: vi.fn(async () => {}),
  removeAll: vi.fn(async () => {}),
  rpc: vi.fn(async () => ({ error: null })),
}))
vi.mock('@capacitor/push-notifications', () => ({
  PushNotifications: {
    removeAllListeners: async () => { await h.removeAll(); h.registration = null },
    addListener: async (name: string, fn: (t: { value: string }) => Promise<void>) => {
      if (name === 'registration') h.registration = fn
      if (name === 'registrationError') h.registrationError = fn as unknown as () => void
    },
    checkPermissions: async () => ({ receive: 'granted' }),
    register: h.register,
    unregister: h.unregister,
  },
}))
vi.mock('./platform', () => ({ isApp: true }))
vi.mock('./supabase', () => ({ supabase: { rpc: h.rpc, functions: { invoke: vi.fn() } } }))

const kept = new Map<string, string>()
let push: typeof import('./push')

beforeAll(async () => {
  vi.stubEnv('VITE_PUSH', '1')
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  })
  push = await import('./push')
})

beforeEach(() => {
  kept.clear()
  vi.clearAllMocks()
})

describe('기기 알림 등록', () => {
  it('이번에 켠 뒤 등록 이벤트가 오기 전에 로그아웃해도 지난 토큰을 지운다', async () => {
    await push.startPush(() => {})
    await h.registration?.({ value: 'tok' })
    await push.startPush(() => {})
    await push.stopPush()
    expect(h.rpc).toHaveBeenLastCalledWith('push_token_drop', { p_token: 'tok' })
    expect(h.unregister).toHaveBeenCalled()
    expect(kept.size).toBe(0)
  })

  it('기기 토큰을 못 버리면 남겨 두고 다음에 다시 한다', async () => {
    await push.startPush(() => {})
    await h.registration?.({ value: 'tok' })
    h.unregister.mockRejectedValueOnce(new Error('offline'))
    await push.stopPush()
    expect(kept.size).toBe(1)
    await push.stopPush()
    expect(h.unregister).toHaveBeenCalledTimes(2)
    expect(kept.size).toBe(0)
  })

  it('로그아웃 뒤에 도착한 등록은 저장하지 않는다', async () => {
    await push.startPush(() => {})
    const late = h.registration
    await push.stopPush()
    expect(late).not.toBeNull()
    await late?.({ value: 'late' })
    expect(h.rpc).not.toHaveBeenCalled()
    expect(kept.size).toBe(0)
  })

  it('저장해 둔 토큰이 없어도(옛 판에서 등록한 기기) 기기의 토큰은 버린다', async () => {
    await push.stopPush()
    expect(h.unregister).toHaveBeenCalled()
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('저장 중인 등록이 끝난 뒤에 서버 등록을 지운다', async () => {
    let release: () => void = () => undefined
    h.rpc.mockImplementationOnce(() => new Promise((r) => (release = () => r({ error: null }))))
    await push.startPush(() => {})
    const saving = h.registration?.({ value: 'tok' })
    await new Promise((r) => setTimeout(r))
    const stopping = push.stopPush()
    await new Promise((r) => setTimeout(r))
    expect(h.rpc).toHaveBeenCalledTimes(1)
    release()
    await Promise.all([saving, stopping])
    expect(h.rpc).toHaveBeenLastCalledWith('push_token_drop', { p_token: 'tok' })
  })

  it('앞 단계가 실패해도 기기의 토큰은 버린다', async () => {
    await push.startPush(() => {})
    await h.registration?.({ value: 'tok' })
    h.removeAll.mockRejectedValueOnce(new Error('x'))
    h.rpc.mockRejectedValueOnce(new Error('offline'))
    await push.stopPush()
    expect(h.unregister).toHaveBeenCalled()
    expect(kept.size).toBe(0)
  })

  it('앞 계정의 해제가 끝나기 전에 다시 로그인하면, 해제 뒤에 등록한다', async () => {
    await push.startPush(() => {})
    await h.registration?.({ value: 'old' })
    const order: string[] = []
    let release: () => void = () => undefined
    h.unregister.mockImplementationOnce(() => new Promise<void>((r) => (release = () => { order.push('unregister'); r() })))
    h.register.mockImplementation(async () => void order.push('register'))
    const stopping = push.stopPush()
    const starting = push.startPush(() => {})
    await new Promise((r) => setTimeout(r))
    expect(order).toEqual([])
    release()
    await Promise.all([stopping, starting])
    expect(order).toEqual(['unregister', 'register'])
    expect(h.registration).not.toBeNull()
  })

  it('기기 저장소에 못 남겨도 서버에는 등록한다', async () => {
    await push.startPush(() => {})
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('quota') })
    await h.registration?.({ value: 'tok' })
    expect(h.rpc).toHaveBeenCalledWith('push_token_save', { p_token: 'tok' })
  })

  it('끝내지 못한 등록만 연결이 돌아오면 다시 한다', async () => {
    await push.startPush(() => {})
    h.rpc.mockResolvedValueOnce({ error: { code: 'x' } } as never)
    await h.registration?.({ value: 'tok' })
    await push.retryPush()
    expect(h.register).toHaveBeenCalledTimes(2)
    await h.registration?.({ value: 'tok' })
    await push.retryPush()
    expect(h.register).toHaveBeenCalledTimes(2)
    // 기기가 토큰을 못 받은 경우
    h.registrationError?.()
    await push.retryPush()
    expect(h.register).toHaveBeenCalledTimes(3)
  })

  it('저장 호출이 던져도 다시 할 일로 남긴다', async () => {
    await push.startPush(() => {})
    h.rpc.mockRejectedValueOnce(new Error('offline'))
    await h.registration?.({ value: 'tok' })
    await push.retryPush()
    expect(h.register).toHaveBeenCalledTimes(2)
  })

  it('끝내지 못한 해제도 다시 하되, 그사이 로그인했으면 하지 않는다', async () => {
    await push.startPush(() => {})
    h.unregister.mockRejectedValueOnce(new Error('offline'))
    await push.stopPush()
    await push.retryPush()
    expect(h.unregister).toHaveBeenCalledTimes(2)
    await push.retryPush()
    expect(h.unregister).toHaveBeenCalledTimes(2)

    h.unregister.mockRejectedValueOnce(new Error('offline'))
    const stopping = push.stopPush()
    await push.startPush(() => {})
    await stopping
    await push.retryPush()
    expect(h.unregister).toHaveBeenCalledTimes(3)
  })
})
