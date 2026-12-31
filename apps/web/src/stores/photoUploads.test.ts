import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ERROR_MESSAGES, NETWORK_ERROR } from '../messages'

const h = vi.hoisted(() => ({
  prepare: vi.fn(),
  create: vi.fn(),
  closed: vi.fn(),
}))

vi.mock('../lib/services', () => ({ retentionClosed: (id: string, signal: AbortSignal) => h.closed(id, signal) }))

vi.mock('../lib/supabase', () => ({ supabase: { auth: {}, from: vi.fn(), rpc: vi.fn() } }))

vi.mock('../lib/photoImage', () => {
  class UnsupportedImageError extends Error {
    constructor() {
      super('지원하지 않는 사진 형식입니다.')
      this.name = 'UnsupportedImageError'
    }
  }
  return { UnsupportedImageError, prepareImage: (file: unknown) => h.prepare(file) }
})

vi.mock('../lib/photos', () => {
  class PhotoError extends Error {
    code: string
    retryable: boolean
    constructor(code: string, retryable: boolean) {
      super(code)
      this.code = code
      this.retryable = retryable
    }
  }
  return { PhotoError, createPhotoUpload: (args: unknown) => h.create(args) }
})

import { UnsupportedImageError } from '../lib/photoImage'
import { PhotoError, type UploadArgs } from '../lib/photos'
import { usePhotoUploads } from './photoUploads'
import { useSession, type SessionMembership } from './session'

// 업로드 한 장을 흉내 낸다. start는 settle이 부를 때까지 기다리고, abort는 대기 중인 start를 aborted로 끝낸다.
interface Fake {
  args: UploadArgs
  start: ReturnType<typeof vi.fn>
  abort: ReturnType<typeof vi.fn>
  discard: ReturnType<typeof vi.fn>
  // 진행 중인 start가 있으면 끝낸다(e가 없으면 성공)
  settle: (e?: unknown) => void
  // 진행 중인 start가 있는지
  running: boolean
}

let fakes: Fake[] = []

function fakeHandle(args: UploadArgs): Fake {
  let finish: ((e?: unknown) => void) | null = null
  const fake: Fake = {
    args,
    start: vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          fake.running = true
          finish = (e) => {
            fake.running = false
            if (e === undefined) resolve()
            else reject(e)
          }
        }),
    ),
    abort: vi.fn(async () => {
      finish?.(new PhotoError('aborted', true))
    }),
    // 취소: 실제 모듈처럼 멈춘 뒤 파일을 지운다(여기서는 호출만 본다)
    discard: vi.fn(async () => {
      await (fake.abort as () => Promise<void>)()
    }),
    settle: (e) => finish?.(e),
    running: false,
  }
  fakes.push(fake)
  return fake
}

// 기다리는 작업이 모두 한 바퀴 돌도록 몇 번 비운다
async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0))
}

function file(name: string): File {
  return new File(['x'], name, { type: 'image/jpeg' })
}

const PREPARED = { full: new Blob(['f']), thumb: new Blob(['t']), width: 10, height: 20 }

const ALL = Object.fromEntries(
  ['cost', 'sign', 'end_consult', 'end_done', 'reopen', 'delete', 'delete_signed', 'crew', 'view_all', 'edit_all', 'members', 'settings', 'stats', 'finance', 'download'].map(
    (k) => [k, true],
  ),
)

function membership(over: Partial<SessionMembership> = {}): SessionMembership {
  return {
    tenantId: 't1',
    tenantName: '샘플 업체',
    role: 'owner',
    canManageMembers: true,
    canEditPricing: true,
    suspended: false,
    displayName: '김사장',
    can: ALL as SessionMembership['can'],
    ...over,
  }
}

// 로그인 상태(u1, 업체 t1)를 세션 스토어에 직접 넣는다
function signIn(over: Partial<SessionMembership> = {}, userId = 'u1') {
  const session = useSession()
  session.user = { id: userId, email: `${userId}@example.com` }
  session.membership = membership(over)
  return session
}

beforeEach(() => {
  fakes = []
  h.prepare.mockReset()
  h.create.mockReset()
  h.closed.mockReset()
  h.closed.mockResolvedValue(false)
  h.prepare.mockImplementation(async () => PREPARED)
  h.create.mockImplementation((args: UploadArgs) => fakeHandle(args))
  // 노드 환경에는 window가 없다. 시험마다 새 대상을 만들어 이전 시험의 리스너가 남지 않게 한다.
  vi.stubGlobal('window', new EventTarget())
  setActivePinia(createPinia())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('usePhotoUploads 대기열', () => {
  it('30개를 넣어도 준비는 동시에 1개, 올리기는 동시에 2개를 넘지 않는다', async () => {
    signIn()
    const store = usePhotoUploads()
    let preparing = 0
    let maxPreparing = 0
    h.prepare.mockImplementation(async () => {
      preparing += 1
      maxPreparing = Math.max(maxPreparing, preparing)
      await Promise.resolve()
      preparing -= 1
      return PREPARED
    })

    store.add(
      'c1',
      Array.from({ length: 30 }, (_, i) => file(`${i}.jpg`)),
    )
    await flush()

    expect(maxPreparing).toBe(1)
    // 핸들은 줄이기가 끝날 때 만들고, 올리기 칸이 비어야 start를 부른다
    expect(fakes.filter((f) => f.start.mock.calls.length > 0)).toHaveLength(2)

    // 하나씩 끝내면서 남은 사진을 모두 올린다
    let guard = 0
    while (store.items.length > 0 && guard++ < 100) {
      expect(fakes.filter((f) => f.running).length).toBeLessThanOrEqual(2)
      const next = fakes.find((f) => f.running)
      if (!next) break
      next.settle()
      await flush()
    }
    expect(store.items).toHaveLength(0)
    expect(store.done.c1).toBe(30)
  })

  it('성공하면 항목이 빠지고 done[consultId]가 1 늘어난다', async () => {
    signIn()
    const store = usePhotoUploads()

    store.add('c1', [file('a.jpg')])
    await flush()
    fakes[0].settle()
    await flush()

    expect(store.items).toHaveLength(0)
    expect(store.done.c1).toBe(1)
  })

  it('UnsupportedImageError인 항목만 failed·retryable false이고 다음 항목은 계속된다', async () => {
    signIn()
    const store = usePhotoUploads()
    h.prepare.mockImplementation(async (f: File) => {
      if (f.name === 'bad.jpg') throw new UnsupportedImageError()
      return PREPARED
    })

    store.add('c1', [file('bad.jpg'), file('good.jpg')])
    await flush()

    const [bad, good] = store.items
    expect(bad).toMatchObject({ status: 'failed', retryable: false, error: ERROR_MESSAGES.unsupported_image })
    expect(good.status).toBe('uploading')
    expect(fakes).toHaveLength(1)
  })

  it('준비가 일반 오류로 실패해도 준비 칸을 비우고 다음 항목을 계속한다', async () => {
    signIn()
    const store = usePhotoUploads()
    h.prepare.mockImplementation(async (f: File) => {
      if (f.name === 'boom.jpg') throw new Error('boom')
      return PREPARED
    })

    store.add('c1', [file('boom.jpg'), file('ok.jpg')])
    await flush()

    const [boom, ok] = store.items
    expect(boom).toMatchObject({ status: 'failed', retryable: true })
    expect(ok.status).toBe('uploading')
  })

  it('retryable 실패는 retry에서 같은 handle의 start를 다시 부른다', async () => {
    signIn()
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg')])
    await flush()
    fakes[0].settle(new PhotoError('network', true))
    await flush()

    expect(store.items[0]).toMatchObject({ status: 'failed', retryable: true, error: NETWORK_ERROR })

    store.retry(store.items[0].id)
    await flush()

    expect(h.create).toHaveBeenCalledTimes(1)
    expect(fakes[0].start).toHaveBeenCalledTimes(2)
  })

  it('retryable 실패는 window의 online 이벤트에서 같은 handle의 start를 다시 부른다', async () => {
    signIn()
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg')])
    await flush()
    fakes[0].settle(new PhotoError('network', true))
    await flush()

    window.dispatchEvent(new Event('online'))
    await flush()

    expect(fakes[0].start).toHaveBeenCalledTimes(2)
  })

  it('retryable false 실패는 online 이벤트에서 다시 시작하지 않는다', async () => {
    signIn()
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg')])
    await flush()
    fakes[0].settle(new PhotoError('forbidden', false))
    await flush()

    window.dispatchEvent(new Event('online'))
    await flush()

    expect(store.items[0]).toMatchObject({ status: 'failed', retryable: false, error: ERROR_MESSAGES.upload_denied })
    expect(fakes[0].start).toHaveBeenCalledTimes(1)
  })

  it('cancel은 올라간 파일 정리까지 하는 discard를 부르고 항목을 지운다', async () => {
    signIn()
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg')])
    await flush()

    await store.cancel(store.items[0].id)

    expect(fakes[0].discard).toHaveBeenCalledTimes(1)
    expect(store.items).toHaveLength(0)
    expect(store.done.c1).toBeUndefined()
  })

  it('올리기 작업에는 사진을 고른 순간의 사용자를 넘긴다', async () => {
    const session = signIn()
    const userId = session.user?.id
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg')])
    await flush()

    expect(h.create).toHaveBeenCalledWith(expect.objectContaining({ userId }))
  })

  it('사용자나 업체가 바뀌면 전부 abort하고 비운다', async () => {
    const session = signIn()
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg'), file('b.jpg')])
    await flush()

    session.membership = membership({ tenantId: 't2' })

    expect(fakes[0].abort).toHaveBeenCalled()
    expect(fakes[1].abort).toHaveBeenCalled()
    expect(store.items).toHaveLength(0)
  })

  it('로그아웃하면 전부 abort하고 비운다', async () => {
    const session = signIn()
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg')])
    await flush()

    session.user = null

    expect(fakes[0].abort).toHaveBeenCalled()
    expect(fakes[0].discard).not.toHaveBeenCalled() // 로그아웃 뒤에는 지울 권한이 없다
    expect(store.items).toHaveLength(0)
  })

  it('비운 뒤 끝난 이전 작업은 목록을 되살리지 않는다', async () => {
    const session = signIn()
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg')])
    await flush()

    session.user = { id: 'u9', email: 'u9@example.com' }
    fakes[0].settle()
    await flush()

    expect(store.items).toHaveLength(0)
    expect(store.done.c1).toBeUndefined()
  })

  it('취소해도 이전 올리기 start가 끝나기 전에는 올리기 칸을 비우지 않는다', async () => {
    signIn()
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg'), file('b.jpg'), file('c.jpg')])
    await flush()
    // 썸네일 올리기처럼 끊을 수 없는 start는 abort 뒤에도 돈다
    fakes[0].abort.mockImplementationOnce(async () => undefined)

    await store.cancel(store.items[0].id)
    await flush()
    expect(fakes[2].start).not.toHaveBeenCalled()

    fakes[0].settle(new PhotoError('aborted', true))
    await flush()
    expect(fakes[2].start).toHaveBeenCalledTimes(1)
  })

  it('사용자가 바뀌어도 이전 올리기 start가 끝나기 전에는 올리기 칸을 비우지 않는다', async () => {
    const session = signIn()
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg'), file('b.jpg')])
    await flush()
    fakes[0].abort.mockImplementationOnce(async () => undefined)
    fakes[1].abort.mockImplementationOnce(async () => undefined)

    session.user = { id: 'u9', email: 'u9@example.com' }
    store.add('c1', [file('c.jpg')])
    await flush()
    expect(fakes[2].start).not.toHaveBeenCalled()

    fakes[0].settle(new PhotoError('aborted', true))
    await flush()
    expect(fakes[2].start).toHaveBeenCalledTimes(1)
  })

  it('준비된 사진은 올리기 칸을 기다리며 두 장을 넘겨 쌓이지 않는다', async () => {
    signIn()
    const store = usePhotoUploads()
    store.add(
      'c1',
      Array.from({ length: 30 }, (_, i) => file(`${i}.jpg`)),
    )
    await flush()
    // 올리기 두 장이 도는 동안 준비는 두 장 더(대기 두 장) 해 둔 네 장에서 멈춘다
    expect(h.prepare).toHaveBeenCalledTimes(4)
    expect(store.items.filter((i) => i.status === 'waiting')).toHaveLength(28)
  })

  it('다시 올리려고 남겨 둔 실패 항목은 뒤 항목을 막지 않는다', async () => {
    signIn()
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg'), file('b.jpg'), file('c.jpg')])
    await flush()
    fakes[0].settle(new PhotoError('network', true))
    await flush()

    expect(store.items[0]).toMatchObject({ status: 'failed', retryable: true })
    expect(fakes[2].start).toHaveBeenCalledTimes(1)
  })

  it('항목이 있으면 beforeunload를 막고, 없으면 막지 않는다', async () => {
    signIn()
    const store = usePhotoUploads()

    const idle = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(idle)
    expect(idle.defaultPrevented).toBe(false)

    store.add('c1', [file('a.jpg')])
    await flush()

    const busy = new Event('beforeunload', { cancelable: true })
    // 브라우저가 대화상자를 띄우려면 returnValue를 정해 둬야 한다(ConsultPage와 같은 방식)
    Object.defineProperty(busy, 'returnValue', { value: undefined, writable: true, configurable: true })
    window.dispatchEvent(busy)
    expect(busy.defaultPrevented).toBe(true)
    expect(busy.returnValue).toBe('')
  })
})

describe('AS 사진의 보존 만료 확인', () => {
  it('만료된 상담이면 파일을 올리지 않고 다시 시도도 없다', async () => {
    signIn()
    h.closed.mockResolvedValue(true)
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg')], 's1')
    await flush()
    expect(fakes[0]?.start).not.toHaveBeenCalled()
    expect(store.items[0]).toMatchObject({ status: 'failed', error: ERROR_MESSAGES.retention_expired, retryable: false })
  })

  it('확인하지 못하면 올리지 않고 다시 시도할 수 있게 남긴다', async () => {
    signIn()
    h.closed.mockRejectedValueOnce(new Error(NETWORK_ERROR))
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg')], 's1')
    await flush()
    expect(fakes[0]?.start).not.toHaveBeenCalled()
    expect(store.items[0]).toMatchObject({ status: 'failed', retryable: true })
    store.retry(store.items[0]?.id ?? '')
    await flush()
    expect(fakes[0]?.start).toHaveBeenCalledTimes(1)
  })

  it('확인을 기다리는 사이 계정이 바뀌면 올리지 않는다', async () => {
    const session = signIn()
    let answer: (closed: boolean) => void = () => undefined
    h.closed.mockImplementation(() => new Promise<boolean>((resolve) => (answer = resolve)))
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg')], 's1')
    await flush()
    session.user = { id: 'u2', email: 'u2@example.com' }
    answer(false)
    await flush()
    expect(fakes[0]?.start).not.toHaveBeenCalled()
    expect(store.items).toEqual([])
  })

  // 응답이 없는 조회. 신호가 끊기면 postgrest처럼 실패한다
  const hang = (_: string, signal: AbortSignal) => new Promise<boolean>((_r, reject) => signal.addEventListener('abort', () => reject(new Error('AbortError'))))

  it('취소하면 만료 조회를 끊어 올리기 칸을 돌려준다', async () => {
    signIn()
    h.closed.mockImplementation(hang)
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg'), file('b.jpg')], 's1')
    await flush()
    store.add('c1', [file('c.jpg')])
    await flush()
    expect(fakes[2]?.start).not.toHaveBeenCalled()
    for (const item of store.items.slice(0, 2)) await store.cancel(item.id)
    await flush()
    expect(fakes[2]?.start).toHaveBeenCalledTimes(1)
  })

  it('만료 조회가 응답하지 않으면 끊고 다시 시도할 수 있게 남긴다', async () => {
    signIn()
    h.closed.mockImplementation(hang)
    vi.useFakeTimers()
    try {
      const store = usePhotoUploads()
      store.add('c1', [file('a.jpg')], 's1')
      await vi.advanceTimersByTimeAsync(10_000)
      expect(store.items[0]).toMatchObject({ status: 'failed', error: NETWORK_ERROR, retryable: true })
    } finally {
      vi.useRealTimers()
    }
  })

  it('AS가 아닌 사진은 묻지 않는다', async () => {
    signIn()
    const store = usePhotoUploads()
    store.add('c1', [file('a.jpg')])
    await flush()
    expect(h.closed).not.toHaveBeenCalled()
    expect(fakes[0]?.start).toHaveBeenCalledTimes(1)
  })
})
