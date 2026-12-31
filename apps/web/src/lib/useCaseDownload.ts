import { effectivePerm, type EffectiveInput, type Role } from '@munora/schema'
import { onScopeDispose, watch } from 'vue'
import { ERROR_MESSAGES, UI } from '../messages'
import { useSession } from '../stores/session'
import { supabase } from './supabase'

export interface DownloadJob {
  userId: string
  tenantId: string
  signal: AbortSignal
  // 서버의 지금 권한과, 담는 상담을 지금도 모두 볼 수 있는지.
  // 화면의 membership은 관리자가 회수해도 바로 바뀌지 않는다
  allowed: (consultIds: string[]) => Promise<boolean>
}

export function downloadErrorText(e: unknown): string {
  return (e as Error).message === 'forbidden' ? (ERROR_MESSAGES.forbidden as string) : UI.cases.downloadFailed
}

// ZIP 내려받기 한 건의 취소 신호. 로그아웃·계정 전환·업체 전환·권한 회수·화면 이탈이면 취소한다.
// key는 같은 화면에서 보는 대상(상담 id). 바뀌어도 취소한다.
export function useCaseDownload(key?: () => unknown): () => DownloadJob | null {
  const session = useSession()
  let controller: AbortController | null = null
  const cancel = () => controller?.abort()
  const watched = () => `${session.user?.id} ${session.membership?.tenantId} ${session.membership?.can.download} ${String(key?.())}`
  watch(watched, cancel, { flush: 'sync' })
  onScopeDispose(cancel)
  return () => {
    const userId = session.user?.id
    const tenantId = session.membership?.tenantId
    if (!userId || !tenantId || !session.membership?.can.download) return null
    controller = new AbortController()
    // 권한과 열람 범위만 함께 묻는다. 차례로 묻거나 다른 조회를 끼우면 그사이의 회수를 놓친다
    const allowed = async (consultIds: string[]) => {
      // 주소가 너무 길어지지 않게 100건씩 묻는다. 볼 수 없는 상담은 RLS가 세지 않는다
      const chunks = Array.from({ length: Math.ceil(consultIds.length / 100) }, (_, i) => consultIds.slice(i * 100, (i + 1) * 100))
      const [member, seen] = await Promise.all([
        supabase.from('memberships').select('role, tenant_id, perms, perm_sets(perms)').eq('user_id', userId).maybeSingle(),
        Promise.all(chunks.map((ids) => supabase.from('consults').select('id', { count: 'exact', head: true }).in('id', ids))),
      ])
      const failed = member.error ?? seen.find((r) => r.error)?.error
      if (failed) throw failed
      if (seen.reduce((n, r) => n + (r.count ?? 0), 0) !== consultIds.length) return false
      const row = member.data as unknown as { role: Role; tenant_id: string; perms: EffectiveInput['override']; perm_sets: { perms: EffectiveInput['set'] } | null } | null
      return row !== null && row.tenant_id === tenantId && effectivePerm({ role: row.role, override: row.perms, set: row.perm_sets?.perms }, 'download')
    }
    return { userId, tenantId, signal: controller.signal, allowed }
  }
}
