import { z } from 'zod'

// 서명 요청 본문의 상한. DB CHECK(서명 이미지 길이)와 같은 값을 쓴다.
export const MAX_BODY_CHARS = 400_000
export const SIGNATURE_MAX_CHARS = 273_090

// 서명은 PNG 데이터 URL이다. base64 본문(헤더 뒤)은 PNG 시그니처로 시작하며 비어 있을 수 없다.
const SIGNATURE_HEADER = 'data:image/png;base64,'
const PNG_MAGIC = 'iVBORw0KGgo'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// 1자 이상의 base64 문자 뒤에 끝 패딩(=)만 0~2개 허용한다.
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/

export type SignErrorCode =
  | 'unauthorized'
  | 'invalid_input'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'consult_closed'
  | 'consult_done'
  | 'amount_mismatch'
  | 'too_large'
  | 'date_mismatch'
  | 'expired'
  | 'method_not_allowed'
  | 'internal'

export class SignError extends Error {
  constructor(public code: SignErrorCode, public serverTotal?: number) {
    super(code)
    this.name = 'SignError'
  }
}

export interface SignRequest {
  quoteId: string
  version: number
  total: number
  signerName: string
  signaturePng: string
  // 고객이 본 미리보기 문서의 지문(docDigest). 없으면 받지 않는다.
  docHash: string
  // 고객이 본 미리보기의 견적 날짜. 저장 문서에도 이 날짜를 찍는다.
  quoteDate: string
}

function isSignature(s: string): boolean {
  if (s.length > SIGNATURE_MAX_CHARS) return false
  if (!s.startsWith(SIGNATURE_HEADER + PNG_MAGIC)) return false
  const payload = s.slice(SIGNATURE_HEADER.length)
  return BASE64_RE.test(payload) && payload.length % 4 === 0
}

const signature = z.string().refine(isSignature, 'signaturePng')

const body = z.strictObject({
  quoteId: z.string().refine((s) => UUID_RE.test(s), 'quoteId'),
  version: z.int().min(1),
  total: z.int().min(0),
  signerName: z.string().trim().min(1).max(60),
  signaturePng: signature,
  agreed: z.literal(true),
  docHash: z.string().regex(/^[0-9a-f]{64}$/),
  quoteDate: z.iso.date(),
})

// 요청 본문을 상한까지만 읽는다. UTF-8에서 UTF-16 글자 수는 바이트 수를 넘지 않고, 글자 하나는 최대 3바이트다.
// 그래서 바이트가 3×상한을 넘으면 글자 수도 상한을 넘는다. 상한을 넘는 순간 읽기를 멈추고 null을 돌려준다.
// Content-Length는 추가 확인일 뿐이고, 스트림을 세는 것이 실제 막이다(길이 없이 보내는 본문도 막힌다).
export async function readBodyCapped(req: Request, limit: number): Promise<string | null> {
  const declared = req.headers.get('content-length')
  if (declared !== null && Number(declared) > limit * 3) return null
  if (req.body === null) return ''
  const reader = req.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > limit * 3) {
      await reader.cancel()
      return null
    }
    text += decoder.decode(value, { stream: true })
    if (text.length > limit) {
      await reader.cancel()
      return null
    }
  }
  text += decoder.decode()
  return text.length > limit ? null : text
}

// 본문 길이를 먼저 보고, JSON 파싱과 모양 검사를 거쳐 SignRequest를 돌려준다. 실패는 모두 invalid_input.
export function parseSignRequest(raw: string): SignRequest {
  if (raw.length > MAX_BODY_CHARS) throw new SignError('invalid_input')
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    throw new SignError('invalid_input')
  }
  const parsed = body.safeParse(json)
  if (!parsed.success) throw new SignError('invalid_input')
  const { quoteId, version, total, signerName, signaturePng, docHash, quoteDate } = parsed.data
  return { quoteId, version, total, signerName, signaturePng, docHash, quoteDate }
}

// ── 승인 링크 요청 ──────────────────────────────────────────────────────────
// 링크 토큰은 base64url 43자(32바이트)다. 형식이 틀리면 DB를 부르지 않는다.
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/
export const NOTE_MAX_CHARS = 1000

// 본문이 JSON 객체이고 action 키가 있으면 승인 계열 요청으로 본다. 길이 초과·JSON 아님·action 없음은 null(기존 경로).
export function parseEnvelope(raw: string): Record<string, unknown> | null {
  if (raw.length > MAX_BODY_CHARS) return null
  let json: unknown
  try {
    json = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json)) return null
  return 'action' in json ? (json as Record<string, unknown>) : null
}

const token = z.string().regex(TOKEN_RE, 'token')
const note = z.string().refine((s) => s.trim() !== '' && Array.from(s).length <= NOTE_MAX_CHARS, 'note')

const createBody = z.strictObject({
  action: z.literal('approval_create'),
  quoteId: z.string().refine((s) => UUID_RE.test(s), 'quoteId'),
  version: z.int().min(1),
  total: z.int().min(0),
})

const customerBody = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('approval_view'), token }),
  z.strictObject({
    action: z.literal('approval_approve'),
    token,
    signerName: z.string().trim().min(1).max(60),
    signaturePng: signature,
    agreed: z.literal(true),
  }),
  z.strictObject({ action: z.literal('approval_revise'), token, note }),
])

export interface CreateRequest { quoteId: string; version: number; total: number }
export type CustomerRequest =
  | { action: 'approval_view'; token: string }
  | { action: 'approval_approve'; token: string; signerName: string; signaturePng: string }
  | { action: 'approval_revise'; token: string; note: string }

// 승인 링크 만들기 본문(사용자 JWT 필요). 모양이 틀리면 invalid_input.
export function parseCreateRequest(json: unknown): CreateRequest {
  const parsed = createBody.safeParse(json)
  if (!parsed.success) throw new SignError('invalid_input')
  const { quoteId, version, total } = parsed.data
  return { quoteId, version, total }
}

// 고객 쪽 본문(조회·승인·수정 요청). 모르는 action과 모양 오류는 invalid_input이다.
export function parseCustomerRequest(json: unknown): CustomerRequest {
  const parsed = customerBody.safeParse(json)
  if (!parsed.success) throw new SignError('invalid_input')
  const data = parsed.data
  if (data.action === 'approval_view') return { action: data.action, token: data.token }
  if (data.action === 'approval_approve') {
    return { action: data.action, token: data.token, signerName: data.signerName, signaturePng: data.signaturePng }
  }
  return { action: data.action, token: data.token, note: data.note }
}
