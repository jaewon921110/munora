// Deno 진입점. 이 파일만 Deno 전역을 쓴다. 키 순서와 "오류에 키를 남기지 않기"는 sign-quote/index.ts와 같다.
import { createClient } from '@supabase/supabase-js'
import { pushSchedule, type PushItem, type ServiceAccount } from './push.ts'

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
// 서버 키는 대기열 읽기와 결과 적기에만 쓴다(RPC 두 개)
// DB 호출도 시간 예산 안에 끝나야 한다
const server = createClient(url, pickKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false },
  global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(5000) }) },
})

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
    async claim(userId) {
      const { data, error } = await server.rpc('push_claim', { p_user: userId })
      if (error) throw new Error(`push_claim ${error.code}`)
      return data as PushItem | null
    },
    async done(item, result) {
      const { error } = await server.rpc('push_done', { p_claim: item.claim, p_event: item.event, p_result: result })
      if (error) throw new Error(`push_done ${error.code}`)
    },
    account,
    fetch,
    now: Date.now,
    cronSecret: Deno.env.get('PUSH_CRON_SECRET') ?? '',
  }),
)
