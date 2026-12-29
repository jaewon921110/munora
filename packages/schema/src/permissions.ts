import type { Role } from './roles.ts'

// 권한 키 15개, 순서 고정. 마이그레이션 private.perm_keys()와 순서까지 같아야 한다(scripts/check-perm-keys.ts).
export const PERMISSION_KEYS = [
  'cost',
  'sign',
  'end_consult',
  'end_done',
  'reopen',
  'delete',
  'delete_signed',
  'crew',
  'view_all',
  'edit_all',
  'members',
  'settings',
  'stats',
  'finance',
  'download',
] as const

export type PermissionKey = typeof PERMISSION_KEYS[number]

type PermissionMap = Partial<Record<PermissionKey, boolean>>

export interface EffectiveInput {
  role: Role
  override?: PermissionMap
  set?: PermissionMap
}

// 상담사만 기본으로 갖는 키. 나머지 키는 사장·관리자만 기본으로 갖는다.
const COUNSELOR_DEFAULTS: readonly PermissionKey[] = ['cost', 'sign', 'end_consult', 'reopen', 'delete', 'crew']

export function rolePerm(role: Role, key: PermissionKey): boolean {
  switch (role) {
    case 'owner':
    case 'admin':
      return true
    case 'counselor':
      return COUNSELOR_DEFAULTS.includes(key)
    case 'staff':
      return false
  }
}

// 값이 불리언인 항목만 적용한다. 그 밖의 값은 없는 것으로 본다(SQL private.eff_perm과 같은 규칙).
function explicit(map: PermissionMap | undefined, key: PermissionKey): boolean | undefined {
  const value: unknown = map?.[key]
  return typeof value === 'boolean' ? value : undefined
}

// 유효 권한: 사장은 항상 참 > 사람별 덮어쓰기 > 권한 세트 > 역할 기본값
export function effectivePerm(input: EffectiveInput, key: PermissionKey): boolean {
  if (input.role === 'owner') {
    return true
  }
  const override = explicit(input.override, key)
  if (override !== undefined) {
    return override
  }
  const set = explicit(input.set, key)
  if (set !== undefined) {
    return set
  }
  return rolePerm(input.role, key)
}
