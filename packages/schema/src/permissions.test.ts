import { describe, expect, it } from 'vitest'
import { PERMISSION_KEYS, effectivePerm, rolePerm } from './permissions.ts'

describe('PERMISSION_KEYS', () => {
  it('정해진 순서의 권한 키 14개를 노출한다', () => {
    expect(PERMISSION_KEYS).toEqual([
      'cost', 'sign', 'end_consult', 'end_done', 'reopen', 'delete', 'delete_signed',
      'crew', 'view_all', 'edit_all', 'members', 'settings', 'stats', 'finance', 'download',
    ])
  })
})

// 역할 × 키 기본값 표 (56칸 전부). SQL 시험(supabase/tests/database/03_permissions.sql)과 같은 표다.
const COUNSELOR_KEYS = ['cost', 'sign', 'end_consult', 'reopen', 'delete', 'crew']

describe('rolePerm 기본값 표', () => {
  for (const key of PERMISSION_KEYS) {
    it(`owner/${key}`, () => expect(rolePerm('owner', key)).toBe(true))
    it(`admin/${key}`, () => expect(rolePerm('admin', key)).toBe(true))
    it(`counselor/${key}`, () => expect(rolePerm('counselor', key)).toBe(COUNSELOR_KEYS.includes(key)))
    it(`staff/${key}`, () => expect(rolePerm('staff', key)).toBe(false))
  }

  it('지정한 예시', () => {
    expect(rolePerm('counselor', 'cost')).toBe(true)
    expect(rolePerm('counselor', 'finance')).toBe(false)
    expect(rolePerm('staff', 'crew')).toBe(false)
  })
})

describe('effectivePerm 우선순위: 사장 > 사람별 덮어쓰기 > 권한 세트 > 역할 기본값', () => {
  it('세트가 역할 기본값을 덮는다', () => {
    expect(effectivePerm({ role: 'staff', set: { crew: true } }, 'crew')).toBe(true)
  })

  it('덮어쓰기가 세트보다 우선한다', () => {
    expect(effectivePerm({ role: 'staff', override: { crew: false }, set: { crew: true } }, 'crew')).toBe(false)
  })

  it('사장은 덮어쓰기가 거짓이어도 참이다', () => {
    expect(effectivePerm({ role: 'owner', override: { settings: false } }, 'settings')).toBe(true)
  })

  it('값이 불리언이 아닌 항목은 무시하고 다음 단계로 넘어간다', () => {
    const loose = { crew: undefined } as unknown as Partial<Record<'crew', boolean>>
    expect(effectivePerm({ role: 'staff', override: loose, set: { crew: true } }, 'crew')).toBe(true)
    expect(effectivePerm({ role: 'counselor', override: { cost: undefined } as never }, 'cost')).toBe(true)
  })

  it('아무 값도 없으면 역할 기본값을 쓴다', () => {
    expect(effectivePerm({ role: 'counselor' }, 'cost')).toBe(true)
    expect(effectivePerm({ role: 'counselor' }, 'finance')).toBe(false)
  })
})
