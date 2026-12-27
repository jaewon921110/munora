import { afterEach, describe, expect, it, vi } from 'vitest'
import { webOrigin } from './platform'

afterEach(() => vi.unstubAllEnvs())
afterEach(() => vi.unstubAllGlobals())

describe('webOrigin', () => {
  it('웹은 지금 열린 주소를 쓴다', () => {
    vi.stubGlobal('location', { origin: 'https://app.test' })
    expect(webOrigin()).toBe('https://app.test')
  })

  it('앱 빌드에 넣은 웹 주소가 있으면 그 주소를 쓴다(앱의 https://localhost는 고객에게 보낼 수 없다)', () => {
    vi.stubGlobal('location', { origin: 'https://localhost' })
    vi.stubEnv('VITE_PUBLIC_WEB_URL', 'https://web.test/')
    expect(webOrigin()).toBe('https://web.test')
  })
})
