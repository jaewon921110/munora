import { describe, expect, it } from 'vitest'
import { groupDigits } from './format.ts'

describe('groupDigits', () => {
  it.each([[0, '0'], [999, '999'], [1000, '1,000'], [1234567, '1,234,567'], [-5000, '-5,000'], [1000000000000, '1,000,000,000,000']])(
    '%i → %s', (n, s) => expect(groupDigits(n)).toBe(s))
  it('ko-KR 지역 표기와 같다', () => {
    for (const n of [0, 7, 12345, -987654321, 2 ** 40]) expect(groupDigits(n)).toBe(n.toLocaleString('ko-KR'))
  })
})
