import type { Session } from '@supabase/supabase-js'
import { PERMISSION_KEYS, ROLES, effectivePerm, type EffectiveInput, type PermissionKey, type Role } from '@munora/schema'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { offline, reportNetwork } from '../lib/connection'
import { TERMS_VERSION } from '../lib/legal'
import { clearOptionImages } from '../lib/optionImages'
import { stopPush } from '../lib/push'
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
  canManageMembers: boolean
  // 가격 설정은 settings와 cost 권한이 둘 다 있어야 한다(진짜 차단은 서버)
  canEditPricing: boolean
  suspended: boolean
  // 상담 담당자로 보이는 이름. 비어 있으면 화면 관문이 이름을 먼저 받게 한다.
  displayName: string
  // PERMISSION_KEYS 전부의 유효 권한(effectivePerm)
  can: Record<PermissionKey, boolean>
}

interface MembershipRow {
  role: string
  tenant_id: string
  perms: EffectiveInput['override']
  perm_sets: { perms: EffectiveInput['set'] } | null
  tenants: { name: string; status: string } | null
}

interface ProfileRow {
  display_name: string | null
}

function isRole(value: unknown): value is Role {
  return (ROLES as readonly unknown[]).includes(value)
}

// 본인 행만 읽는다. memberships_select 정책은 같은 업체 구성원 전부를 돌려주므로 user_id 필터가 필요하다.
async function fetchMembership(userId: string): Promise<SessionMembership | null> {
  const { data, error } = await supabase
    .from('memberships')
    .select('role, tenant_id, perms, tenants(name, status), perm_sets(perms)')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw error
  const row = data as MembershipRow | null
  if (row === null) return null
  if (!isRole(row.role) || row.tenants === null) throw new Error('invalid membership row')
  const perms = { role: row.role, override: row.perms, set: row.perm_sets?.perms }
  const canManageMembers = effectivePerm(perms, 'members')
  const canEditPricing = effectivePerm(perms, 'settings') && effectivePerm(perms, 'cost')
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('display_name')
    .eq('id', userId)
    .maybeSingle()
  if (profileError) throw profileError
  const displayName = (profile as ProfileRow | null)?.display_name ?? ''
  const can = Object.fromEntries(PERMISSION_KEYS.map((key) => [key, effectivePerm(perms, key)])) as Record<PermissionKey, boolean>
  return {
    tenantId: row.tenant_id,
    tenantName: row.tenants.name,
    role: row.role,
    canManageMembers,
    canEditPricing,
    suspended: row.tenants.status === 'suspended',
    displayName,
    can,
  }
}

// 전에 되던 원가·가격 설정이 안 되거나 소속이 없어졌다
function lost(before: SessionMembership | null, after: SessionMembership | null): boolean {
  if (before === null) return false
  if (after === null) return true
  return (before.can.cost && !after.can.cost) || (before.canEditPricing && !after.canEditPricing)
}

export const useSession = defineStore('session', () => {
  const user = ref<SessionUser | null>(null)
  const membership = ref<SessionMembership | null>(null)
  const ready = ref(false)
  const loadError = ref<string | null>(null)

  // 지금의 소속을 서버에서 읽었고 그 뒤 끊기지 않았다. 원가는 이때만 보인다
  const confirmed = ref(false)
  const seeCost = computed(() => confirmed.value && !offline.value && membership.value?.can.cost === true)
  const seePricing = computed(() => confirmed.value && !offline.value && membership.value?.canEditPricing === true)
  // 끊길 때마다 올라간다. 끊기기 전에 시작한 조회는 확인으로 치지 않는다
  let cuts = 0
  watch(
    offline,
    (down) => {
      if (!down) return
      cuts += 1
      confirmed.value = false
    },
    { flush: 'sync' },
  )

  let initPromise: Promise<void> | null = null
  // 새 조회를 시작하거나 로그아웃할 때마다 올라간다. 번호가 다른 조회는 결과를 쓰지 못한다.
  let seq = 0
  // 로그아웃 때만 올라간다. 예약된 자동 적용이 로그아웃 뒤에 세션을 되살리지 못하게 한다.
  let epoch = 0
  // 가장 최근에 시작한 조회. 밀린 조회는 이 조회가 끝날 때까지 기다린다.
  let newest: Promise<void> | null = null

  function clearState(): void {
    seq += 1
    epoch += 1
    newest = null
    user.value = null
    membership.value = null
    confirmed.value = false
    loadError.value = null
    clearOptionImages()
  }

  // 조회를 새로 시작하고 기존 조회를 밀어낸다. 밀린 호출은 가장 최근 조회가 끝난 뒤에 끝난다.
  function load(userId: string): Promise<void> {
    const mine = ++seq
    const cut = cuts
    const run = (async (): Promise<void> => {
      let row: SessionMembership | null = null
      let failure: unknown = null
      try {
        row = await fetchMembership(userId)
      } catch (error) {
        failure = error
      }
      if (mine !== seq) return newest ?? undefined
      reportNetwork(failure)
      if (failure === null) {
        // 권한이 줄었거나 업체에서 빠졌으면 화면을 새로 불러 메모리에 남은 원가·가격표를 모두 버린다
        if (lost(membership.value, row) && typeof window !== 'undefined') window.location.reload()
        // 업체가 바뀌었거나 소속이 없어졌으면 앞 업체의 옵션 그림을 치운다
        if (membership.value !== null && row?.tenantId !== membership.value.tenantId) clearOptionImages()
        membership.value = row
        loadError.value = null
        confirmed.value = cut === cuts
      } else if (membership.value === null) {
        loadError.value = messageFor(failure)
      } else {
        // 다시 확인하지 못했을 뿐이다. 알던 소속은 두고 확인만 내린다
        confirmed.value = false
      }
    })()
    newest = run
    return run
  }

  async function applySession(session: Session | null): Promise<void> {
    if (session === null) {
      clearState()
      return
    }
    const userId = session.user.id
    if (user.value?.id === userId && loadError.value === null) {
      // 같은 사용자가 이미 자리 잡았으면 진행 중인 조회만 기다린다
      if (newest) await newest
      return
    }
    if (user.value?.id !== userId) {
      clearOptionImages()
      user.value = { id: userId, email: session.user.email ?? '' }
      membership.value = null
      confirmed.value = false
    }
    loadError.value = null
    await load(userId)
  }

  function init(): Promise<void> {
    initPromise ??= (async () => {
      supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'SIGNED_OUT') {
          clearState()
          setTimeout(() => void stopPush(), 0)
          // 끊긴 채 켜면 만료된 세션을 갱신하지 못해 로그아웃처럼 보인다. 나중에 갱신되면 그때 자리 잡는다.
        } else if ((event === 'SIGNED_IN' || (event === 'TOKEN_REFRESHED' && user.value === null)) && session !== null) {
          // 콜백 안에서 supabase를 기다리면 교착되므로 한 틱 뒤에 처리한다.
          // 예약한 뒤 로그아웃이 일어났으면 세션을 되살리지 않는다.
          const scheduled = epoch
          setTimeout(() => {
            if (scheduled !== epoch) return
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
        // 로그아웃 상태로 켰다. 지난번에 못 버린 알림 토큰이 있으면 다시 한다
        if (data.session === null) void stopPush()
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
    // 가입 화면에서 동의한 약관의 판본을 계정에 남긴다
    const { data, error } = await supabase.auth.signUp({ email, password, options: { data: { terms_version: TERMS_VERSION } } })
    if (error) throw new Error(messageFor(error))
    // 확인 메일이 켜진 환경에서 이미 있는 이메일은 오류 없이 session 없는 응답이 온다.
    // 새 이메일과 구분해 알리지 않는다(가입 여부 노출 방지).
    await applySession(data.session)
  }

  // 가입 여부와 관계없이 성공으로 끝난다(Supabase가 알려 주지 않는다)
  async function requestPasswordReset(email: string): Promise<void> {
    const { error } = await supabase.auth.resetPasswordForEmail(email)
    if (error) throw new Error(messageFor(error))
  }

  async function verifyResetCode(email: string, token: string): Promise<void> {
    const { data, error } = await supabase.auth.verifyOtp({ email, token, type: 'recovery' })
    if (error) throw new Error(messageFor(error))
    await applySession(data.session)
  }

  async function changePassword(password: string): Promise<void> {
    const { error } = await supabase.auth.updateUser({ password })
    if (error) throw new Error(messageFor(error))
    // 다른 기기의 로그인은 끊는다. 실패해도 비밀번호는 이미 바뀌었다
    await supabase.auth.signOut({ scope: 'others' })
  }

  async function signOut(): Promise<void> {
    await stopPush()
    const { error } = await supabase.auth.signOut({ scope: 'local' })
    clearState()
    if (error) throw new Error(messageFor(error))
  }

  // 본인 display_name만 고친다(profiles update 권한은 display_name 한 열). 0행이면 본인 행이 없다는 뜻이라 던진다.
  async function saveDisplayName(name: string): Promise<void> {
    if (user.value === null) throw new Error(messageFor({ code: 'forbidden' }))
    const value = name.trim()
    const { data, error } = await supabase
      .from('profiles')
      .update({ display_name: value })
      .eq('id', user.value.id)
      .select('id')
    if (error) throw new Error(messageFor(error))
    if (!Array.isArray(data) || data.length === 0) throw new Error(messageFor({ code: 'not_found' }))
    if (membership.value !== null) membership.value = { ...membership.value, displayName: value }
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

  // 로그인 전에도 부른다. 확인하지 못하면(오류·8초 무응답) null: 화면은 입력칸을 보이고, 수락 때 서버가 다시 판단한다.
  async function checkInvite(token: string): Promise<boolean | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const res = await Promise.race([
        supabase.rpc('invite_check', { p_token: token }),
        new Promise<null>((resolve) => {
          timer = setTimeout(resolve, 8000, null)
        }),
      ])
      if (res === null) return null
      return !res.error && typeof res.data === 'boolean' ? res.data : null
    } catch {
      return null
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    user,
    membership,
    confirmed,
    seeCost,
    seePricing,
    ready,
    loadError,
    init,
    signIn,
    signUp,
    requestPasswordReset,
    verifyResetCode,
    changePassword,
    signOut,
    acceptInvite,
    checkInvite,
    saveDisplayName,
    refresh,
  }
})
