import { afterEach, describe, expect, it, vi } from 'vitest'
import { AUTH_REDIRECT_DEFAULT, AUTH_REDIRECT_MESSAGES } from '../messages'
import { captureAuthRedirectError, parseAuthRedirectError, takeAuthRedirectMessage } from './authRedirect'

describe('parseAuthRedirectError', () => {
  it('error_code를 돌려준다', () => {
    expect(
      parseAuthRedirectError('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid'),
    ).toBe('otp_expired')
  })

  it('코드 없는 오류는 unknown', () => {
    expect(parseAuthRedirectError('#error=access_denied')).toBe('unknown')
  })

  it('정상 로그인 해시는 null', () => {
    expect(parseAuthRedirectError('#access_token=abc&type=signup')).toBeNull()
  })

  it('빈 해시는 null', () => {
    expect(parseAuthRedirectError('')).toBeNull()
  })
})

describe('captureAuthRedirectError / takeAuthRedirectMessage', () => {
  afterEach(() => {
    takeAuthRedirectMessage()
    vi.unstubAllGlobals()
  })

  function stubLocation(hash: string) {
    const replaceState = vi.fn()
    vi.stubGlobal('location', { hash, pathname: '/', search: '' })
    vi.stubGlobal('history', { state: null, replaceState })
    return replaceState
  }

  it('otp_expired면 해당 문구를 한 번만 돌려주고 해시를 지운다', () => {
    const replaceState = stubLocation('#error=access_denied&error_code=otp_expired')

    captureAuthRedirectError()

    expect(replaceState).toHaveBeenCalledWith(null, '', '/')
    expect(takeAuthRedirectMessage()).toBe(AUTH_REDIRECT_MESSAGES.otp_expired)
    expect(takeAuthRedirectMessage()).toBe('')
  })

  it('모르는 코드는 기본 문구', () => {
    stubLocation('#error=server_error&error_code=something_else')

    captureAuthRedirectError()

    expect(takeAuthRedirectMessage()).toBe(AUTH_REDIRECT_DEFAULT)
  })

  it('로그인 토큰이 든 해시는 지우고 문구는 없다', () => {
    const replaceState = stubLocation('#access_token=abc&refresh_token=def&type=signup')

    captureAuthRedirectError()

    expect(replaceState).toHaveBeenCalledWith(null, '', '/')
    expect(takeAuthRedirectMessage()).toBe('')
  })

  it('승인 링크처럼 다른 해시는 건드리지 않는다', () => {
    const replaceState = stubLocation('#Zm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyZm9vYmFyZm9')

    captureAuthRedirectError()

    expect(replaceState).not.toHaveBeenCalled()
  })
})
