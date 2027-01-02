// 일정 알림 보내기(FCM HTTP v1). Deno 전역을 쓰지 않아 vitest로 시험한다.

// 대기열에서 가져온 한 건(일정 하나, 기기 하나)
export interface PushItem {
  scheduleId: string
  token: string
  // 가져갈 때마다 새로 받는 번호와 내용의 번호. 결과를 알릴 때 그대로 돌려준다
  claim: string
  event: number
}

export type PushResult = 'sent' | 'gone' | 'retry'

export interface ServiceAccount {
  project_id: string
  client_email: string
  private_key: string
}

export interface PushDeps {
  verifyToken(token: string): Promise<string | null>
  // 이 사람 업체(null이면 모든 업체)에 남은 것 하나를 가져간다. 가져간 것은 done을 부르기 전까지 다른 호출에 주지 않는다
  claim(userId: string | null): Promise<PushItem | null>
  done(item: PushItem, result: PushResult): Promise<void>
  // 비밀 값이 없으면 null: 아무것도 보내지 않는다
  account: ServiceAccount | null
  fetch: typeof fetch
  now(): number
  // 예약 작업이 보내는 비밀 값. 비어 있으면 예약 작업을 받지 않는다
  cronSecret: string
}

// 이만큼 지나면 더 가져가지 않는다. 남은 것은 다음 호출이 보낸다
const BUDGET_MS = 40_000

const HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'content-type': 'application/json',
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: HEADERS })

// 잠금 화면에 보이고 Google을 거친다. 계정이 바뀐 기기에 늦게 닿거나 순서가 뒤바뀌어도
// 알 수 있는 것이 없게 일정 내용을 싣지 않는다. 내용은 로그인한 앱에서 본다
export const NOTICE = { title: 'MUNORA 일정 알림', body: '일정에 변경이 있습니다. 앱에서 확인해 주세요.' }

const base64url = (data: ArrayBuffer | string): string => {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

async function accessToken(account: ServiceAccount, deps: PushDeps): Promise<string> {
  const der = Uint8Array.from(atob(account.private_key.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0))
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const iat = Math.floor(deps.now() / 1000)
  const unsigned = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify({
    iss: account.client_email,
    scope: 'https://www.googleapis.com/auth/firebase.messaging',
    aud: 'https://oauth2.googleapis.com/token',
    iat,
    exp: iat + 3600,
  }))}`
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned))
  const res = await deps.fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    signal: AbortSignal.timeout(5000),
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${base64url(signature)}` }),
  })
  if (!res.ok) throw new Error(`oauth ${res.status}`)
  return ((await res.json()) as { access_token: string }).access_token
}

async function errorCode(res: Response): Promise<string> {
  const data = (await res.json().catch(() => null)) as { error?: { details?: { errorCode?: string }[] } } | null
  return data?.error?.details?.find((d) => d.errorCode)?.errorCode ?? ''
}

// 한 호출 안에서는 다시 보내지 않는다. 실패한 것은 대기열이 간격을 늘려 다시 보낸다
async function deliver(url: string, bearer: string, item: PushItem, deps: PushDeps): Promise<PushResult> {
  try {
    const res = await deps.fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
      signal: AbortSignal.timeout(5000),
      // 같은 tag라 두 번 가도 기기에는 일정마다 하나만 남는다
      body: JSON.stringify({ message: {
        token: item.token,
        notification: NOTICE,
        android: { priority: 'HIGH', notification: { tag: item.scheduleId } },
      } }),
    })
    if (res.ok) return 'sent'
    const code = await errorCode(res)
    // 404는 프로젝트 설정이 틀려도 온다. FCM이 기기가 없어졌다고 할 때만 지운다
    if (code === 'UNREGISTERED') return 'gone'
    console.error(`fcm: ${res.status} ${code}`)
  } catch (e) {
    console.error(`fcm: ${e instanceof Error ? e.message : 'unknown'}`)
  }
  return 'retry'
}

export async function pushSchedule(req: Request, deps: PushDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS })
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' })
  try {
    const started = deps.now()
    const cron = deps.cronSecret !== '' && req.headers.get('x-cron-secret') === deps.cronSecret
    const token = req.headers.get('authorization')?.replace(/^Bearer /i, '') ?? ''
    const userId = token && !cron ? await deps.verifyToken(token) : null
    if (userId === null && !cron) return json(401, { error: 'unauthorized' })
    const { account } = deps
    if (account === null) return json(200, { sent: 0, configured: false })
    // Google 토큰을 못 받는 상황은 가져가기 전에 걸러, 시도 횟수를 쓰지 않는다
    const bearer = await accessToken(account, deps)
    const url = `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`
    let sent = 0
    while (deps.now() - started < BUDGET_MS) {
      const item = await deps.claim(userId)
      if (item === null) break
      const result = await deliver(url, bearer, item, deps)
      if (result === 'sent') sent += 1
      await deps.done(item, result)
    }
    return json(200, { sent })
  } catch (e) {
    console.error(`push-schedule: ${e instanceof Error ? e.message : 'unknown'}`)
    return json(500, { error: 'internal' })
  }
}
