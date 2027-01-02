import { afterEach, expect, it, vi } from 'vitest'
import { effectScope, type Ref } from 'vue'
import { useMedia } from './useMedia'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('글자를 입력하는 동안에는 배치를 바꾸지 않고, 칸을 벗어난 뒤에 바꾼다', () => {
  vi.useFakeTimers()
  let change = () => {}
  let blur = () => {}
  const mql = { matches: false, addEventListener: (_: string, fn: () => void) => (change = fn), removeEventListener: () => {} }
  const input = { type: 'text', addEventListener: (_: string, fn: () => void) => (blur = fn) }
  const document: { activeElement: unknown } = { activeElement: input }
  vi.stubGlobal('window', { matchMedia: () => mql })
  vi.stubGlobal('document', document)
  const matches = effectScope().run(() => useMedia('(max-width: 1023px)')) as Ref<boolean>

  mql.matches = true
  change()
  expect(matches.value).toBe(false)

  document.activeElement = null
  blur()
  vi.runAllTimers()
  expect(matches.value).toBe(true)
})
