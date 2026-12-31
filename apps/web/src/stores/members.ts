import { ROLES, effectivePerm, type EffectiveInput, type Role } from '@munora/schema'
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { webOrigin } from '../lib/platform'
import { supabase } from '../lib/supabase'
import { messageFor } from '../messages'
import { useSession } from './session'

export interface Member {
  userId: string
  email: string
  displayName: string | null
  role: Role
}

export interface PendingInvite {
  id: string
  email: string
  role: Role
  expiresAt: string
}

interface MemberRow {
  user_id: string
  email: string
  display_name: string | null
  role: Role
  created_at: string
}

interface InviteRow {
  id: string
  email: string
  role: Role
  expires_at: string
}

// 사장은 네 역할 모두, 관리자는 영업팀·시공팀만 다룬다. 서버 RPC가 같은 규칙으로 막는 최종 통제다.
export function assignableRoles(actor: Role): Role[] {
  switch (actor) {
    case 'owner':
      return [...ROLES]
    case 'admin':
      return ['counselor', 'staff']
    default:
      return []
  }
}

export interface ControlActor {
  role: Role
  canManageMembers: boolean
}

// 행의 변경 컨트롤을 그릴지 정한다. 본인 행과 고를 수 없는 역할의 행은 제외한다. 중지 여부는 보지 않는다(화면이 끈다).
// 초대 행처럼 사용자 id가 없는 대상은 userId를 생략한다.
export function canShowControls(
  actor: ControlActor | null,
  target: { role: Role; userId?: string },
  actorUserId: string | undefined,
): boolean {
  if (actor === null || !actor.canManageMembers) return false
  if (target.userId !== undefined && target.userId === actorUserId) return false
  return assignableRoles(actor.role).includes(target.role)
}

// 초대 폼을 그릴지 정하는 규칙. members 권한이 없으면 역할을 하나도 고를 수 없다(목록만 본다).
export function manageableRoles(actor: ControlActor | null): Role[] {
  if (actor === null || !actor.canManageMembers) return []
  return assignableRoles(actor.role)
}

async function callRpc(name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await supabase.rpc(name, args)
  if (error) throw error
  return data
}

export const useMembers = defineStore('members', () => {
  const session = useSession()
  const members = ref<Member[]>([])
  const invites = ref<PendingInvite[]>([])
  const loading = ref(false)
  const busy = ref(false)
  const error = ref('')
  const inviteLink = ref('')
  // 사용자나 업체가 바뀔 때마다 올라간다. 바뀌기 전에 시작한 조회·처리는 결과를 쓰지 못한다.
  let epoch = 0
  // ZIP 내려받기가 켜진 구성원. 읽기 전에는 꺼진 것으로 보지 않는다
  const downloaders = ref(new Set<string>())
  const downloadersLoaded = ref(false)
  // 공용 error에 넣으면 방금 한 저장의 성공 안내가 가려진다
  const downloadersError = ref('')
  // 마지막으로 본 업체. 스토어가 세션 뒤에 만들어져도 바뀜을 잡도록 시작할 때 현재 값을 적어 둔다.
  let tenantSeen: string | null = session.membership?.tenantId ?? null

  function reset(): void {
    epoch += 1
    members.value = []
    invites.value = []
    loading.value = false
    busy.value = false
    error.value = ''
    inviteLink.value = ''
    downloaders.value = new Set()
    downloadersLoaded.value = false
    downloadersError.value = ''
  }

  watch(
    () => session.user?.id,
    () => {
      tenantSeen = null
      reset()
    },
    { flush: 'sync' },
  )

  // 같은 사용자가 업체 A에서 B로 옮겨 가도 이전 업체 목록이 남지 않게 한다.
  // 일시적인 null(재조회 실패·행 없음)은 업체 변경이 아니므로 무시한다.
  watch(
    () => session.membership?.tenantId,
    (tenant) => {
      if (tenant === undefined) return
      if (tenantSeen !== null && tenant !== tenantSeen) reset()
      tenantSeen = tenant
    },
    { flush: 'sync' },
  )

  // 목록을 다시 읽는다. 안내 문구(error)는 건드리지 않는다. 실패 안내를 남겨야 하는 곳은 호출자다.
  async function readLists(mine: number): Promise<void> {
    const { data: memberData, error: memberError } = await supabase.rpc('member_list')
    if (memberError) throw memberError
    const { data: inviteData, error: inviteError } = await supabase
      .from('invitations')
      .select('id, email, role, expires_at')
      .is('accepted_at', null)
      // 취소는 만료 시각을 당긴다. 기기 시계가 아니라 DB 시각('now')으로 거른다
      .gt('expires_at', 'now')
    if (inviteError) throw inviteError
    if (mine !== epoch) return
    members.value = (memberData as MemberRow[]).map((row) => ({
      userId: row.user_id,
      email: row.email,
      displayName: row.display_name,
      role: row.role,
    }))
    invites.value = (inviteData as InviteRow[]).map((row) => ({
      id: row.id,
      email: row.email,
      role: row.role,
      expiresAt: row.expires_at,
    }))
  }

  async function load(): Promise<void> {
    const mine = epoch
    loading.value = true
    error.value = ''
    try {
      await readLists(mine)
    } catch (e) {
      if (mine === epoch) error.value = messageFor(e)
    } finally {
      if (mine === epoch) loading.value = false
    }
  }

  // 한 번에 하나만 실행한다. 처리 뒤에는 성공이든 실패든 목록을 다시 읽는다.
  async function run(action: () => Promise<void>): Promise<void> {
    if (busy.value) return
    const mine = epoch
    busy.value = true
    error.value = ''
    try {
      await action()
    } catch (e) {
      if (mine === epoch) error.value = messageFor(e)
    }
    try {
      await readLists(mine)
    } catch (e) {
      if (mine === epoch) error.value = messageFor(e)
    } finally {
      if (mine === epoch) busy.value = false
    }
  }

  function canEdit(role: Role, userId?: string): boolean {
    const me = session.membership
    if (me === null || me.suspended) return false
    return canShowControls(me, { role, userId }, session.user?.id)
  }

  // ZIP 내려받기가 되는 구성원(덮어쓰기 > 권한 세트 > 역할)
  interface PermRow {
    role: Role
    perms: EffectiveInput['override'] | null
    perm_sets: { perms: EffectiveInput['set'] } | null
  }
  const canDownload = (r: PermRow) => effectivePerm({ role: r.role, override: r.perms ?? {}, set: r.perm_sets?.perms }, 'download')
  async function readDownloaders(): Promise<void> {
    const mine = epoch
    const { data, error: failed } = await supabase.from('memberships').select('user_id, role, perms, perm_sets(perms)')
    if (mine !== epoch) return
    // 낡은 체크 상태를 보이지 않게 읽지 못한 것으로 둔다
    downloadersLoaded.value = !failed
    downloadersError.value = failed ? messageFor(failed) : ''
    if (failed) return
    const rows = (data ?? []) as unknown as (PermRow & { user_id: string })[]
    downloaders.value = new Set(rows.filter(canDownload).map((r) => r.user_id))
  }

  // 덮어쓰기 전체를 되쓰지 않고 DB가 잠근 행에서 download만 고친다. 먼저 읽지 않아 누른 사람의 세션으로 바로 나간다
  function setDownload(userId: string, on: boolean): Promise<void> {
    return run(async () => {
      await callRpc('member_set_download', { p_user: userId, p_on: on })
      await readDownloaders()
    })
  }

  function setRole(userId: string, role: Role): Promise<void> {
    return run(async () => {
      await callRpc('member_set_role', { p_user: userId, p_role: role })
      await readDownloaders()
    })
  }

  // 제거하면 대기 초대도 모두 취소되므로, 성공한 뒤 지금 보이는 초대 링크도 지운다.
  function remove(userId: string): Promise<void> {
    return run(async () => {
      await callRpc('member_remove', { p_user: userId })
      inviteLink.value = ''
    })
  }

  function invite(email: string, role: Role): Promise<void> {
    return run(async () => {
      inviteLink.value = ''
      const mine = epoch
      const token = await callRpc('invite_create', { p_email: email, p_role: role })
      if (mine === epoch) inviteLink.value = `${webOrigin()}/invite/${String(token)}`
    })
  }

  function revoke(id: string): Promise<void> {
    return run(async () => {
      await callRpc('invite_revoke', { p_invitation: id })
      inviteLink.value = ''
    })
  }

  // 화면을 떠날 때 부른다. 평문 링크는 이 화면에서만 보여 준다.
  function clearInviteLink(): void {
    inviteLink.value = ''
  }

  return {
    members,
    invites,
    loading,
    busy,
    error,
    inviteLink,
    downloaders,
    downloadersLoaded,
    downloadersError,
    readDownloaders,
    setDownload,
    canEdit,
    load,
    setRole,
    remove,
    invite,
    revoke,
    clearInviteLink,
  }
})
