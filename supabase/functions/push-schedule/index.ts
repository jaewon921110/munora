// Deno 진입점. 이 파일만 Deno 전역을 쓴다. 키 순서와 "오류에 키를 남기지 않기"는 sign-quote/index.ts와 같다.
import { createClient } from '@supabase/supabase-js'
import { pushSchedule, type PushTarget, type ServiceAccount } from './push.ts'

function readJson(name: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(Deno.env.get(name) || '{}')
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {}
  } catch {
    console.error(`invalid JSON: ${name}`)
    return {}
  }
}

function pickKey(jsonVar: string, legacyVar: string): string {
  const key = readJson(jsonVar).default || Deno.env.get(legacyVar)
  if (typeof key !== 'string' || key === '') throw new Error(`missing key: ${jsonVar}`)
  return key
}

const url = Deno.env.get('SUPABASE_URL') ?? ''
const verifier = createClient(url, pickKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY'), { auth: { persistSession: false } })
// 서버 키는 알림 대상 읽기와 없는 기기 지우기에만 쓴다(RPC 두 개)
const server = createClient(url, pickKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })

const raw = readJson('FCM_SERVICE_ACCOUNT')
const account = typeof raw.project_id === 'string' && typeof raw.client_email === 'string' && typeof raw.private_key === 'string'
  ? (raw as unknown as ServiceAccount)
  : null

Deno.serve((req) =>
  pushSchedule(req, {
    async verifyToken(token) {
      const { data, error } = await verifier.auth.getClaims(token)
      const sub = error ? null : data?.claims.sub
      return typeof sub === 'string' && sub !== '' ? sub : null
    },
    async target(userId, scheduleId, removed) {
      const { data, error } = await server.rpc('push_schedule', { p_user: userId, p_schedule: scheduleId, p_removed: removed })
      if (error?.message === 'not_found') return null
      if (error) throw new Error(`push_schedule ${error.code}`)
      return data as PushTarget
    },
    async drop(token) {
      await server.rpc('push_token_gone', { p_token: token })
    },
    account,
    fetch,
    now: Date.now,
  }),
)
