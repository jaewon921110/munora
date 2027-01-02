import { describe, expect, it, vi } from 'vitest'
import { NOTICE, pushSchedule, type PushDeps, type PushItem } from './push.ts'

const ID = '11111111-1111-4111-8111-111111111111'
const ITEMS: PushItem[] = [
  { scheduleId: ID, token: 'a', claim: 'c1', event: 1 },
  { scheduleId: ID, token: 'gone', claim: 'c2', event: 1 },
  { scheduleId: ID, token: 'b', claim: 'c3', event: 2 },
]
// 하나씩 꺼내는 대기열
const queue = () => {
  const left = [...ITEMS]
  return vi.fn(async () => left.shift() ?? null)
}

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
    claim: queue(),
    done: vi.fn(async () => {}),
    account: { project_id: 'p1', client_email: 'svc@p1.test', private_key: pem },
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), init })
      if (String(url).includes('oauth2')) return new Response('{"access_token":"at"}')
      const gone = String(init.body).includes('"gone"')
      return new Response(gone ? '{"error":{"details":[{"errorCode":"UNREGISTERED"}]}}' : '{}', { status: gone ? 404 : 200 })
    }) as typeof fetch,
    now: () => 1_800_000_000_000,
    cronSecret: '',
    ...over,
  }
  return { deps, calls, publicKey: pair.publicKey }
}

describe('일정 알림 함수', () => {
  const results = (deps: PushDeps) => vi.mocked(deps.done).mock.calls.map((c) => [c[0].token, c[1]])

  it('서비스 계정으로 서명해 토큰을 받고, 하나씩 보내고, 결과를 알린다', async () => {
    const { deps, calls, publicKey } = await setup()
    const res = await pushSchedule(request('good'), deps)
    expect(await res.json()).toEqual({ sent: 2 })
    expect(deps.claim).toHaveBeenCalledWith('u1')
    expect(results(deps)).toEqual([['a', 'sent'], ['gone', 'gone'], ['b', 'sent']])
    expect(JSON.parse(String(calls[1].init.body))).toMatchObject({ message: { token: 'a', android: { notification: { tag: ID } } } })

    const [head, claims, signature] = String((calls[0].init.body as URLSearchParams).get('assertion')).split('.')
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', publicKey, decode(signature), new TextEncoder().encode(`${head}.${claims}`))
    expect(ok).toBe(true)
    expect(calls[1].url).toBe('https://fcm.googleapis.com/v1/projects/p1/messages:send')
  })

  it.each([
    ['프로젝트 설정이 틀린 404', () => new Response('{"error":{"status":"NOT_FOUND"}}', { status: 404 })],
    ['일시 오류', () => new Response('{}', { status: 503 })],
    ['연결 끊김', () => { throw new Error('network') }],
  ])('%s는 기기를 지우지 않고 한 번만 보낸 뒤 대기열에 남긴다', async (_, fail) => {
    const { deps } = await setup()
    const ok = deps.fetch
    let posts = 0
    deps.fetch = (async (url: string, init: RequestInit) => {
      if (String(url).includes('oauth2')) return ok(url, init)
      posts += 1
      return fail()
    }) as typeof fetch
    expect(await (await pushSchedule(request('good'), deps)).json()).toEqual({ sent: 0 })
    expect(posts).toBe(3)
    expect(results(deps)).toEqual([['a', 'retry'], ['gone', 'retry'], ['b', 'retry']])
  })

  it('Google 토큰을 못 받으면 대기열을 가져가지 않는다', async () => {
    const { deps } = await setup()
    deps.fetch = (async () => new Response('{}', { status: 500 })) as typeof fetch
    expect((await pushSchedule(request('good'), deps)).status).toBe(500)
    expect(deps.claim).not.toHaveBeenCalled()
  })

  it('예약 작업은 비밀 값이 맞을 때만 모든 업체의 것을 보낸다', async () => {
    const cron = (secret: string) => new Request('http://x/push-schedule', { method: 'POST', headers: { 'x-cron-secret': secret } })
    const { deps } = await setup({ cronSecret: 's3' })
    expect((await pushSchedule(cron('bad'), deps)).status).toBe(401)
    expect(await (await pushSchedule(cron('s3'), deps)).json()).toEqual({ sent: 2 })
    expect(deps.claim).toHaveBeenCalledWith(null)
    // 비밀 값을 안 정했으면 빈 값으로도 부를 수 없다
    const off = await setup()
    expect((await pushSchedule(cron(''), off.deps)).status).toBe(401)
    expect(off.deps.claim).not.toHaveBeenCalled()
  })

  it('오래 걸리면 더 가져가지 않고 남긴다', async () => {
    let at = 1_800_000_000_000
    const { deps } = await setup({ now: () => (at += 15_000) })
    expect((await pushSchedule(request('good'), deps)).status).toBe(200)
    expect(deps.claim).toHaveBeenCalledTimes(1)
  })

  it('로그인 없이는 대상을 읽지 않는다', async () => {
    const { deps } = await setup()
    expect((await pushSchedule(request(null), deps)).status).toBe(401)
    expect((await pushSchedule(request('bad'), deps)).status).toBe(401)
    expect(deps.claim).not.toHaveBeenCalled()
  })

  it('남은 것이 없으면 아무것도 안 보내고, 설정 전에는 가져가지 않는다', async () => {
    const { deps } = await setup({ claim: async () => null })
    expect(await (await pushSchedule(request('good'), deps)).json()).toEqual({ sent: 0 })
    expect(deps.done).not.toHaveBeenCalled()
    const off = await setup({ account: null })
    expect(await (await pushSchedule(request('good'), off.deps)).json()).toEqual({ sent: 0, configured: false })
    expect(off.calls).toEqual([])
    expect(off.deps.claim).not.toHaveBeenCalled()
  })

  it('알림에는 일정 내용이 없다', async () => {
    const { deps, calls } = await setup()
    await pushSchedule(request('good'), deps)
    const sent = calls.slice(1).map((c) => (JSON.parse(String(c.init.body)) as { message: { notification: unknown } }).message.notification)
    expect(sent).toEqual([NOTICE, NOTICE, NOTICE])
  })
})
