import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isNetworkError, offline, reportNetwork, resetConnection, within } from './connection'

const NET = { message: 'TypeError: Failed to fetch' }

beforeEach(() => resetConnection())
afterEach(() => vi.useRealTimers())

describe('연결 상태', () => {
  it('네트워크 오류만 오프라인으로 본다', () => {
    expect(isNetworkError(NET)).toBe(true)
    expect(isNetworkError({ code: 'not_found' })).toBe(false)
    reportNetwork({ code: '42501' })
    expect(offline.value).toBe(false)
    reportNetwork(NET)
    expect(offline.value).toBe(true)
    reportNetwork(null)
    expect(offline.value).toBe(false)
  })

  it('시간 초과는 네트워크 오류다', async () => {
    vi.useFakeTimers()
    const p = within(new Promise(() => {}), 8000).catch((e: unknown) => e)
    await vi.advanceTimersByTimeAsync(8000)
    expect(isNetworkError(await p)).toBe(true)
  })

  it('시간 안에 끝나면 그 값을 돌려준다', async () => {
    expect(await within(Promise.resolve(3))).toBe(3)
  })
})
