import { describe, expect, it } from 'vitest'
import { ROLES } from './index.ts'

describe('ROLES', () => {
  it('정의된 역할 값을 순서대로 노출한다', () => {
    expect(ROLES).toEqual(['owner', 'admin', 'counselor', 'staff'])
  })
})
