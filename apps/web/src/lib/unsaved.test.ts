import { describe, expect, it } from 'vitest'
import { keep, take } from './unsaved'

describe('keep·take', () => {
  it('같은 사람·업체의 같은 칸에만 한 번 돌려준다', () => {
    keep('consult', 'user-a|tenant-1', { name: '손님' })
    expect(take('consult', 'user-b|tenant-1')).toBeUndefined()
    expect(take('consult', 'user-a|tenant-2')).toBeUndefined()
    expect(take('vendor', 'user-a|tenant-1')).toBeUndefined()
    expect(take('consult', 'user-a|tenant-1')).toEqual({ name: '손님' })
    expect(take('consult', 'user-a|tenant-1')).toBeUndefined()
  })
})
