import { afterEach, expect, it, vi } from 'vitest'
import { idbBackend } from './draftBackend'

afterEach(() => vi.unstubAllGlobals())

it('끊긴 연결은 버리고 다음 작업에서 다시 연다', async () => {
  const open = vi.fn(() => {
    const req = { onsuccess: () => {}, result: { transaction: () => { throw new Error('closed') }, close: vi.fn() } }
    queueMicrotask(() => req.onsuccess())
    return req
  })
  vi.stubGlobal('indexedDB', { open })
  const backend = idbBackend()
  if (backend === null) throw new Error('indexedDB가 없다')
  await expect(backend.all()).rejects.toThrow('closed')
  await expect(backend.all()).rejects.toThrow('closed')
  expect(open).toHaveBeenCalledTimes(2)
})
