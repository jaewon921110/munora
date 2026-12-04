import { ROLES, type Role } from '@munora/schema'
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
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
  // 사용자가 바뀔 때마다 올라간다. 바뀌기 전에 시작한 조회·처리는 결과를 쓰지 못한다.
  let epoch = 0

  watch(
    () => session.user?.id,
    () => {
      epoch += 1
      members.value = []
      invites.value = []
      loading.value = false
      busy.value = false
      error.value = ''
      inviteLink.value = ''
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
      .gt('expires_at', new Date().toISOString())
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

  function setRole(userId: string, role: Role): Promise<void> {
    return run(async () => {
      await callRpc('member_set_role', { p_user: userId, p_role: role })
    })
  }

  function remove(userId: string): Promise<void> {
    return run(async () => {
      await callRpc('member_remove', { p_user: userId })
    })
  }

  function invite(email: string, role: Role): Promise<void> {
    return run(async () => {
      inviteLink.value = ''
      const mine = epoch
      const token = await callRpc('invite_create', { p_email: email, p_role: role })
      if (mine === epoch) inviteLink.value = `${location.origin}/invite/${String(token)}`
    })
  }

  function revoke(id: string): Promise<void> {
    return run(async () => {
      await callRpc('invite_revoke', { p_invitation: id })
    })
  }

  return {
    members,
    invites,
    loading,
    busy,
    error,
    inviteLink,
    canEdit,
    load,
    setRole,
    remove,
    invite,
    revoke,
  }
})
