import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { isNavigatorOffline, reportNetwork, within } from '../lib/connection'
import type { ItemCosts } from '../lib/quote'
import { supabase } from '../lib/supabase'
import { messageFor, UI } from '../messages'
import { useSession } from './session'

// 아직 서버에 올라가지 않은 원가 한 칸. expected는 고치기 전에 읽은 서버 값이다.
interface Pending {
  expected: number | null
  value: number | null
  // 보냈는데 응답을 못 받았다. 서버에 닿았을 수 있다.
  unsure?: boolean
}

// 견적 원가(줄 키 → 원가, 0054). 서버와 이 메모리에만 있고 기기에는 남기지 않는다.
export const useQuoteCosts = defineStore('quoteCosts', () => {
  const session = useSession()
  // 견적 id → 서버에서 읽은(또는 저장한) 원가
  const saved = ref<Record<string, ItemCosts>>({})
  const pending = ref<Record<string, Record<string, Pending>>>({})
  const notice = ref('')
  // 충돌을 알렸고 아직 확인받지 못한 견적. 그동안은 저장 실패다(자동 재시도가 알림을 지우고 서명하지 않게).
  const held = new Set<string>()
  // 원가를 읽은(쓴) 순번. 쓸 때 함께 보내, 늦게 닿은 옛 요청이 뒤의 값을 덮지 못하게 한다(0054)
  const revs = new Map<string, number>()
  let openId: string | null = null
  // 사용자나 업체가 바뀔 때마다 올라간다. 바뀌기 전의 응답은 버린다.
  let generation = 0

  const pendingIds = computed(() => Object.keys(pending.value).filter((id) => Object.keys(pending.value[id]).length > 0))
  const hasPending = computed(() => pendingIds.value.length > 0)
  const has = (quoteId: string) => pendingIds.value.includes(quoteId)

  // 원가 칸을 보이고 고칠 수 있다: 권한을 서버에서 확인했고, 온라인이고, 이 견적의 원가를 읽었다
  const ready = (quoteId: string) => session.seeCost && saved.value[quoteId] !== undefined

  // 화면에 보일 원가. 볼 수 없으면 비어 있다.
  function values(quoteId: string): ItemCosts {
    if (!ready(quoteId)) return {}
    const out = { ...saved.value[quoteId] }
    for (const [key, p] of Object.entries(pending.value[quoteId] ?? {})) out[key] = p.value
    return out
  }

  async function read(quoteId: string): Promise<void> {
    if (isNavigatorOffline()) return
    const mine = generation
    try {
      const res = await within(supabase.from('quote_costs').select('items, rev').eq('quote_id', quoteId).maybeSingle())
      if (res.error) throw res.error
      if (mine !== generation || !session.seeCost) return
      const row = res.data as { items?: ItemCosts; rev?: number } | null
      revs.set(quoteId, row?.rev ?? 0)
      saved.value = { ...saved.value, [quoteId]: row?.items ?? {} }
    } catch (e) {
      reportNetwork(e)
      if (mine === generation) notice.value = messageFor(e)
    }
  }

  function open(quoteId: string | null): void {
    openId = quoteId
    notice.value = ''
    if (quoteId !== null && session.seeCost) void read(quoteId)
  }

  // 볼 수 없게 되면 읽은 원가를 버리고, 다시 확인되면 새로 읽는다. 못 보낸 값은 남긴다.
  watch(
    () => session.seeCost,
    (see) => {
      if (!see) saved.value = {}
      else if (openId !== null) void read(openId)
    },
    { flush: 'sync' },
  )

  function set(quoteId: string, key: string, value: number | null): void {
    if (!ready(quoteId) || key === '') return
    const box = pending.value[quoteId] ?? {}
    const before = box[key] ?? { expected: saved.value[quoteId][key] ?? null }
    pending.value = { ...pending.value, [quoteId]: { ...box, [key]: { ...before, value } } }
    notice.value = ''
  }

  const without = <T>(map: Record<string, T>, drop: string): Record<string, T> =>
    Object.fromEntries(Object.entries(map).filter(([k]) => k !== drop))

  function forget(quoteId: string, key: string): void {
    const box = without(pending.value[quoteId] ?? {}, key)
    pending.value = Object.keys(box).length === 0 ? without(pending.value, quoteId) : { ...pending.value, [quoteId]: box }
  }

  // 못 보낸 원가를 한 칸씩 보낸다. 견적 저장 대기열 안에서, 입력이 올라간 뒤에 부른다.
  // live: 지금 견적의 줄 키. 지운 줄의 값은 보내지 않는다.
  // 'idle' 보낼 것 없음, 'sent' 모두 올라감, 'failed' 남았거나 버려짐(이유는 notice).
  async function send(quoteId: string, live?: string[]): Promise<'idle' | 'sent' | 'failed'> {
    const mine = generation
    let sent = false
    let stale = 0
    // 다른 곳에서 먼저 고쳤다. 내 값을 버리고 서버 값을 보이며, 확인('다시 시도')을 받는다
    const conflict = (key: string) => {
      forget(quoteId, key)
      held.add(quoteId)
      notice.value = UI.quote.costConflict
      return 'failed' as const
    }
    if (held.has(quoteId)) {
      notice.value = UI.quote.costConflict
      return 'failed'
    }
    for (;;) {
      const next = Object.entries(pending.value[quoteId] ?? {})[0]
      if (next === undefined) return sent ? 'sent' : 'idle'
      const [key, { expected, value, unsure }] = next
      // 응답을 못 받았으면, 처음 값으로 되돌렸어도 서버를 확인한다
      if ((!unsure && value === expected) || (live !== undefined && !live.includes(key))) {
        forget(quoteId, key)
        continue
      }
      if (!session.seeCost) {
        notice.value = UI.quote.costUnsent
        return 'failed'
      }
      try {
        if (saved.value[quoteId] === undefined) {
          await read(quoteId)
          if (mine !== generation || saved.value[quoteId] === undefined) return 'failed'
        }
        const now = saved.value[quoteId][key] ?? null
        // 고치기 전 값 그대로이거나 이미 내 값일 때만 쓴다. 그 밖의 값은 응답을 못 받은 내 값이어도 알린다
        // (남이 같은 값을 넣은 것과 가릴 수 없다)
        if (now !== expected && now !== value) return conflict(key)
        if (!unsure && now === value) {
          forget(quoteId, key)
          continue
        }
        const res = await within(
          supabase.rpc('quote_cost_set', { p_quote: quoteId, p_key: key, p_expected: now, p_value: value, p_rev: revs.get(quoteId) ?? 0 }),
        )
        if (mine !== generation) return 'failed'
        if (res.error?.message === 'stale' && stale++ < 3) {
          // 그사이 누가 썼다. 다시 읽고 위에서 다시 가린다
          saved.value = without(saved.value, quoteId)
          continue
        }
        if (res.error?.message === 'conflict') {
          saved.value = without(saved.value, quoteId)
          await read(quoteId)
          if (mine !== generation) return 'failed'
          return conflict(key)
        }
        if (res.error?.code === '42501') {
          pending.value = without(pending.value, quoteId)
          notice.value = messageFor(res.error)
          // 권한이 줄었으면 session이 화면을 새로 부른다
          void session.refresh()
          return 'failed'
        }
        if (res.error) throw res.error
        reportNetwork(null)
        sent = true
        revs.set(quoteId, res.data as number)
        if (saved.value[quoteId] !== undefined) saved.value = { ...saved.value, [quoteId]: { ...saved.value[quoteId], [key]: value } }
        const left = pending.value[quoteId]?.[key]
        if (left === undefined) continue
        if (left.value === value) forget(quoteId, key)
        else pending.value = { ...pending.value, [quoteId]: { ...pending.value[quoteId], [key]: { expected: value, value: left.value } } }
      } catch (e) {
        reportNetwork(e)
        if (mine === generation) {
          notice.value = messageFor(e)
          const left = pending.value[quoteId]?.[key]
          if (left !== undefined) pending.value = { ...pending.value, [quoteId]: { ...pending.value[quoteId], [key]: { ...left, unsure: true } } }
        }
        return 'failed'
      }
    }
  }

  function ack(quoteId: string): void {
    held.delete(quoteId)
  }

  function reset(): void {
    generation += 1
    openId = null
    saved.value = {}
    pending.value = {}
    held.clear()
    revs.clear()
    notice.value = ''
  }

  watch(() => session.user?.id, reset, { flush: 'sync' })
  watch(
    () => session.membership?.tenantId,
    (tenant, before) => {
      if (tenant !== undefined && before !== undefined && tenant !== before) reset()
    },
    { flush: 'sync' },
  )

  // 못 보낸 원가는 메모리에만 있으므로 창을 닫기 전에 묻는다
  if (typeof window !== 'undefined') {
    window.addEventListener?.('beforeunload', (e) => {
      if (hasPending.value) e.preventDefault()
    })
  }

  return { notice, pendingIds, hasPending, has, ready, values, open, set, send, ack }
})
