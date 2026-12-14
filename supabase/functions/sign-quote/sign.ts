import {
  PricingError,
  parseQuoteInput,
  parsePriceList,
  priceQuote,
  renderQuoteDoc,
  type QuoteInput,
  type QuoteResult,
  type Supplier,
} from '../../../packages/pricing/src/index.ts'
import { effectivePerm, type EffectiveInput } from '../../../packages/schema/src/index.ts'
import { mergeCustomCosts, splitResult, type SignatureCosts } from './costs.ts'
import { SignError, parseSignRequest, type SignErrorCode } from './request.ts'
import { hasInk } from './png.ts'

export interface Membership { tenantStatus: string; perms: EffectiveInput }
export interface QuoteRow { id: string; consultId: string; version: number; status: string; quoteNo: string; priceListVersionId: string; input: unknown }
export interface ConsultRow { status: string; customerName: string; customerPhone: string; siteAddress: string }
export interface CommitArgs {
  userId: string
  quoteId: string
  version: number
  signerName: string
  signaturePng: string
  snapshot: unknown
  costs: SignatureCosts
  docHtml: string
  supplier: Supplier
}

export interface SignDeps {
  verifyToken(token: string): Promise<string | null>                 // 사용자 id
  readMembership(token: string): Promise<Membership | null>          // 사용자 JWT(RLS)
  readQuote(token: string, id: string): Promise<QuoteRow | null>     // 사용자 JWT(RLS) — 안 보이면 null
  readConsult(token: string, id: string): Promise<ConsultRow | null> // 사용자 JWT(RLS)
  readPriceDoc(versionId: string): Promise<unknown>                  // 서버 키, 원가 포함
  readQuoteCosts(quoteId: string): Promise<(number | null)[] | null> // 서버 키
  readSupplier(token: string): Promise<Supplier>                      // 사용자 JWT(구성원 읽기 허용), 행 없으면 빈 문자열들
  commit(args: CommitArgs): Promise<string>                           // quote_sign_commit, 실패는 { code, message } 그대로 throw
  now(): Date
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const RESPONSE_HEADERS: Record<string, string> = { ...CORS_HEADERS, 'content-type': 'application/json' }

const STATUS: Record<SignErrorCode, number> = {
  unauthorized: 401,
  invalid_input: 400,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  consult_closed: 409,
  amount_mismatch: 409,
  method_not_allowed: 405,
  internal: 500,
}

const KST_OFFSET_MS = 9 * 60 * 60 * 1000
const DB_MESSAGE_CODES: readonly SignErrorCode[] = ['forbidden', 'not_found', 'conflict', 'consult_closed', 'invalid_input']

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: RESPONSE_HEADERS })
}

function fail(code: SignErrorCode, serverTotal?: number): Response {
  const body = code === 'amount_mismatch' ? { code, serverTotal } : { code }
  return json(STATUS[code], body)
}

// 'Bearer ' 뒤의 토큰을 돌려준다. 없거나 비었으면 null.
function bearer(req: Request): string | null {
  const header = req.headers.get('authorization')
  if (header === null || !header.startsWith('Bearer ')) return null
  const token = header.slice('Bearer '.length).trim()
  return token === '' ? null : token
}

// 가격 계산·문서 생성 중 PricingError는 입력이나 가격표가 깨진 것이므로 invalid_input으로 낮춘다.
function guard<T>(fn: () => T): T {
  try {
    return fn()
  } catch (e) {
    if (e instanceof PricingError) throw new SignError('invalid_input')
    throw e
  }
}

// 서울 시간(UTC+9)의 날짜와 시각. Intl을 쓰지 않는다(Deno 런타임에 ICU가 없을 수 있다).
export function kstStamp(d: Date): { date: string; time: string } {
  const k = new Date(d.getTime() + KST_OFFSET_MS)
  const pad = (n: number) => String(n).padStart(2, '0')
  return {
    date: `${k.getUTCFullYear()}-${pad(k.getUTCMonth() + 1)}-${pad(k.getUTCDate())}`,
    time: `${pad(k.getUTCHours())}:${pad(k.getUTCMinutes())}`,
  }
}

// DB(RPC) 오류를 응답 코드로 옮긴다. e는 unknown이므로 message와 code를 방어적으로 읽는다.
export function dbErrorCode(e: unknown): SignErrorCode {
  const rec = typeof e === 'object' && e !== null ? (e as { message?: unknown; code?: unknown }) : {}
  const message = typeof rec.message === 'string' ? rec.message : ''
  const byMessage = DB_MESSAGE_CODES.find((c) => c === message)
  if (byMessage !== undefined) return byMessage
  if (rec.code === '23514') return 'invalid_input'
  if (rec.code === '23505') return 'conflict'
  return 'internal'
}

// 입력·가격표·원가를 합쳐 가격을 계산한다. 합계 비교 전 단계다.
function priceOf(quote: QuoteRow, priceDoc: unknown, costRow: (number | null)[] | null) {
  return guard(() => {
    const parsed = parseQuoteInput(quote.input)
    const merged = mergeCustomCosts(parsed, costRow)
    const priced = parsePriceList(priceDoc)
    const result = priceQuote(priced, merged.input)
    return { input: merged.input, customCosts: merged.customCosts, vatDisplay: priced.settings.vatDisplay, result }
  })
}

function buildDoc(args: {
  quoteNo: string
  date: string
  time: string
  supplier: Supplier
  customer: ConsultRow
  input: QuoteInput
  result: QuoteResult
  vatDisplay: 'exclusive' | 'inclusive'
  signerName: string
  signaturePng: string
}): string {
  return guard(() => renderQuoteDoc({
    quoteNo: args.quoteNo,
    date: args.date,
    supplier: args.supplier,
    customer: { name: args.customer.customerName, phone: args.customer.customerPhone, address: args.customer.siteAddress },
    input: args.input,
    result: args.result,
    vatDisplay: args.vatDisplay,
    signature: { signerName: args.signerName, signedAt: `${args.date} ${args.time}`, imagePng: args.signaturePng },
  }))
}

// 서명 처리 본체. 순서가 곧 오류 우선순위다. 실패는 SignError로 던진다.
async function run(req: Request, deps: SignDeps): Promise<Response> {
  const token = bearer(req)
  if (token === null) throw new SignError('unauthorized')
  const userId = await deps.verifyToken(token)
  if (userId === null) throw new SignError('unauthorized')

  const body = parseSignRequest(await req.text())
  // 빈 서명(획 없음)은 DB를 읽기 전에 거른다.
  if (!(await hasInk(body.signaturePng))) throw new SignError('invalid_input')

  const member = await deps.readMembership(token)
  if (member === null || member.tenantStatus === 'suspended' || !effectivePerm(member.perms, 'sign')) {
    throw new SignError('forbidden')
  }

  const quote = await deps.readQuote(token, body.quoteId)
  if (quote === null) throw new SignError('not_found')
  if (quote.status !== 'draft' || quote.version !== body.version) throw new SignError('conflict')

  const consult = await deps.readConsult(token, quote.consultId)
  if (consult === null) throw new SignError('not_found')
  if (consult.status === 'closed') throw new SignError('consult_closed')

  // 원가가 든 읽기는 사용자 JWT로 보인 견적안의 id만 쓴다. 요청 본문의 값은 쓰지 않는다.
  const priceDoc = await deps.readPriceDoc(quote.priceListVersionId)
  const costRow = await deps.readQuoteCosts(quote.id)
  const supplier = await deps.readSupplier(token)

  const priced = priceOf(quote, priceDoc, costRow)
  if (priced.result.total !== body.total) throw new SignError('amount_mismatch', priced.result.total)

  const { snapshot, costs } = splitResult(priced.input, priced.result, priced.customCosts)
  const stamp = kstStamp(deps.now())
  const docHtml = buildDoc({
    quoteNo: quote.quoteNo,
    date: stamp.date,
    time: stamp.time,
    supplier,
    customer: consult,
    input: priced.input,
    result: priced.result,
    vatDisplay: priced.vatDisplay,
    signerName: body.signerName,
    signaturePng: body.signaturePng,
  })

  let signatureId: string
  try {
    signatureId = await deps.commit({
      userId,
      quoteId: quote.id,
      version: body.version,
      signerName: body.signerName,
      signaturePng: body.signaturePng,
      snapshot,
      costs,
      docHtml,
      supplier,
    })
  } catch (e) {
    throw new SignError(dbErrorCode(e))
  }
  return json(200, { signatureId })
}

export async function signQuote(req: Request, deps: SignDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: RESPONSE_HEADERS })
  if (req.method !== 'POST') return fail('method_not_allowed')
  try {
    return await run(req, deps)
  } catch (e) {
    if (e instanceof SignError) return fail(e.code, e.serverTotal)
    return fail('internal')
  }
}
