import { isAuthRetryableFetchError } from '@supabase/supabase-js'
import type { Role } from '@munora/schema'

export const DEFAULT_ERROR = '처리하지 못했습니다. 잠시 후 다시 시도해 주세요.'
export const NETWORK_ERROR = '네트워크 연결을 확인한 뒤 다시 시도해 주세요.'

// 키는 RPC 원문 메시지(예: 'invalid invite') 또는 supabase 오류 코드. 원문은 화면에 보이지 않는다.
export const ERROR_MESSAGES: Record<string, string> = {
  'invalid invite': '초대가 만료됐거나 이미 사용됐거나 다른 이메일로 보낸 초대입니다.',
  'already member': '이미 다른 업체에 속해 있습니다.',
  forbidden: '이 작업을 할 권한이 없습니다.',
  'bad role': '선택한 역할이 올바르지 않습니다.',
  'last owner': '마지막 사장은 역할을 바꾸거나 뺄 수 없습니다.',
  'invalid email': '이메일 주소 형식이 올바르지 않습니다.',
  email_address_invalid: '이메일 주소 형식이 올바르지 않습니다.',
  invalid_credentials: '이메일 또는 비밀번호가 올바르지 않습니다.',
  user_already_exists: "이미 가입된 이메일입니다. '기존 계정'으로 로그인해 주세요.",
  email_exists: "이미 가입된 이메일입니다. '기존 계정'으로 로그인해 주세요.",
  weak_password: '비밀번호는 6자 이상이어야 합니다.',
}

export const ROLE_LABELS: Record<Role, string> = {
  owner: '사장',
  admin: '관리자',
  counselor: '영업팀',
  staff: '시공팀',
}

export function messageFor(error: unknown): string {
  if (isAuthRetryableFetchError(error)) return NETWORK_ERROR
  if (typeof error === 'object' && error !== null) {
    const { code, message } = error as { code?: unknown; message?: unknown }
    if (typeof code === 'string' && Object.hasOwn(ERROR_MESSAGES, code)) return ERROR_MESSAGES[code]
    if (typeof message === 'string' && Object.hasOwn(ERROR_MESSAGES, message)) return ERROR_MESSAGES[message]
    // postgrest-js는 연결 실패를 'TypeError: fetch failed' 같은 원문으로 돌려준다
    if (typeof message === 'string' && /^(TypeError|FetchError): /.test(message)) return NETWORK_ERROR
  }
  return DEFAULT_ERROR
}

// 스토어는 이미 안내 문구로 바꾼 Error만 던진다. 화면은 그 메시지를 그대로 보여 준다.
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : DEFAULT_ERROR
}
