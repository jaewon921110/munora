import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ list: vi.fn(), remove: vi.fn(), signMs: 0 }))
vi.mock('./supabase', () => ({
  supabase: {
    storage: {
      from: () => ({
        list: h.list,
        remove: h.remove,
        createSignedUrls: async (paths: string[]) => {
          if (h.signMs > 0) await new Promise((r) => setTimeout(r, h.signMs))
          return { data: paths.map((path) => ({ path, signedUrl: `url:${path}` })), error: null }
        },
      }),
    },
  },
}))
vi.mock('./photoImage', () => ({ prepareImage: vi.fn() }))

import { clearOptionImages, loadOptionImages, optionImages, removeOptionImage } from './optionImages'

const files = { data: [{ name: 'o1' }], error: null }

describe('옵션 그림 주소', () => {
  beforeEach(() => void h.list.mockReset())

  it('업체를 바꾼 뒤 읽기에 실패해도 앞 업체의 그림이 남지 않는다', async () => {
    h.list.mockResolvedValueOnce(files)
    await loadOptionImages('t1')
    expect(optionImages.value).toEqual({ o1: 'url:t1/o1' })
    h.list.mockResolvedValueOnce({ data: null, error: new Error('x') })
    await expect(loadOptionImages('t2')).rejects.toThrow('x')
    expect(optionImages.value).toEqual({})
  })

  it('늦게 온 앞 업체의 응답은 버린다', async () => {
    let release: (value: unknown) => void = () => undefined
    h.list.mockReturnValueOnce(new Promise((r) => (release = r))).mockResolvedValueOnce(files)
    const first = loadOptionImages('t1')
    await loadOptionImages('t2')
    release(files)
    await first
    expect(optionImages.value).toEqual({ o1: 'url:t2/o1' })
  })

  it('로그아웃하면 비우고, 그 전에 부른 읽기의 응답도 버린다', async () => {
    h.list.mockResolvedValueOnce(files)
    await loadOptionImages('t1')
    let release: (value: unknown) => void = () => undefined
    h.list.mockReturnValueOnce(new Promise((r) => (release = r)))
    const late = loadOptionImages('t1')
    clearOptionImages()
    expect(optionImages.value).toEqual({})
    release(files)
    await late
    expect(optionImages.value).toEqual({})
  })

  it('주소가 만료되기 전에 다시 받고, 로그아웃하면 멈춘다', async () => {
    vi.useFakeTimers()
    h.list.mockResolvedValue(files)
    await loadOptionImages('t1')
    await vi.advanceTimersByTimeAsync(50 * 60_000)
    expect(h.list).toHaveBeenCalledTimes(2)
    clearOptionImages()
    await vi.advanceTimersByTimeAsync(50 * 60_000)
    expect(h.list).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  it('갱신에 실패하면 곧 다시 하고, 만료된 주소는 치운다', async () => {
    vi.useFakeTimers()
    h.list.mockResolvedValueOnce(files).mockResolvedValue({ data: null, error: new Error('x') })
    await loadOptionImages('t1')
    await vi.advanceTimersByTimeAsync(50 * 60_000)
    expect(h.list).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(h.list).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(9 * 60_000)
    expect(optionImages.value).toEqual({})
    clearOptionImages()
    vi.useRealTimers()
  })

  it('서명 응답이 늦어도 요청한 때부터 한 시간이 지나면 치운다', async () => {
    vi.useFakeTimers()
    h.signMs = 2 * 60_000
    h.list.mockResolvedValueOnce(files).mockResolvedValue({ data: null, error: new Error('x') })
    const loading = loadOptionImages('t1')
    await vi.advanceTimersByTimeAsync(h.signMs)
    await loading
    h.signMs = 0
    await vi.advanceTimersByTimeAsync(58 * 60_000 - 1)
    expect(optionImages.value).toEqual({ o1: 'url:t1/o1' })
    await vi.advanceTimersByTimeAsync(1)
    expect(optionImages.value).toEqual({})
    clearOptionImages()
    vi.useRealTimers()
  })

  it('계정이 바뀐 뒤에 끝난 업로드·삭제는 새 화면의 그림을 건드리지 않는다', async () => {
    h.list.mockResolvedValue(files)
    let release: (value: unknown) => void = () => undefined
    h.remove.mockReturnValueOnce(new Promise((r) => (release = r)))
    const removing = removeOptionImage('t1', 'o1')
    clearOptionImages()
    await loadOptionImages('t2')
    release({ error: null })
    await removing
    expect(h.list).toHaveBeenCalledTimes(1)
    expect(optionImages.value).toEqual({ o1: 'url:t2/o1' })
    clearOptionImages()
  })
})
