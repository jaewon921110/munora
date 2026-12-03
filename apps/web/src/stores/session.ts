import type { Session } from '@supabase/supabase-js'
import { ROLES, type Role } from '@munora/schema'
import { defineStore } from 'pinia'
import { ref } from 'vue'
import { supabase } from '../lib/supabase'
import { messageFor } from '../messages'

export interface SessionUser {
  id: string
  email: string
}

export interface SessionMembership {
  tenantId: string
  tenantName: string
  role: Role
}

interface MembershipRow {
  role: string
  tenant_id: string
  tenants: { name: string } | null
}

function isRole(value: unknown): value is Role {
  return (ROLES as readonly unknown[]).includes(value)
}

// 본인 행만 읽는다. memberships_select 정책은 같은 업체 구성원 전부를 돌려주므로 user_id 필터가 필요하다.
async function fetchMembership(userId: string): Promise<SessionMembership | null> {
  const { data, error } = await supabase
    .from('memberships')
    .select('role, tenant_id, tenants(name)')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw error
  const row = data as MembershipRow | null
  if (row === null) return null
  if (!isRole(row.role) || row.tenants === null) throw new Error('invalid membership row')
  return { tenantId: row.tenant_id, tenantName: row.tenants.name, role: row.role }
}

export const useSession = defineStore('session', () => {
  const user = ref<SessionUser | null>(null)
  const membership = ref<SessionMembership | null>(null)
  const ready = ref(false)
  const loadError = ref<string | null>(null)

  let initPromise: Promise<void> | null = null
  // 로그아웃·초기화 때만 올라간다. 예약된 작업과 늦게 끝난 조회가 이 세대를 보고 버려진다.
  let generation = 0
  // 같은 사용자의 멤버십 조회가 진행 중이면 그 결과를 함께 기다린다
  let loading: Promise<void> | null = null

  function clearState(): void {
    generation += 1
    user.value = null
    membership.value = null
    loadError.value = null
    loading = null
  }

  async function load(userId: string): Promise<void> {
    const current = generation
    try {
      const row = await fetchMembership(userId)
      if (current !== generation) return
      membership.value = row
      loadError.value = null
    } catch (error) {
      if (current !== generation) return
      membership.value = null
      loadError.value = messageFor(error)
    }
  }

  async function applySession(session: Session | null): Promise<void> {
    if (session === null) {
      clearState()
      return
    }
    const userId = session.user.id
    // 같은 사용자가 이미 자리 잡았으면 다시 조회하지 않는다. 진행 중이면 그 결과를 기다린다.
    if (user.value?.id === userId) {
      if (loading) await loading
      return
    }
    user.value = { id: userId, email: session.user.email ?? '' }
    membership.value = null
    loadError.value = null
    const run = load(userId)
    loading = run
    try {
      await run
    } finally {
      if (loading === run) loading = null
    }
  }

  function init(): Promise<void> {
    initPromise ??= (async () => {
      supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT') {
          clearState()
        } else if (event === 'SIGNED_IN' && session !== null) {
          // 콜백 안에서 supabase를 기다리면 교착되므로 한 틱 뒤에 처리한다.
          // 예약한 뒤 로그아웃이 일어났으면 세션을 되살리지 않는다.
          const scheduled = generation
          setTimeout(() => {
            if (scheduled !== generation) return
            void applySession(session)
          }, 0)
        }
      })
      try {
        const { data, error } = await supabase.auth.getSession()
        if (error) {
          clearState()
          loadError.value = messageFor(error)
          return
        }
        await applySession(data.session)
      } catch (error) {
        clearState()
        loadError.value = messageFor(error)
      } finally {
        ready.value = true
      }
    })()
    return initPromise
  }

  async function signIn(email: string, password: string): Promise<void> {
    const { data, error } = await supabase.auth.signInWithPassword({ email, password })
    if (error) throw new Error(messageFor(error))
    await applySession(data.session)
  }

  async function signUp(email: string, password: string): Promise<void> {
    const { data, error } = await supabase.auth.signUp({ email, password })
    if (error) throw new Error(messageFor(error))
    // 이메일이 이미 있으면 supabase가 오류 없이 빈 identities를 돌려준다
    if (data.user && data.user.identities?.length === 0) {
      throw new Error(messageFor({ code: 'user_already_exists' }))
    }
    await applySession(data.session)
  }

  async function signOut(): Promise<void> {
    const { error } = await supabase.auth.signOut({ scope: 'local' })
    clearState()
    if (error) throw new Error(messageFor(error))
  }

  async function refresh(): Promise<void> {
    if (user.value === null) return
    await load(user.value.id)
  }

  async function acceptInvite(token: string): Promise<void> {
    if (user.value === null) throw new Error(messageFor({ code: 'forbidden' }))
    const { error } = await supabase.rpc('invite_accept', { p_token: token })
    if (error) throw new Error(messageFor(error))
    await refresh()
  }

  return {
    user,
    membership,
    ready,
    loadError,
    init,
    signIn,
    signUp,
    signOut,
    acceptInvite,
    refresh,
  }
})
