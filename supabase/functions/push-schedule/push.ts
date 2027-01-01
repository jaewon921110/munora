// 일정 알림 보내기(FCM HTTP v1). Deno 전역을 쓰지 않아 vitest로 시험한다.
import { z } from 'zod'

export interface PushTarget {
  kind: string
  onDate: string
  atTime: string | null
  cancelled: boolean
  tokens: string[]
  removedTokens: string[]
}

export interface ServiceAccount {
  project_id: string
  client_email: string
  private_key: string
}

export interface PushDeps {
  verifyToken(token: string): Promise<string | null>
  // 고칠 수 없는 일정이면 null
  target(userId: string, scheduleId: string, removed: string[]): Promise<PushTarget | null>
  drop(token: string): Promise<void>
  // 비밀 값이 없으면 null: 아무것도 보내지 않는다
  account: ServiceAccount | null
  fetch: typeof fetch
  now(): number
}

const HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'content-type': 'application/json',
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: HEADERS })

const body = z.object({ scheduleId: z.uuid(), removed: z.array(z.uuid()).max(50).default([]) })

const KINDS: Record<string, string> = { measure: '실측', install: '시공' }

// 잠금 화면에 보이고 Google을 거치므로 종류와 날짜만 쓴다
export function notice(t: PushTarget, removed: boolean): { title: string; body: string } {
  const [, month, day] = t.onDate.split('-').map(Number)
  const what = `${KINDS[t.kind] ?? ''} 일정`.trim()
  const title = removed ? `${what} 담당에서 빠졌습니다` : t.cancelled ? `${what}이 취소되었습니다` : `${what}을 확인해 주세요`
  return { title, body: `${month}월 ${day}일 ${t.atTime ?? '시간 미정'}` }
}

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
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${base64url(signature)}` }),
  })
  if (!res.ok) throw new Error(`oauth ${res.status}`)
  return ((await res.json()) as { access_token: string }).access_token
}

export async function pushSchedule(req: Request, deps: PushDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS })
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' })
  try {
    const token = req.headers.get('authorization')?.replace(/^Bearer /i, '') ?? ''
    const userId = token ? await deps.verifyToken(token) : null
    if (userId === null) return json(401, { error: 'unauthorized' })
    const input = body.safeParse(await req.json().catch(() => null))
    if (!input.success) return json(400, { error: 'invalid_input' })
    const { account } = deps
    if (account === null) return json(200, { sent: 0, configured: false })
    const target = await deps.target(userId, input.data.scheduleId, input.data.removed)
    if (target === null) return json(404, { error: 'not_found' })
    const messages = [
      ...target.tokens.map((to) => ({ to, ...notice(target, false) })),
      ...target.removedTokens.map((to) => ({ to, ...notice(target, true) })),
    ]
    if (messages.length === 0) return json(200, { sent: 0 })
    const bearer = await accessToken(account, deps)
    let sent = 0
    for (const m of messages) {
      const res = await deps.fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify({ message: { token: m.to, notification: { title: m.title, body: m.body }, android: { priority: 'HIGH' } } }),
      })
      if (res.ok) sent += 1
      else if (res.status === 404) await deps.drop(m.to)
      else console.error(`fcm: ${res.status}`)
    }
    return json(200, { sent })
  } catch (e) {
    console.error(`push-schedule: ${e instanceof Error ? e.message : 'unknown'}`)
    return json(500, { error: 'internal' })
  }
}
