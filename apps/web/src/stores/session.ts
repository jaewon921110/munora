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
  // 늦게 끝난 조회가 최신 상태를 덮어쓰지 못하게 세대 번호를 쓴다
  let generation = 0

  function clearState(): void {
    generation += 1
    user.value = null
    membership.value = null
    loadError.value = null
  }

  async function load(userId: string): Promise<void> {
    const current = ++generation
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
    user.value = { id: session.user.id, email: session.user.email ?? '' }
    membership.value = null
    await load(session.user.id)
  }

  function init(): Promise<void> {
    initPromise ??= (async () => {
      supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT') {
          clearState()
        } else if (event === 'SIGNED_IN' && session?.user.id !== user.value?.id) {
          // 콜백 안에서 supabase를 기다리면 교착되므로 한 틱 뒤에 처리한다
          setTimeout(() => {
            void applySession(session)
          }, 0)
        }
      })
      try {
        const { data } = await supabase.auth.getSession()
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
