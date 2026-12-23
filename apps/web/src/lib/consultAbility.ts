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

// 상담 한 건에 대해 화면 버튼을 그릴지 정한다. 진짜 차단은 서버 RPC와 RLS다.
// 담당자만 있는 사람은 담당을 바꿀 수 없다(RLS가 42501로 거부하므로 칸을 잠근다).
export function consultAbility(
  c: Consult,
  me: { userId: string; can: Record<PermissionKey, boolean>; suspended: boolean },
): ConsultAbility {
  const mine = c.createdBy === me.userId
  const write = !me.suspended && (mine || c.assigneeId === me.userId || me.can.edit_all)
  return {
    write,
    newQuote: write && c.status !== 'closed' && c.status !== 'done',
    close: write && me.can.end_consult && c.status !== 'closed',
    reopen: write && me.can.reopen && c.status === 'closed',
    remove: write && me.can.delete && (c.signedQuoteId === null || me.can.delete_signed),
    reassign: write && (mine || me.can.edit_all),
  }
}
