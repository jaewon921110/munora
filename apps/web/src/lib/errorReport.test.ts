import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { App } from 'vue'
import type { Router } from 'vue-router'
import { installErrorReport } from './errorReport'

const rpc = vi.fn(() => Promise.resolve({ error: null }))
vi.mock('./supabase', () => ({ supabase: { rpc: (...args: unknown[]) => rpc(...(args as [])) } }))

describe('installErrorReport', () => {
  beforeEach(() => {
    rpc.mockClear()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.stubGlobal('window', { addEventListener: () => {} })
    vi.stubGlobal('navigator', { userAgent: 'ua' })
  })

  it('경로 틀만 보내고, 같은 오류는 한 번, 다섯 건까지만 보낸다', () => {
    const app = { config: {} } as App
    const router = {
      currentRoute: { value: { matched: [{ path: '/invite/:token' }] } },
      onError: () => {},
    } as unknown as Router
    installErrorReport(app, router)
    const fail = (text: string) => app.config.errorHandler?.(new TypeError(text), null, '')

    fail('a')
    fail('a')
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('client_error_log', {
      p_message: 'TypeError: a',
      p_route: '/invite/:token',
      p_agent: 'ua',
    })

    for (const text of ['b', 'c', 'd', 'e', 'f', 'g']) fail(text)
    expect(rpc).toHaveBeenCalledTimes(5)
  })
})
