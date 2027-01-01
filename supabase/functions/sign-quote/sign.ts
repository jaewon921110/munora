import {
  docDigest,
  SNAPSHOT_MAX_BYTES,
  PricingError,
  parseQuoteInput,
  parsePriceList,
  previousLayout,
  priceQuote,
  renderQuoteDoc,
  type DocImages,
  type QuoteInput,
  type QuoteResult,
  type Supplier,
} from '../../../packages/pricing/src/index.ts'
import { effectivePerm, type EffectiveInput } from '../../../packages/schema/src/index.ts'
import { mergeCustomCosts, splitResult, type SignatureCosts } from './costs.ts'
import {
  MAX_BODY_CHARS,
  SignError,
  parseSignRequest,
  readBodyCapped,
  type SignErrorCode,
} from './request.ts'
import { hasInk } from './png.ts'

export interface Membership { tenantStatus: string; perms: EffectiveInput }
export interface QuoteRow { id: string; consultId: string; version: number; status: string; quoteNo: string; priceListVersionId: string; input: unknown }
export interface ConsultRow { status: string; customerName: string; customerPhone: string; siteAddress: string }
// updatedAt은 DB가 준 문자열 그대로 되돌려 보낸다(Date로 바꾸면 마이크로초가 잘린다).
export interface QuoteCosts { custom: (number | null)[]; items: Record<string, number | null>; updatedAt: string }
export interface CommitArgs {
  userId: string
  quoteId: string
  version: number
  signerName: string
  signaturePng: string
  snapshot: unknown
  costs: SignatureCosts
  costsAt: string
  signedAt: string
  docHtml: string
  supplier: Supplier
}
export interface SignDeps {
  verifyToken(token: string): Promise<string | null>                 // 사용자 id
  readMembership(token: string): Promise<Membership | null>          // 사용자 JWT(RLS)
  readQuote(token: string, id: string): Promise<QuoteRow | null>     // 사용자 JWT(RLS) — 안 보이면 null
  readConsult(token: string, id: string): Promise<ConsultRow | null> // 사용자 JWT(RLS)
  readPriceDoc(versionId: string): Promise<unknown>                  // 서버 키, 원가 포함
  readQuoteCosts(quoteId: string): Promise<QuoteCosts | null>         // 서버 키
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
  consult_done: 409,
  amount_mismatch: 409,
  expired: 409,
  method_not_allowed: 405,
  too_large: 413,
  date_mismatch: 409,
  internal: 500,
}

// 서명할 수 있는 문의 최소 폭·높이(mm). 화면의 SIZE_RANGE.min과 같다. 저장한 초안을 읽고 보이는 데에는 쓰지 않는다.
const MIN_DOOR_MM = 300

const KST_OFFSET_MS = 9 * 60 * 60 * 1000
const DB_MESSAGE_CODES: readonly SignErrorCode[] = ['forbidden', 'not_found', 'conflict', 'consult_closed', 'consult_done', 'invalid_input', 'expired']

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
function priceOf(quote: QuoteRow, priceDoc: unknown, costRow: QuoteCosts | null) {
  return guard(() => {
    const parsed = parseQuoteInput(quote.input)
    const merged = mergeCustomCosts(parsed, costRow?.custom ?? null, costRow?.items ?? null)
    const priced = parsePriceList(priceDoc)
    const result = priceQuote(priced, merged.input)
    const pictured = merged.input.doors.map((d) => priced.products.find((p) => p.id === d.productId)?.template !== undefined)
    return { input: merged.input, customCosts: merged.customCosts, vatDisplay: priced.settings.vatDisplay, result, pictured, looks: priced.looks === true }
  })
}

function buildDoc(args: {
  quoteNo: string
  date: string
  supplier: Supplier
  customer: ConsultRow
  input: QuoteInput
  result: QuoteResult
  vatDisplay: 'exclusive' | 'inclusive'
  images?: (DocImages | null)[]
  // signedAt은 서버가 서명을 받은 때다. 견적 날짜(date)는 고객이 본 것이라 하루 다를 수 있다.
  signature?: { signerName: string; signaturePng: string; signedAt: string }
}): string {
  return guard(() => renderQuoteDoc({
    quoteNo: args.quoteNo,
    date: args.date,
    supplier: args.supplier,
    customer: { name: args.customer.customerName, phone: args.customer.customerPhone, address: args.customer.siteAddress },
    input: args.input,
    result: args.result,
    vatDisplay: args.vatDisplay,
    images: args.images,
    signature: args.signature === undefined
      ? undefined
      : { signerName: args.signature.signerName, signedAt: args.signature.signedAt, imagePng: args.signature.signaturePng },
  }))
}

export interface Prepared {
  quote: QuoteRow
  consult: ConsultRow
  supplier: Supplier
  priced: ReturnType<typeof priceOf>
  snapshot: { input: QuoteInput; result: unknown }
  costs: SignatureCosts
  costsAt: string
}

// 권한 확인부터 합계 비교·splitResult까지. 현장 서명(run)과 링크 만들기(runCreate)가 함께 쓴다.
// 토큰 검증은 부르는 쪽이 먼저 한다.
export async function prepareQuote(
  deps: SignDeps,
  token: string,
  ref: { quoteId: string; version: number; total: number },
): Promise<Prepared> {
  const member = await deps.readMembership(token)
  if (member === null || member.tenantStatus === 'suspended' || !effectivePerm(member.perms, 'sign')) {
    throw new SignError('forbidden')
  }

  const quote = await deps.readQuote(token, ref.quoteId)
  if (quote === null) throw new SignError('not_found')
  if (quote.status !== 'draft' || quote.version !== ref.version) throw new SignError('conflict')

  const consult = await deps.readConsult(token, quote.consultId)
  if (consult === null) throw new SignError('not_found')
  if (consult.status === 'closed') throw new SignError('consult_closed')
  if (consult.status === 'done') throw new SignError('consult_done')

  // 원가가 든 읽기는 사용자 JWT로 보인 견적안의 id만 쓴다. 요청 본문의 값은 쓰지 않는다.
  const priceDoc = await deps.readPriceDoc(quote.priceListVersionId)
  const costRow = await deps.readQuoteCosts(quote.id)
  const supplier = await deps.readSupplier(token)

  const priced = priceOf(quote, priceDoc, costRow)
  if (priced.input.doors.some((d) => d.context.widthMm < MIN_DOOR_MM || d.context.heightMm < MIN_DOOR_MM)) {
    throw new SignError('invalid_input')
  }
  if (priced.result.total !== ref.total) throw new SignError('amount_mismatch', priced.result.total)

  const { snapshot, costs } = splitResult(priced.input, priced.result, priced.customCosts)
  return { quote, consult, supplier, priced, snapshot, costs, costsAt: costRow?.updatedAt ?? '-infinity' }
}

// DB 호출 오류를 응답 코드로 바꾼다.
async function viaDb<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn()
  } catch (e) {
    throw new SignError(dbErrorCode(e))
  }
}

// DB 상한(스냅샷 1MiB, 승인 문서 768,000바이트, 서명 문서 1MiB)을 넘으면 원인을 알리고 저장하지 않는다.
// jsonb 텍스트는 JSON.stringify보다 조금 길어 스냅샷에는 여유를 둔다.
function assertFits(html: string, maxHtml: number, snapshot: unknown): void {
  const bytes = (s: string) => new TextEncoder().encode(s).length
  if (bytes(html) > maxHtml || bytes(JSON.stringify(snapshot)) > SNAPSHOT_MAX_BYTES) throw new SignError('too_large')
}

// 현장 서명 본체. 순서가 곧 오류 우선순위다. 실패는 SignError로 던진다.
async function run(req: Request, deps: SignDeps, raw: string): Promise<Response> {
  const token = bearer(req)
  if (token === null) throw new SignError('unauthorized')
  const userId = await deps.verifyToken(token)
  if (userId === null) throw new SignError('unauthorized')

  const body = parseSignRequest(raw)
  // 빈 서명(획 없음)은 DB를 읽기 전에 거른다.
  if (!(await hasInk(body.signaturePng))) throw new SignError('invalid_input')

  const p = await prepareQuote(deps, token, body)
  const now = deps.now()
  const stamp = kstStamp(now)
  // 견적 날짜는 고객이 본 것을 찍는다. 자정을 넘기거나 기기 시계가 조금 달라도 되지만, 하루보다 어긋나면 받지 않는다.
  if (!(Math.abs(Date.parse(body.quoteDate) - Date.parse(stamp.date)) <= 86_400_000)) throw new SignError('date_mismatch')
  // 문 모양이 게시된 상품의 문은 도면이 있어야 한다(3D 그림은 WebGL을 못 쓰는 기기에서는 없을 수 있다)
  if (p.priced.pictured.some((need, i) => need && !body.images?.[i]?.drawing)) throw new SignError('invalid_input')
  const doc = {
    quoteNo: p.quote.quoteNo,
    date: body.quoteDate,
    supplier: p.supplier,
    customer: p.consult,
    input: p.priced.input,
    result: p.priced.result,
    vatDisplay: p.priced.vatDisplay,
    // 문 모양이 고정되지 않은 가격표의 견적에는 그림을 넣지 않는다
    images: p.priced.looks ? body.images : undefined,
  }
  // 고객이 본 미리보기와 지금 만든 문서가 한 글자라도 다르면 새 내용을 보여 주고 다시 서명받는다.
  // 옛 앱이 본 것은 바뀌기 전 모양이다. 서명본도 고객이 본 모양으로 남긴다.
  const preview = buildDoc(doc)
  const old = (await docDigest(preview)) !== body.docHash
  if (old && (await docDigest(previousLayout(preview))) !== body.docHash) throw new SignError('conflict')
  const signed = buildDoc({ ...doc, signature: { signerName: body.signerName, signaturePng: body.signaturePng, signedAt: `${stamp.date} ${stamp.time}` } })
  const docHtml = old ? previousLayout(signed) : signed
  assertFits(docHtml, 1_048_576, p.snapshot)

  const signatureId = await viaDb(() => deps.commit({
    userId,
    quoteId: p.quote.id,
    version: body.version,
    signerName: body.signerName,
    signaturePng: body.signaturePng,
    snapshot: p.snapshot,
    costs: p.costs,
    costsAt: p.costsAt,
    signedAt: now.toISOString(),
    docHtml,
    supplier: p.supplier,
  }))
  return json(200, { signatureId })
}

// 알 수 없는 오류를 기록할 때 쓰는 이름. 코드나 오류 이름만 돌려주고, 메시지·본문·토큰·서명은 돌려주지 않는다.
function errorLabel(e: unknown): string {
  if (typeof e === 'object' && e !== null) {
    const code = (e as { code?: unknown }).code
    if (typeof code === 'string' && /^[A-Za-z0-9_.-]{1,32}$/.test(code)) return code
    const name = (e as { name?: unknown }).name
    if (typeof name === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(name)) return name
  }
  return 'unknown'
}

export async function signQuote(req: Request, deps: SignDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: RESPONSE_HEADERS })
  if (req.method !== 'POST') return fail('method_not_allowed')
  try {
    // 본문은 상한까지만 읽는다. 넘으면 누구의 요청이든 인증 확인 전에 400이다.
    // 서명은 직원 기기에서만 받는다. 다른 모양의 본문은 run의 검사에서 거절된다.
    const raw = await readBodyCapped(req, MAX_BODY_CHARS)
    if (raw === null) return fail('invalid_input')
    return await run(req, deps, raw)
  } catch (e) {
    if (e instanceof SignError) return fail(e.code, e.serverTotal)
    // 알 수 없는 오류는 이름만 남긴다(본문·토큰·서명은 남기지 않는다). 응답은 내부 오류 하나다.
    console.error(`signQuote: ${errorLabel(e)}`)
    return fail('internal')
  }
}
