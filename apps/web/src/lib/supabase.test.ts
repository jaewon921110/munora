import { afterEach, describe, expect, it, vi } from 'vitest'

// 로그인은 앱의 signIn·signUp과 저장된 세션으로만 생긴다. 링크에 실린 토큰은 어디에 있든 세션이 되지 않는다.
const jwtPart = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '')
const TOKEN = `${jwtPart({ alg: 'HS256' })}.${jwtPart({ sub: 'u1', exp: 4102444800 })}.sig`
const TOKENS = `access_token=${TOKEN}&refresh_token=r&expires_in=3600&token_type=bearer`

async function open(search: string, hash: string) {
  const location = { pathname: '/', search, hash, href: `http://localhost/${search}${hash}` }
  const history = {
    state: null,
    replaceState: (_state: unknown, _title: string, url: string) => {
      location.hash = ''
      location.href = `http://localhost${url}`
    },
  }
  const stored = new Map<string, string>()
  const fetch = vi.fn(async () => Response.json({ id: 'u1', aud: 'authenticated' }))
  vi.stubGlobal('location', location)
  vi.stubGlobal('history', history)
  vi.stubGlobal('window', { location, history, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('document', { visibilityState: 'visible' })
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  })
  vi.stubGlobal('fetch', fetch)
  vi.stubEnv('VITE_SUPABASE_URL', 'http://localhost:54321')
  vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-test-key')

  const { supabase } = await import('./supabase')
  const { data } = await supabase.auth.getSession()
  return { session: data.session, fetch, location }
}

describe('supabase 클라이언트와 주소의 토큰', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.resetModules()
  })

  it('해시의 토큰은 세션이 되지 않고 주소에서 지워진다', async () => {
    const { session, fetch, location } = await open('', `#${TOKENS}`)

    expect(session).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
    expect(location.hash).toBe('')
  })

  it('쿼리의 토큰도 세션이 되지 않는다', async () => {
    const { session, fetch } = await open(`?${TOKENS}`, '')

    expect(session).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })
})
