import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanShared, saveBlob } from './platform'

const fs = vi.hoisted(() => ({
  writeFile: vi.fn<(o: { path: string }) => Promise<{ uri: string }>>(async () => ({ uri: 'file://zip' })),
  deleteFile: vi.fn(async () => undefined),
  rmdir: vi.fn(async () => undefined),
  readdir: vi.fn(async (o: { path: string }) => ({ files: o.path === '' ? [{ name: '시공사례_2건.zip' }, { name: 'keep.txt' }] : [{ name: '1-old' }, { name: `${Date.now()}-new` }] })),
}))
const share = vi.hoisted(() => vi.fn(async () => undefined))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true }, registerPlugin: () => ({}) }))
vi.mock('@capacitor/filesystem', () => ({ Directory: { Cache: 'CACHE' }, Encoding: { UTF8: 'utf8' }, Filesystem: fs }))
vi.mock('@capacitor/share', () => ({ Share: { share } }))

const cancelled = async () => {
  throw new DOMException('cancelled', 'AbortError')
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('FileReader', class {
    result = 'data:application/zip;base64,AA=='
    onload: (() => void) | null = null
    readAsDataURL() {
      queueMicrotask(() => this.onload?.())
    }
  })
})

describe('앱의 saveBlob', () => {
  it('이미 취소됐으면 파일을 만들지 않는다', async () => {
    await expect(saveBlob('a.zip', new Blob(['x']), cancelled)).rejects.toMatchObject({ name: 'AbortError' })
    expect(fs.writeFile).not.toHaveBeenCalled()
    expect(share).not.toHaveBeenCalled()
  })

  it('파일을 만든 뒤 확인에 걸리면 지우고 공유 창을 열지 않는다', async () => {
    const check = vi.fn(cancelled).mockResolvedValueOnce(undefined as never)
    await expect(saveBlob('a.zip', new Blob(['x']), check)).rejects.toMatchObject({ name: 'AbortError' })
    expect(fs.deleteFile).toHaveBeenCalledWith({ path: fs.writeFile.mock.calls[0]?.[0].path, directory: 'CACHE' })
    expect(share).not.toHaveBeenCalled()
  })
})

describe('공유 캐시', () => {
  it('같은 이름을 다시 공유해도 앞 파일을 덮지 않는다', async () => {
    await saveBlob('a.zip', new Blob(['x']))
    await saveBlob('a.zip', new Blob(['y']))
    const [first, second] = fs.writeFile.mock.calls.map((c) => c[0].path)
    expect(first).toMatch(/^share\/\d+-[a-f0-9-]+\/a\.zip$/)
    expect(second).not.toBe(first)
  })

  it('공유한 뒤 한 시간이 지나면 앱을 다시 켜지 않아도 지운다', async () => {
    vi.useFakeTimers()
    await saveBlob('a.zip', new Blob(['x']))
    fs.rmdir.mockClear()
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 1000)
    expect(fs.rmdir).toHaveBeenCalledWith({ path: 'share/1-old', directory: 'CACHE', recursive: true })
    vi.useRealTimers()
  })

  it('한 시간 지난 공유 폴더와 예전 버전이 남긴 ZIP을 지운다', async () => {
    await cleanShared()
    expect(fs.rmdir.mock.calls).toEqual([[{ path: 'share/1-old', directory: 'CACHE', recursive: true }]])
    expect(fs.deleteFile.mock.calls).toEqual([[{ path: '시공사례_2건.zip', directory: 'CACHE' }]])
  })
})
