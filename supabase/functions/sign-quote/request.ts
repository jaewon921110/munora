import { z } from 'zod'

// 서명 요청 본문의 상한. DB CHECK(서명 이미지 길이)와 같은 값을 쓴다.
export const MAX_BODY_CHARS = 400_000
export const SIGNATURE_MAX_CHARS = 273_090

const SIGNATURE_PREFIX = 'data:image/png;base64,iVBORw0KGgo'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const BASE64_RE = /^[A-Za-z0-9+/=]*$/

export type SignErrorCode =
  | 'unauthorized'
  | 'invalid_input'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'consult_closed'
  | 'amount_mismatch'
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
}

const signature = z.string().refine(
  (s) => s.length <= SIGNATURE_MAX_CHARS
    && s.startsWith(SIGNATURE_PREFIX)
    && BASE64_RE.test(s.slice(SIGNATURE_PREFIX.length)),
  'signaturePng',
)

const body = z.strictObject({
  quoteId: z.string().refine((s) => UUID_RE.test(s), 'quoteId'),
  version: z.int().min(1),
  total: z.int().min(0),
  signerName: z.string().trim().min(1).max(60),
  signaturePng: signature,
  agreed: z.literal(true),
})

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
  const { quoteId, version, total, signerName, signaturePng } = parsed.data
  return { quoteId, version, total, signerName, signaturePng }
}
