import { AUTH_REDIRECT_DEFAULT, AUTH_REDIRECT_MESSAGES } from '../messages'

// Supabase 인증 링크(확인 메일 등)가 실패하면 주소 해시에 #error=…&error_code=…를 붙여 돌려보낸다.
// 라우터가 화면을 옮기면 해시가 사라지므로, 클라이언트를 만들기 전에 읽어 둔다.
// 원문 error_description은 외부 입력이라 화면에 쓰지 않는다.
let pendingCode: string | null = null

export function parseAuthRedirectError(hash: string): string | null {
  const params = new URLSearchParams(hash.replace(/^#/, ''))
  if (!params.has('error') && !params.has('error_code')) return null
  return params.get('error_code') || 'unknown'
}

// 인증 링크가 붙인 해시(오류 또는 로그인 토큰)는 주소와 방문 기록에 남기지 않는다.
export function captureAuthRedirectError(): void {
  if (typeof location === 'undefined' || typeof history === 'undefined') return
  const code = parseAuthRedirectError(location.hash)
  const params = new URLSearchParams(location.hash.replace(/^#/, ''))
  if (code === null && !params.has('access_token') && !params.has('refresh_token')) return
  if (code !== null) pendingCode = code
  history.replaceState(history.state, '', location.pathname + location.search)
}

export function takeAuthRedirectMessage(): string {
  const code = pendingCode
  pendingCode = null
  if (code === null) return ''
  return AUTH_REDIRECT_MESSAGES[code] ?? AUTH_REDIRECT_DEFAULT
}
