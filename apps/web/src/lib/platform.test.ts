import { afterEach, describe, expect, it, vi } from 'vitest'
import { webOrigin } from './platform'

const fsMock = vi.hoisted(() => ({
  rmdir: vi.fn(() => Promise.resolve()),
  deleteFile: vi.fn(() => Promise.resolve()),
  writeFile: vi.fn(() => Promise.resolve({ uri: 'file://a' })),
  readdir: vi.fn((o: { path: string }) =>
    Promise.resolve({
      files: o.path === '' ? [{ name: '정산-2026-11.csv' }, { name: 'munora-composite.jpg' }, { name: 'share' }] : [{ name: '1' }, { name: `${Date.now()}-abc` }],
    }),
  ),
}))
const pdf = vi.hoisted(() => vi.fn(() => Promise.resolve({ uri: 'file://doc.pdf' })))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true }, registerPlugin: () => ({ pdf }) }))
vi.mock('@capacitor/filesystem', () => ({ Directory: { Cache: 'CACHE' }, Encoding: { UTF8: 'utf8' }, Filesystem: fsMock }))
vi.mock('@capacitor/share', () => ({ Share: { share: vi.fn(() => Promise.resolve()) } }))

afterEach(() => vi.unstubAllEnvs())
afterEach(() => vi.unstubAllGlobals())

describe('webOrigin', () => {
  it('웹은 지금 열린 주소를 쓴다', () => {
    vi.stubGlobal('location', { origin: 'https://app.test' })
    expect(webOrigin()).toBe('https://app.test')
  })

  it('설정값에 공백이 섞여도 링크에 쓸 수 있는 오리진을 준다', () => {
    vi.stubGlobal('location', { origin: 'https://localhost' })
    vi.stubEnv('VITE_PUBLIC_WEB_URL', 'https://web.test ')
    expect(webOrigin()).toBe('https://web.test')
  })

  it('앱 빌드에 넣은 웹 주소가 있으면 그 주소를 쓴다(앱의 https://localhost는 고객에게 보낼 수 없다)', () => {
    vi.stubGlobal('location', { origin: 'https://localhost' })
    vi.stubEnv('VITE_PUBLIC_WEB_URL', 'https://web.test/')
    expect(webOrigin()).toBe('https://web.test')
  })
})

describe('앱에서 공유하는 파일', () => {
  it('한 시간 지난 공유 파일만 지우고, 새 파일은 새 폴더에 쓴다', async () => {
    const { saveTextFile } = await import('./platform')

    await saveTextFile('a.csv', 'x', 'text/csv')

    // 예전 버전이 캐시 바로 아래에 남긴 파일도 지운다
    expect(fsMock.deleteFile.mock.calls).toEqual([
      [{ path: '정산-2026-11.csv', directory: 'CACHE' }],
      [{ path: 'munora-composite.jpg', directory: 'CACHE' }],
    ])
    expect(fsMock.rmdir).toHaveBeenCalledTimes(1)
    expect(fsMock.rmdir).toHaveBeenCalledWith({ path: 'share/1', directory: 'CACHE', recursive: true })
    expect(fsMock.writeFile).toHaveBeenCalledWith(expect.objectContaining({ path: expect.stringMatching(/^share\/\d+-[a-f0-9-]+\/a\.csv$/), recursive: true }))
  })
})

describe('서명본 공유', () => {
  it('앱은 문서를 PDF로 만들어 공유 창에 넘긴다', async () => {
    const { shareDocument } = await import('./platform')
    const { Share } = await import('@capacitor/share')

    await shareDocument('<p>견적</p>', '견적서_Q-1')

    expect(pdf).toHaveBeenCalledWith({ html: '<p>견적</p>', name: '견적서_Q-1', path: expect.stringMatching(/^share\/\d+-[a-f0-9-]+\/견적서_Q-1\.pdf$/) })
    expect(Share.share).toHaveBeenCalledWith({ files: ['file://doc.pdf'] })
  })
})
