import { UI, messageFor } from '../messages'
import { supabase } from './supabase'

// 예전에 링크로 보낸 승인 요청의 상담자 쪽. 상태를 읽고 초안으로 되돌리는 일만 남았다.
export interface ApprovalInfo {
  status: 'pending' | 'approved' | 'revision' | 'void'
  expiresAt: string
  note: string | null
}

// 상담자 화면에서 보여 줄 승인 단계. sent이고 대기 링크가 기한 안이면 sent, 지났으면 expired.
export function approvalPhase(quoteStatus: string, latest: ApprovalInfo | null, now: Date): 'sent' | 'expired' | 'revision' | null {
  if (quoteStatus === 'revision_requested') return 'revision'
  if (quoteStatus === 'sent' && latest?.status === 'pending') {
    return Date.parse(latest.expiresAt) > now.getTime() ? 'sent' : 'expired'
  }
  return null
}

// 견적 상태에 따라 고칠 수 없는 이유. 고칠 수 있으면 null.
export function lockReason(quoteStatus: string): string | null {
  if (quoteStatus === 'sent') return UI.approve.lock.sent
  if (quoteStatus === 'revision_requested') return UI.approve.lock.revision
  return null
}

// 승인 요청 취소(상담자). 실패는 안내 문구를 담아 던진다.
export async function cancelApproval(quoteId: string): Promise<void> {
  const { error } = await supabase.rpc('quote_approval_cancel', { p_quote_id: quoteId })
  if (error) throw new Error(messageFor(error))
}

// 견적의 최신 승인 요청 한 행. 열은 상담자에게 준 것만 고른다(토큰 해시·문서·원가는 읽지 않는다).
export async function readApproval(quoteId: string): Promise<ApprovalInfo | null> {
  const { data, error } = await supabase
    .from('quote_approvals')
    .select('status, expires_at, note')
    .eq('quote_id', quoteId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw new Error(messageFor(error))
  if (data === null) return null
  const row = data as { status: ApprovalInfo['status']; expires_at: string; note: string | null }
  return { status: row.status, expiresAt: row.expires_at, note: row.note }
}
