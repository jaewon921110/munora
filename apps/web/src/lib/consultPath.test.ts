import { describe, expect, it } from 'vitest'
import { pathStep } from './consultPath'

describe('pathStep', () => {
  it('상태와 보낸 견적 여부로 지금 단계를 정한다', () => {
    expect(pathStep('open', false)).toBe(0)
    expect(pathStep('open', true)).toBe(1)
    expect(pathStep('signed', false)).toBe(3)
    expect(pathStep('done', false)).toBe(4)
    expect(pathStep('closed', true)).toBeNull()
  })
})
