import { afterEach, expect, it, vi } from 'vitest'
import { idbBackend, upgradeDrafts, withoutCosts, type Draft } from './draftBackend'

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

it('저장소 준비는 예전 화면 탭에 막혀 있는 동안 끝나지 않고, 열리면 연결을 닫고 끝난다', async () => {
  const close = vi.fn()
  const req = { onsuccess: () => {}, result: { close } }
  const open = vi.fn(() => req)
  vi.stubGlobal('indexedDB', { open })
  let ready = false
  const done = upgradeDrafts().then(() => (ready = true))
  await Promise.resolve()
  // 버전 3: 예전 화면은 이 저장소를 더 열지 못한다
  expect(open).toHaveBeenCalledWith('doorflow-drafts', 3)
  expect(ready).toBe(false)
  req.onsuccess()
  await done
  expect(close).toHaveBeenCalled()
})

it('저장소를 못 여는 환경에서도 준비는 끝난다', async () => {
  vi.stubGlobal('indexedDB', { open: () => { throw new Error('denied') } })
  await expect(upgradeDrafts()).resolves.toBeUndefined()
})

it('예전 초안에 남은 원가를 지운다', () => {
  const old = { input: { custom: [{ name: 'a', qty: 1, price: 2, cost: 9 }] }, costs: [9], savedCosts: [9], savedCustom: '[]', items: { w: 1 }, savedItems: { w: 1 }, savedJson: '{}', rev: 1 }
  expect(withoutCosts(old as unknown as Draft)).toEqual({ input: { custom: [{ name: 'a', qty: 1, price: 2 }] }, savedJson: '{}', rev: 1 })
  expect(old.costs).toEqual([9])
})
