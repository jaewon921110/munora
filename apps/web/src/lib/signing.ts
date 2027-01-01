import { parseQuoteInput, priceQuote, quoteSnapshot, renderQuoteDoc, SNAPSHOT_MAX_BYTES, type DocImages, type PriceList, type QuoteInput, type Supplier } from '@munora/pricing'
import { FunctionsFetchError, FunctionsHttpError, FunctionsRelayError } from '@supabase/supabase-js'
import { within } from './connection'
import { stripCost } from './quote'
import { supabase } from './supabase'

export interface SignBody { quoteId: string; version: number; total: number; signerName: string; signaturePng: string; agreed: true; docHash: string; quoteDate: string; images?: (DocImages | null)[] }
export type SignError = 'conflict' | 'consult_closed' | 'consult_done' | 'forbidden' | 'not_found' | 'invalid_input' | 'unauthorized' | 'network' | 'internal' | 'expired' | 'too_large' | 'date_mismatch'
export type SignFailure = { kind: 'amount'; serverTotal: number } | { kind: 'error'; code: SignError }
export type SignOutcome = { kind: 'signed' } | SignFailure

const SIGN_ERRORS: readonly string[] = ['conflict', 'consult_closed', 'consult_done', 'forbidden', 'not_found', 'invalid_input', 'unauthorized', 'network', 'internal', 'expired', 'too_large', 'date_mismatch']
// 넘으면 연결 끊김(network)으로 본다. 서버는 이미 서명했을 수 있어 아래에서 서명본을 확인한다(두 번째 서명은 서버가 막는다).
const SIGN_TIMEOUT_MS = 15_000
const INTERNAL: SignFailure = { kind: 'error', code: 'internal' }

// 서버가 돌려준 오류를 화면용 결과로 옮긴다. 상태 번호가 아니라 본문의 code로 나눈다. 던지지 않는다.
export async function failure(error: unknown): Promise<SignFailure> {
  if (error instanceof FunctionsFetchError || error instanceof FunctionsRelayError) return { kind: 'error', code: 'network' }
  if (!(error instanceof FunctionsHttpError)) return INTERNAL
  let body: { code?: unknown; serverTotal?: unknown }
  try {
    body = await error.context.json()
  } catch {
    return INTERNAL
  }
  if (body.code === 'amount_mismatch' && typeof body.serverTotal === 'number') return { kind: 'amount', serverTotal: body.serverTotal }
  if (typeof body.code === 'string' && SIGN_ERRORS.includes(body.code)) return { kind: 'error', code: body.code as SignError }
  return INTERNAL
}

async function invokeSign(body: SignBody): Promise<SignOutcome> {
  try {
    const { error } = await supabase.functions.invoke('sign-quote', { body, timeout: SIGN_TIMEOUT_MS })
    return error ? await failure(error) : { kind: 'signed' }
  } catch (e) {
    return failure(e)
  }
}

// 응답이 흐려졌을 수 있으므로 충돌·연결·내부 오류에서는 서명본이 이미 있는지 한 번 더 본다.
export async function submitSignature(body: SignBody): Promise<SignOutcome> {
  const outcome = await invokeSign(body)
  if (outcome.kind !== 'error' || !['conflict', 'network', 'internal'].includes(outcome.code)) return outcome
  try {
    if ((await within(readSigned(body.quoteId))) !== null) return { kind: 'signed' }
  } catch {
    // 확인도 실패하면 원래 결과를 그대로 보여 준다
  }
  return outcome
}

// 업체 시간대(KST)의 날짜. 서버 kstStamp와 같은 계산이다.
export function kstDate(now: Date): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

// 서명 시각 문구: 2026-12-11 14:32 (KST). 서버 kstStamp와 같은 계산이다.
export function kstStamp(iso: string): string {
  const k = new Date(new Date(iso).getTime() + 9 * 60 * 60 * 1000).toISOString()
  return `${k.slice(0, 10)} ${k.slice(11, 16)}`
}

export interface SignedCopy { docHtml: string; signedAt: string; signerName: string; channel: 'onsite' | 'online' }

export async function readSigned(quoteId: string): Promise<SignedCopy | null> {
  const { data, error } = await supabase
    .from('quote_signatures')
    .select('doc_html, signed_at, signer_name, channel')
    .eq('quote_id', quoteId)
    .maybeSingle()
  if (error) throw error
  if (data === null) return null
  return {
    docHtml: data.doc_html,
    signedAt: data.signed_at,
    signerName: data.signer_name,
    channel: data.channel === 'online' ? 'online' : 'onsite',
  }
}

// 서명본 PNG는 서버가 273,090자 이하만 받는다
export const PNG_MAX = 273090
// 미리보기 상한(바이트). 서버는 서명 그림을 담은 문서를 1,048,576바이트까지 저장한다
const PREVIEW_MAX = 1_048_576 - PNG_MAX - 5_000

// 서명 전 미리보기. 원가 인자가 없고, 입력은 stripCost로 복사해 원가를 뺀 뒤 쓴다. 서명 칸은 없다.
export function previewDoc(args: {
  doc: PriceList
  input: QuoteInput
  quoteNo: string
  supplier: Supplier
  customer: { name: string; phone: string; address: string }
  now: Date
  images?: (DocImages | null)[]
}): { html: string; total: number; vat: number; quoteDate: string; oversize: boolean } {
  // 서버와 같게 읽는다(글자 앞뒤 공백을 자른다). 다르면 문서가 달라진다.
  const input = parseQuoteInput(stripCost(args.input))
  const result = priceQuote(args.doc, input)
  const quoteDate = kstDate(args.now)
  const html = renderQuoteDoc({
    quoteNo: args.quoteNo,
    date: quoteDate,
    supplier: args.supplier,
    customer: args.customer,
    input,
    result,
    vatDisplay: args.doc.settings.vatDisplay,
    images: args.images,
  })
  // 서명을 받은 뒤에 거절되지 않게, 서버가 저장하지 못할 크기인지 미리 본다
  const bytes = (s: string) => new TextEncoder().encode(s).length
  const oversize = bytes(html) > PREVIEW_MAX || bytes(JSON.stringify(quoteSnapshot(input, result))) > SNAPSHOT_MAX_BYTES
  return { html, total: result.total, vat: result.vat, quoteDate, oversize }
}
