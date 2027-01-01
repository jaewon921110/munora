import type { PermissionKey } from '@munora/schema'
import type { Consult } from '../stores/consults'

export interface ConsultAbility {
  write: boolean
  newQuote: boolean
  close: boolean
  reopen: boolean
  remove: boolean
  reassign: boolean
}

// 사장·관리자: 담당 변경, 작업 항목, 현장 작업비를 다룬다(0050)
export const isManager = (role: string | undefined) => role === 'owner' || role === 'admin'

// 상담 한 건에 대해 화면 버튼을 그릴지 정한다. 진짜 차단은 서버 RPC와 RLS다.
// 담당은 만든 사람으로 고정되고 사장·관리자만 바꾼다(0050 트리거가 거부한다).
export function consultAbility(
  c: Consult,
  me: { userId: string; role?: string; can: Record<PermissionKey, boolean>; suspended: boolean },
): ConsultAbility {
  const mine = c.createdBy === me.userId
  const write = !me.suspended && (mine || c.assigneeId === me.userId || me.can.edit_all)
  return {
    write,
    newQuote: write && c.status !== 'closed' && c.status !== 'done',
    close: write && me.can.end_consult && c.status !== 'closed',
    reopen: write && me.can.reopen && c.status === 'closed',
    remove: write && me.can.delete && (c.signedQuoteId === null || me.can.delete_signed),
    reassign: write && isManager(me.role),
  }
}
