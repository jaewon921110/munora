import { DEFAULT_ERROR, ERROR_MESSAGES, UI, messageFor } from '../messages'
import { failure, type SignError, type SignFailure } from './signing'
import { supabase } from './supabase'

// 온라인 승인 링크의 클라이언트 쪽. 고객 호출은 sign-quote 함수로, 상담자 호출은 RPC로 간다.
// 토큰은 요청 본문과 해시(#)에만 있다. 저장하거나 기록하지 않는다.

// 고객 링크 조회 결과의 상태(서버 quote_approval_view와 같은 값)
export type ApprovalState = 'pending' | 'expired' | 'approved' | 'revision' | 'void' | 'unavailable' | 'not_found'
const STATES: readonly string[] = ['pending', 'expired', 'approved', 'revision', 'void', 'unavailable', 'not_found']

// 조회가 실패하면 code를 함께 돌려준다(연결 끊김과 그 밖의 오류를 화면이 구분하게 한다)
export type ViewResult = { state: ApprovalState; docHtml?: string; expiresAt?: string } | { state: 'error'; code: SignError }

export type ActionResult = { kind: 'done' } | { kind: 'state'; state: ApprovalState } | { kind: 'error'; code: SignError }
export type CreateResult = { kind: 'created'; token: string; expiresAt: string } | { kind: 'amount'; serverTotal: number } | { kind: 'error'; code: SignError }

export interface ApprovalInfo {
  status: 'pending' | 'approved' | 'revision' | 'void'
  expiresAt: string
  note: string | null
}

// 링크 토큰: base64url 43자(서버 TOKEN_RE와 같다). 해시(#)를 뗀 값만 본다.
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/

// 링크 해시에서 토큰을 꺼낸다. 형식이 맞지 않으면 null(요청을 보내지 않는다).
export function readToken(hash: string): string | null {
  const token = hash.startsWith('#') ? hash.slice(1) : hash
  return TOKEN_RE.test(token) ? token : null
}

// 고객에게 보낼 링크. 토큰은 해시에만 싣는다(쿼리 문자열에 넣지 않는다).
export function approvalLink(origin: string, token: string): string {
  return `${origin.replace(/\/$/, '')}/approve#${token}`
}

// 문자 보내기 링크. 전화번호는 숫자만 남긴다.
export function smsHref(phone: string, text: string): string {
  return `sms:${phone.replace(/\D/g, '')}?&body=${encodeURIComponent(text)}`
}

// 상담자 화면에서 보여 줄 승인 단계. sent이고 대기 링크가 기한 안이면 sent, 지났으면 expired.
export function approvalPhase(quoteStatus: string, latest: ApprovalInfo | null, now: Date): 'sent' | 'expired' | 'revision' | null {
  if (quoteStatus === 'revision_requested') return 'revision'
  if (quoteStatus === 'sent' && latest?.status === 'pending') {
    return Date.parse(latest.expiresAt) > now.getTime() ? 'sent' : 'expired'
  }
  return null
}

// 견적 상태에 따라 고칠 수 없는 이유. 고칠 수 있으면 null.
export function lockReason(quoteStatus: string): string | null {
  if (quoteStatus === 'sent') return UI.approve.lock.sent
  if (quoteStatus === 'revision_requested') return UI.approve.lock.revision
  return null
}

// 서버 응답 본문을 확인한다. 알 수 없는 상태나 문서 없는 대기 상태는 internal 오류로 본다.
function readView(data: unknown): ViewResult {
  const body = (typeof data === 'object' && data !== null ? data : {}) as { state?: unknown; docHtml?: unknown; expiresAt?: unknown }
  if (typeof body.state !== 'string' || !STATES.includes(body.state)) return { state: 'error', code: 'internal' }
  const state = body.state as ApprovalState
  // 승인됨은 30일 동안만 서명본이 온다. 없으면 상태만 보인다.
  if (state !== 'pending' && !(state === 'approved' && typeof body.docHtml === 'string')) return { state }
  if (typeof body.docHtml !== 'string') return { state: 'error', code: 'internal' }
  const out: { state: ApprovalState; docHtml?: string; expiresAt?: string } = { state, docHtml: body.docHtml }
  if (typeof body.expiresAt === 'string') out.expiresAt = body.expiresAt
  return out
}

// 고객 쪽 호출의 응답 시간 제한. 넘으면 연결 끊김(network)으로 보고, 화면은 링크를 다시 읽는다.
export const PUBLIC_TIMEOUT_MS = 15_000

type Reply = { data: unknown } | { error: SignFailure }

// sign-quote 함수를 부른다. 던지지 않고, 성공 본문 또는 화면용 오류를 돌려준다.
async function call(body: Record<string, unknown>): Promise<Reply> {
  try {
    const { data, error } = await supabase.functions.invoke('sign-quote', { body, timeout: PUBLIC_TIMEOUT_MS })
    if (error) return { error: await failure(error) }
    return { data }
  } catch (e) {
    return { error: await failure(e) }
  }
}

// 고객 화면이 보여 줄 오류 문구. 직원용 ERROR_MESSAGES 문구는 고객에게 보이지 않게 고객용 문구로 바꾼다.
export function approvalErrorText(code: SignError): string {
  if (code === 'network') return UI.approve.offline
  if (code === 'conflict') return UI.approve.errors.conflict
  if (code === 'consult_closed') return UI.approve.errors.consultClosed
  return ERROR_MESSAGES[code] ?? DEFAULT_ERROR
}

// 링크 상태를 읽는다(고객). 인증 없이 토큰만 보낸다.
export async function viewApproval(token: string): Promise<ViewResult> {
  const reply = await call({ action: 'approval_view', token })
  if ('error' in reply) return { state: 'error', code: reply.error.kind === 'error' ? reply.error.code : 'internal' }
  return readView(reply.data)
}

// 승인·수정 요청이 응답을 잃었거나 충돌했을 때 링크 상태를 한 번 더 본다.
// target 상태가 되었으면 done, 다른 대기 밖 상태면 그 상태, 아직 대기거나 읽지 못하면 원래 오류.
async function settle(token: string, target: 'approved' | 'revision', code: SignError): Promise<ActionResult> {
  if (code === 'expired') return { kind: 'state', state: 'expired' }
  if (code === 'not_found') return { kind: 'state', state: 'not_found' }
  if (code === 'forbidden') return { kind: 'state', state: 'unavailable' }
  if (code === 'conflict' || code === 'network') {
    const view = await viewApproval(token)
    if (view.state === target) return { kind: 'done' }
    if (view.state !== 'error' && view.state !== 'pending') return { kind: 'state', state: view.state }
  }
  return { kind: 'error', code }
}

// 승인. 서명 PNG와 이름, 동의를 보낸다. 그 밖의 값은 서버가 고른 문서에 붙는다.
export async function approveApproval(token: string, signerName: string, signaturePng: string): Promise<ActionResult> {
  const reply = await call({ action: 'approval_approve', token, signerName, signaturePng, agreed: true })
  if (!('error' in reply)) return { kind: 'done' }
  return settle(token, 'approved', errorCode(reply.error))
}

// 수정 요청. 메시지만 보낸다.
export async function reviseApproval(token: string, note: string): Promise<ActionResult> {
  const reply = await call({ action: 'approval_revise', token, note })
  if (!('error' in reply)) return { kind: 'done' }
  return settle(token, 'revision', errorCode(reply.error))
}

// 승인 링크 만들기(상담자, 사용자 로그인 필요). 토큰은 이 응답에서만 한 번 보인다.
export async function createApproval(args: { quoteId: string; version: number; total: number }): Promise<CreateResult> {
  const reply = await call({ action: 'approval_create', ...args })
  if ('error' in reply) {
    if (reply.error.kind === 'amount') return { kind: 'amount', serverTotal: reply.error.serverTotal }
    return { kind: 'error', code: reply.error.code }
  }
  const body = reply.data as { token: string; expiresAt: string }
  return { kind: 'created', token: body.token, expiresAt: body.expiresAt }
}

// 합계가 바뀌었을 때처럼 금액 응답이 오는 경우는 승인 흐름에서 internal로 본다.
function errorCode(error: SignFailure): SignError {
  return error.kind === 'error' ? error.code : 'internal'
}

// 승인 요청 취소(상담자). 실패는 안내 문구를 담아 던진다.
export async function cancelApproval(quoteId: string): Promise<void> {
  const { error } = await supabase.rpc('quote_approval_cancel', { p_quote_id: quoteId })
  if (error) throw new Error(messageFor(error))
}

// 링크 재발급(상담자). 새 토큰은 이 응답에서만 한 번 보인다. 실패는 안내 문구를 담아 던진다.
export async function reissueApproval(quoteId: string): Promise<{ token: string; expiresAt: string }> {
  const { data, error } = await supabase.rpc('quote_approval_reissue', { p_quote_id: quoteId })
  if (error) throw new Error(messageFor(error))
  return data as { token: string; expiresAt: string }
}

// 견적의 최신 승인 요청 한 행. 열은 상담자에게 준 것만 고른다(토큰 해시·문서·원가는 읽지 않는다).
export async function readApproval(quoteId: string): Promise<ApprovalInfo | null> {
  const { data, error } = await supabase
    .from('quote_approvals')
    .select('status, expires_at, note')
    .eq('quote_id', quoteId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw new Error(messageFor(error))
  if (data === null) return null
  const row = data as { status: ApprovalInfo['status']; expires_at: string; note: string | null }
  return { status: row.status, expiresAt: row.expires_at, note: row.note }
}
