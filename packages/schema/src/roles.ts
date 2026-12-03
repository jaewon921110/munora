export const ROLES = ['owner', 'admin', 'counselor', 'staff'] as const
export type Role = typeof ROLES[number]
