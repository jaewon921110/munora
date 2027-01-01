import { describe, expect, it, vi } from 'vitest'
import { notice, pushSchedule, type PushDeps, type PushTarget } from './push.ts'

const ID = '11111111-1111-4111-8111-111111111111'
const TARGET: PushTarget = { kind: 'install', onDate: '2027-03-02', atTime: '14:00', cancelled: false, tokens: ['a', 'gone'], removedTokens: ['b'] }

const request = (auth: string | null, payload: unknown = { scheduleId: ID }) =>
  new Request('http://x/push-schedule', { method: 'POST', headers: auth ? { Authorization: `Bearer ${auth}` } : {}, body: JSON.stringify(payload) })

const decode = (part: string) => Uint8Array.from(atob(part.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0))

async function setup(over: Partial<PushDeps> = {}) {
  const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey))
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der))}\n-----END PRIVATE KEY-----\n`
  const calls: { url: string; init: RequestInit }[] = []
  const deps: PushDeps = {
    verifyToken: async (t) => (t === 'good' ? 'u1' : null),
    target: vi.fn(async () => TARGET),
    drop: vi.fn(async () => {}),
    account: { project_id: 'p1', client_email: 'svc@p1.test', private_key: pem },
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      if (String(url).includes('oauth2')) return new Response('{"access_token":"at"}')
      return new Response('{}', { status: String(init.body).includes('"gone"') ? 404 : 200 })
    }) as typeof fetch,
    now: () => 1_800_000_000_000,
    ...over,
  }
  return { deps, calls, publicKey: pair.publicKey }
}

describe('일정 알림 함수', () => {
  it('서비스 계정으로 서명해 토큰을 받고, 기기마다 보내고, 없는 기기는 지운다', async () => {
    const { deps, calls, publicKey } = await setup()
    const res = await pushSchedule(request('good'), deps)
    expect(await res.json()).toEqual({ sent: 2 })
    expect(deps.drop).toHaveBeenCalledWith('gone')
    expect(deps.target).toHaveBeenCalledWith('u1', ID, [])

    const [head, claims, signature] = String((calls[0].init.body as URLSearchParams).get('assertion')).split('.')
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, decode(signature), new TextEncoder().encode(`${head}.${claims}`))
    expect(ok).toBe(true)
    expect(calls[1].url).toBe('https://fcm.googleapis.com/v1/projects/p1/messages:send')
    expect(String(calls[3].init.body)).toContain('담당에서 빠졌습니다')
  })

  it('로그인 없이는 대상을 읽지 않는다', async () => {
    const { deps } = await setup()
    expect((await pushSchedule(request(null), deps)).status).toBe(401)
    expect((await pushSchedule(request('bad'), deps)).status).toBe(401)
    expect(deps.target).not.toHaveBeenCalled()
  })

  it('잘못된 본문, 고칠 수 없는 일정, 설정 전', async () => {
    const { deps } = await setup({ target: async () => null })
    expect((await pushSchedule(request('good', { scheduleId: 'x' }), deps)).status).toBe(400)
    expect((await pushSchedule(request('good'), deps)).status).toBe(404)
    const off = await setup({ account: null })
    expect(await (await pushSchedule(request('good'), off.deps)).json()).toEqual({ sent: 0, configured: false })
    expect(off.calls).toEqual([])
  })

  it('알림 문구에는 종류와 날짜만 있다', () => {
    expect(notice(TARGET, false)).toEqual({ title: '시공 일정을 확인해 주세요', body: '3월 2일 14:00' })
    expect(notice({ ...TARGET, kind: 'measure', cancelled: true, atTime: null }, false)).toEqual({ title: '실측 일정이 취소되었습니다', body: '3월 2일 시간 미정' })
  })
})
