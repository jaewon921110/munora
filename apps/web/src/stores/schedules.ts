// 일정 읽기·쓰기. 모두 서버 함수로 하고, 권한과 상태 검사는 서버가 한다.
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { reportNetwork } from '../lib/connection'
import { notifySchedule } from '../lib/push'
import type { Busy, Schedule, ScheduleInput } from '../lib/schedule'
import { supabase } from '../lib/supabase'
import { messageFor } from '../messages'
import { useSession } from './session'

export interface ScheduleQuery {
  from: string | null
  to: string | null
  consultId?: string
  // 이 날짜 전의 끝내지 않은 일정도 함께 읽는다
  overdueBefore?: string
}

export const useSchedules = defineStore('schedules', () => {
  const session = useSession()
  const items = ref<Schedule[]>([])
  const loading = ref(false)
  // error는 마지막 작업의 오류, loadError는 목록 읽기의 오류(쓰기 실패를 읽기 실패로 보이지 않게)
  const error = ref('')
  const loadError = ref('')
  // 일정 화면에서 고른 보기. null이면 화면 폭에 따른다. 다른 화면에 다녀와도 남는다.
  const view = ref<'list' | 'calendar' | null>(null)
  let last: ScheduleQuery | null = null
  // 읽기 순번. 늦게 온 이전 응답과, 사용자·업체가 바뀌기 전의 응답을 버린다.
  let seq = 0

  function reset(): void {
    seq += 1
    last = null
    items.value = []
    loading.value = false
    error.value = ''
    loadError.value = ''
  }
  // consults 스토어와 같은 방식. 일시적으로 없는 업체(undefined)는 업체 변경이 아니다.
  let tenantSeen: string | null = session.membership?.tenantId ?? null
  watch(
    () => session.user?.id,
    () => {
      tenantSeen = null
      reset()
    },
    { flush: 'sync' },
  )
  watch(
    () => session.membership?.tenantId,
    (tenant) => {
      if (tenant === undefined) return
      if (tenantSeen !== null && tenant !== tenantSeen) reset()
      tenantSeen = tenant
    },
    { flush: 'sync' },
  )

  async function read(q: ScheduleQuery): Promise<void> {
    const mine = ++seq
    loading.value = true
    const res = await supabase.rpc('schedule_list', {
      p_from: q.from,
      p_to: q.to,
      p_consult: q.consultId ?? null,
      p_overdue_before: q.overdueBefore ?? null,
    })
    if (mine !== seq) return
    loading.value = false
    reportNetwork(res.error)
    loadError.value = res.error ? messageFor(res.error) : ''
    if (res.error) error.value = loadError.value
    else items.value = (res.data ?? []) as Schedule[]
  }

  async function load(q: ScheduleQuery): Promise<void> {
    if (JSON.stringify(q) !== JSON.stringify(last)) items.value = []
    last = q
    error.value = ''
    loadError.value = ''
    await read(q)
  }

  // 쓰고 나서 마지막 조건으로 다시 읽는다. 실패해도 읽는다(충돌이면 새 내용을 보여야 한다).
  async function write(name: string, args: Record<string, unknown>, written?: (data: unknown) => void): Promise<boolean> {
    error.value = ''
    const res = await supabase.rpc(name, args)
    reportNetwork(res.error)
    const message = res.error ? messageFor(res.error) : ''
    if (!res.error) written?.(res.data)
    if (last !== null) await read(last)
    if (message !== '') error.value = message
    return message === ''
  }

  function save(id: string | null, version: number | null, v: ScheduleInput): Promise<boolean> {
    // p_crew가 null이면 담당자는 그대로다
    const before = items.value.find((s) => s.id === id)?.crew.map((m) => m.userId) ?? []
    const crew = v.crew ?? before
    const removed = before.filter((u) => !crew.includes(u))
    return write('schedule_save', {
      p_id: id,
      p_version: version,
      p_consult: v.consultId,
      p_kind: v.kind,
      p_on: v.onDate,
      p_at: v.atTime,
      p_memo: v.memo,
      p_crew: v.crew,
    }, (saved) => {
      if (crew.length + removed.length > 0) notifySchedule(saved as string, removed)
    })
  }
  const cancel = (s: Schedule) =>
    write('schedule_cancel', { p_id: s.id, p_version: s.version }, () => {
      if (s.crew.length > 0) notifySchedule(s.id, [])
    })
  const done = (s: Schedule) => write('schedule_done', { p_id: s.id, p_version: s.version })
  const undone = (s: Schedule) => write('schedule_undone', { p_id: s.id, p_version: s.version })

  // 겹침 알림은 참고용이라 실패하면 빈 목록이다
  async function busy(userId: string, date: string, exceptId: string | null): Promise<Busy[]> {
    const res = await supabase.rpc('schedule_busy', { p_user: userId, p_on: date, p_except: exceptId })
    return res.error ? [] : ((res.data ?? []) as Busy[])
  }

  return { items, loading, error, loadError, view, load, save, cancel, done, undone, busy }
})
