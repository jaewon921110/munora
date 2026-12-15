import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  list: vi.fn(),
  sign: vi.fn(),
  del: vi.fn(),
  save: vi.fn(),
  composited: vi.fn(),
}))

vi.mock('../lib/supabase', () => ({
  supabase: {
    auth: {},
    rpc: vi.fn(),
    from: vi.fn(() => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
    })),
  },
}))

vi.mock('../lib/composites', () => ({
  compositedPhotoIds: (id: string) => h.composited(id),
}))

vi.mock('../lib/photos', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/photos')>()
  return {
    ...actual,
    listPhotos: (id: string) => h.list(id),
    signedUrls: (paths: string[]) => h.sign(paths),
    deletePhoto: (...args: unknown[]) => h.del(...args),
    saveDayNote: (...args: unknown[]) => h.save(...args),
  }
})

import { useConsultPhotos } from './consultPhotos'
import { useSession } from './session'

const photo = (id: string) => ({ id, day: '2026-12-14', width: 10, height: 10, createdBy: 'u', createdAt: '2026-12-14T01:00:00Z' })

beforeEach(() => {
  setActivePinia(createPinia())
  useSession()
  h.list.mockReset()
  h.sign.mockReset()
  h.del.mockReset()
  h.save.mockReset()
  h.composited.mockReset().mockResolvedValue(new Set())
})

describe('상담 사진 스토어', () => {
  it('서명 주소를 못 받은 썸네일은 못 불러온 것으로 둔다', async () => {
    h.list.mockResolvedValue({ photos: [photo('p1'), photo('p2')], notes: [] })
    // p2만 주소를 받지 못한다
    h.sign.mockImplementation(async (paths: string[]) => new Map(paths.filter((p) => p.includes('/p1.')).map((p) => [p, 'https://x'])))
    const store = useConsultPhotos()
    await store.open('c1', 't1')
    expect(store.isBroken(store.pathOf('p2', true))).toBe(true)
    expect(store.isBroken(store.pathOf('p1', true))).toBe(false)
  })

  it('삭제가 되었으면 다시 읽기가 실패해도 그 사진을 목록에서 뺀다', async () => {
    h.list.mockResolvedValueOnce({ photos: [photo('p1'), photo('p2')], notes: [] })
    h.sign.mockResolvedValue(new Map())
    const store = useConsultPhotos()
    await store.open('c1', 't1')
    h.del.mockResolvedValue(undefined)
    h.list.mockRejectedValueOnce(new Error('network'))
    await store.remove('p1')
    expect(store.photos.map((p) => p.id)).toEqual(['p2'])
  })

  it('그림이 안 뜰 때 다시 받은 주소가 지금과 같으면 조회 값을 바꿔 다시 요청하게 한다', async () => {
    const same = 'https://x/p1.jpg?token=same'
    h.list.mockResolvedValue({ photos: [photo('p1')], notes: [] })
    h.sign.mockImplementation(async (paths: string[]) => new Map(paths.map((p) => [p, same])))
    const store = useConsultPhotos()
    await store.open('c1', 't1')
    const path = store.pathOf('p1', true)
    expect(store.urlOf(path)).toBe(same)
    // 다시 받은 주소도 같다(같은 초에 받은 토큰)
    h.sign.mockResolvedValue(new Map([[path, same]]))
    await store.imageFailed(path)
    const next = store.urlOf(path)
    expect(next).not.toBe(same)
    expect(next?.startsWith(`${same}&retry=`)).toBe(true)
    expect(store.isBroken(path)).toBe(false)
  })
  it('composite 읽기가 실패해도 사진 목록은 채운다', async () => {
    h.list.mockResolvedValue({ photos: [photo('p1'), photo('p2')], notes: [] })
    h.sign.mockResolvedValue(new Map())
    h.composited.mockRejectedValueOnce(new Error('network'))
    const store = useConsultPhotos()
    await store.open('c1', 't1')
    expect(store.photos.map((p) => p.id)).toEqual(['p1', 'p2'])
    expect(store.composited.size).toBe(0)
  })

  it('배치가 있는 사진 id를 composited에 담는다', async () => {
    h.list.mockResolvedValue({ photos: [photo('p1'), photo('p2')], notes: [] })
    h.sign.mockResolvedValue(new Map())
    h.composited.mockResolvedValue(new Set(['p2']))
    const store = useConsultPhotos()
    await store.open('c1', 't1')
    expect(h.composited).toHaveBeenCalledWith('c1')
    expect(store.composited.has('p2')).toBe(true)
    expect(store.composited.has('p1')).toBe(false)
  })
})