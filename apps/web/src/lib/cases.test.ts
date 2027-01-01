import { beforeEach, describe, expect, it, vi } from 'vitest'
import { coverOf, downloadCases, spread, type Case } from './cases'

const h = vi.hoisted(() => ({
  user: 'a',
  save: vi.fn<(name: string, blob: Blob, check: () => Promise<void>) => Promise<void>>(),
  zipped: () => {},
  allowed: true,
  session: () => {},
}))
vi.mock('./zip', () => ({
  zip: () => {
    h.zipped()
    return new Blob()
  },
}))
vi.mock('./supabase', () => ({
  supabase: {
    auth: {
      getSession: async () => {
        h.session()
        return { data: { session: { user: { id: h.user } } } }
      },
    },
  },
}))
vi.mock('./photos', () => ({
  photoPath: (t: string, c: string, id: string) => `${t}/${c}/${id}.jpg`,
  signedUrls: async (paths: string[]) => new Map(paths.map((p) => [p, `https://x.test/${p}`])),
}))
vi.mock('./platform', () => ({ saveBlob: h.save }))

const CASE: Case = {
  consultId: 'c',
  customerName: '김고객',
  doneOn: '2026-12-01',
  place: { label: '역삼동 주택', complex: null, query: '역삼동' },
  doorTypes: [],
  photos: [{ id: 'p', day: '2026-12-01', serviceId: null }],
}
const answer = () => new Response(new Uint8Array([1]))
const run = (signal = new AbortController().signal) => downloadCases('t', [CASE], () => undefined, { userId: 'a', signal, allowed: async () => h.allowed })

beforeEach(() => {
  h.user = 'a'
  h.allowed = true
  h.zipped = () => {}
  h.session = () => {}
  h.save.mockReset().mockResolvedValue(undefined)
  vi.stubGlobal('fetch', vi.fn(async () => answer()))
})

describe('downloadCases 취소', () => {
  it('그대로면 저장한다', async () => {
    await run()
    expect(h.save).toHaveBeenCalledTimes(1)
  })

  it('사진을 받는 중에 취소하면 저장하지 않는다', async () => {
    const controller = new AbortController()
    vi.stubGlobal('fetch', vi.fn(async () => {
      controller.abort()
      return answer()
    }))
    await expect(run(controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(h.save).not.toHaveBeenCalled()
  })

  it('앱이 알기 전에 로그인 계정이 바뀌어도 저장하지 않는다', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      h.user = 'b'
      return answer()
    }))
    await expect(run()).rejects.toMatchObject({ name: 'AbortError' })
    expect(h.save).not.toHaveBeenCalled()
  })

  it('ZIP을 묶는 동안 계정이 바뀌어도 저장하지 않는다', async () => {
    h.zipped = () => (h.user = 'b')
    await expect(run()).rejects.toMatchObject({ name: 'AbortError' })
    expect(h.save).not.toHaveBeenCalled()
  })

  it('권한 조회에 ZIP에 담는 상담을 넘긴다', async () => {
    const allowed = vi.fn<(consultIds: string[]) => Promise<boolean>>(async () => true)
    await downloadCases('t', [CASE], () => undefined, { userId: 'a', signal: new AbortController().signal, allowed })
    expect(allowed).toHaveBeenCalledWith(['c'])
  })

  it('권한이 이미 회수됐으면 사진을 받지 않는다', async () => {
    h.allowed = false
    await expect(run()).rejects.toThrow('forbidden')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('받는 동안 권한이 회수되면 저장하지 않는다', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      h.allowed = false
      return answer()
    }))
    await expect(run()).rejects.toThrow()
    expect(h.save).not.toHaveBeenCalled()
  })

  it('저장 직전의 마지막 대기는 권한 조회다', async () => {
    // 뒤에 세션 갱신처럼 오래 걸리는 대기가 있으면 그사이의 회수를 놓친다
    const log: string[] = []
    h.session = () => log.push('session')
    h.save.mockImplementation(async () => void log.push('save'))
    await downloadCases('t', [CASE], () => undefined, { userId: 'a', signal: new AbortController().signal, allowed: async () => log.push('allowed') > 0 })
    expect(log.slice(-2)).toEqual(['allowed', 'save'])
  })

  it('저장 직전 확인도 함께 넘긴다', async () => {
    await run()
    const check = h.save.mock.calls[0]?.[2] as () => Promise<void>
    h.user = 'b'
    await expect(check()).rejects.toMatchObject({ name: 'AbortError' })
  })
})

describe('지도 핀', () => {
  const made = (consultId: string, ...photos: [string, string | null][]) =>
    ({ consultId, photos: photos.map(([id, serviceId]) => ({ id, day: '2026-12-31', serviceId })) }) as Case

  it('대표 사진은 가장 최근 사례의 AS가 아닌 마지막 사진이다', () => {
    const list = [made('as-only', ['x', 's']), made('new', ['a', null], ['b', null], ['c', 's']), made('old', ['d', null])]
    expect(coverOf(list)).toEqual({ consultId: 'new', photoId: 'b' })
    expect(coverOf([made('as-only', ['x', 's'])])).toBeUndefined()
  })

  it('같은 좌표의 핀만 가운데를 맞춰 옆으로 벌린다', () => {
    expect(spread(['a', 'b', 'a', 'a'], 60)).toEqual([-60, 0, 0, 60])
    expect(spread(['a', 'a'], 60)).toEqual([-30, 30])
  })
})
