// Deno 진입점. 이 파일만 Deno 전역(Deno.env, Deno.serve)을 쓴다. tsconfig와 vitest 대상이 아니다.
import { createClient } from '@supabase/supabase-js'
import type { EffectiveInput } from '../../../packages/schema/src/index.ts'
import type { Supplier } from '../../../packages/pricing/src/index.ts'
import { signQuote, type ConsultRow, type Membership, type QuoteRow, type SignDeps } from './sign.ts'

// 웹 stores/session.ts와 같은 select. memberships_select는 같은 업체 구성원 전부를 돌려주므로 user_id 필터를 함께 쓴다.
const MEMBERSHIP_SELECT = 'role, tenant_id, perms, tenants(name, status), perm_sets(perms)'

interface MembershipRow {
  role: EffectiveInput['role']
  perms: EffectiveInput['override']
  perm_sets: { perms: EffectiveInput['set'] } | null
  tenants: { name: string; status: string } | null
}

// 키 순서(Global Constraints): 서버 키는 SUPABASE_SECRET_KEYS['default'] → SUPABASE_SERVICE_ROLE_KEY,
// 공개 키는 SUPABASE_PUBLISHABLE_KEYS['default'] → SUPABASE_ANON_KEY. 값은 로그에 남기지 않는다.
function pickKey(jsonVar: string, legacyVar: string): string {
  const raw = Deno.env.get(jsonVar)
  if (raw !== undefined && raw !== '') {
    const keys = JSON.parse(raw) as Record<string, unknown>
    const key = keys.default
    if (typeof key === 'string' && key !== '') return key
  }
  const legacy = Deno.env.get(legacyVar)
  if (legacy !== undefined && legacy !== '') return legacy
  throw new Error(`missing key: ${jsonVar}`)
}

function requireEnv(name: string): string {
  const value = Deno.env.get(name)
  if (value === undefined || value === '') throw new Error(`missing env: ${name}`)
  return value
}

const url = requireEnv('SUPABASE_URL')
const publishable = pickKey('SUPABASE_PUBLISHABLE_KEYS', 'SUPABASE_ANON_KEY')
const secret = pickKey('SUPABASE_SECRET_KEYS', 'SUPABASE_SERVICE_ROLE_KEY')

// 서버 클라이언트는 모듈 전역 하나다(서명 저장·원가·가격표 읽기, RLS 밖).
const server = createClient(url, secret, { auth: { persistSession: false } })

// 요청마다 사용자 JWT를 실은 클라이언트를 만든다(RLS 적용).
function userClient(token: string) {
  return createClient(url, publishable, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false },
  })
}

// 오류 로그에는 코드만 남긴다(본문·키·토큰 금지).
function logCode(where: string, error: { code?: unknown }): void {
  const code = typeof error.code === 'string' ? error.code : 'unknown'
  console.error(`${where}: ${code}`)
}

async function verifyToken(token: string): Promise<string | null> {
  const { data, error } = await server.auth.getClaims(token)
  if (error || !data) return null
  const sub = data.claims.sub
  return typeof sub === 'string' && sub !== '' ? sub : null
}

async function readMembership(token: string): Promise<Membership | null> {
  const userId = await verifyToken(token)
  if (userId === null) return null
  const { data, error } = await userClient(token)
    .from('memberships')
    .select(MEMBERSHIP_SELECT)
    .eq('user_id', userId)
    .maybeSingle()
  if (error) {
    logCode('readMembership', error)
    throw error
  }
  const row = data as unknown as MembershipRow | null
  if (row === null || row.tenants === null) return null
  return {
    tenantStatus: row.tenants.status,
    perms: { role: row.role, override: row.perms, set: row.perm_sets?.perms },
  }
}

async function readQuote(token: string, id: string): Promise<QuoteRow | null> {
  const { data, error } = await userClient(token)
    .from('quotes')
    .select('id, consult_id, version, status, quote_no, price_list_version_id, input')
    .eq('id', id)
    .maybeSingle()
  if (error) {
    logCode('readQuote', error)
    throw error
  }
  if (data === null) return null
  return {
    id: data.id,
    consultId: data.consult_id,
    version: data.version,
    status: data.status,
    quoteNo: data.quote_no,
    priceListVersionId: data.price_list_version_id,
    input: data.input,
  }
}

async function readConsult(token: string, id: string): Promise<ConsultRow | null> {
  const { data, error } = await userClient(token)
    .from('consults')
    .select('status, customer_name, customer_phone, site_address')
    .eq('id', id)
    .maybeSingle()
  if (error) {
    logCode('readConsult', error)
    throw error
  }
  if (data === null) return null
  return {
    status: data.status,
    customerName: data.customer_name,
    customerPhone: data.customer_phone,
    siteAddress: data.site_address,
  }
}

async function readPriceDoc(versionId: string): Promise<unknown> {
  const { data, error } = await server
    .from('price_list_versions')
    .select('doc')
    .eq('id', versionId)
    .single()
  if (error) {
    logCode('readPriceDoc', error)
    throw error
  }
  return data.doc
}

async function readQuoteCosts(quoteId: string): Promise<(number | null)[] | null> {
  const { data, error } = await server
    .from('quote_costs')
    .select('custom')
    .eq('quote_id', quoteId)
    .maybeSingle()
  if (error) {
    logCode('readQuoteCosts', error)
    throw error
  }
  if (data === null) return null
  return data.custom as (number | null)[]
}

async function readSupplier(token: string): Promise<Supplier> {
  const { data, error } = await userClient(token)
    .from('tenant_profiles')
    .select('name, owner_name, biz_no, address, phone, footer')
    .maybeSingle()
  if (error) {
    logCode('readSupplier', error)
    throw error
  }
  if (data === null) return { name: '', owner: '', bizNo: '', address: '', phone: '', footer: '' }
  return {
    name: data.name,
    owner: data.owner_name,
    bizNo: data.biz_no,
    address: data.address,
    phone: data.phone,
    footer: data.footer,
  }
}

async function commit(args: Parameters<SignDeps['commit']>[0]): Promise<string> {
  const { data, error } = await server.rpc('quote_sign_commit', {
    p_user: args.userId,
    p_quote_id: args.quoteId,
    p_quote_version: args.version,
    p_signer_name: args.signerName,
    p_signature_png: args.signaturePng,
    p_snapshot: args.snapshot,
    p_costs: args.costs,
    p_doc_html: args.docHtml,
    p_supplier: args.supplier,
  })
  if (error) {
    // sign.ts의 dbErrorCode가 code와 message를 읽으므로 오류 객체를 그대로 던진다.
    logCode('commit', error)
    throw error
  }
  return data as string
}

const deps: SignDeps = {
  verifyToken,
  readMembership,
  readQuote,
  readConsult,
  readPriceDoc,
  readQuoteCosts,
  readSupplier,
  commit,
  now: () => new Date(),
}

Deno.serve((req) => signQuote(req, deps))
