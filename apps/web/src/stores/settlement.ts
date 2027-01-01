// 월 정산 읽기·마감·마감 취소. 모두 서버 함수로 하고, 권한과 상태 검사는 서버가 한다.
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { reportNetwork } from '../lib/connection'
import { seenOf, type Settlement } from '../lib/settlement'
import { supabase } from '../lib/supabase'
import { messageFor, UI } from '../messages'
import { useSession } from './session'

export const useSettlement = defineStore('settlement', () => {
  const session = useSession()
  const data = ref<Settlement | null>(null)
  // data와 따로 둔다: 다른 달 읽기가 실패해도 달 선택이 비지 않게
  const today = ref('')
  const closedMonths = ref<string[]>([])
  const loading = ref(false)
  const saving = ref(false)
  // error는 마지막 쓰기의 오류, loadError는 읽기의 오류
  const error = ref('')
  const loadError = ref('')

  // 읽기 순번과 계정 순번. 늦게 온 이전 응답과, 사용자·업체가 바뀌기 전의 응답을 버린다.
  let seq = 0
  let epoch = 0

  function reset(): void {
    seq += 1
    epoch += 1
    data.value = null
    today.value = ''
    closedMonths.value = []
    loading.value = false
    saving.value = false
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

  async function read(month: string | null): Promise<void> {
    const mine = ++seq
    loading.value = true
    const res = await supabase.rpc('settlement_get', { p_month: month })
    if (mine !== seq) return
    loading.value = false
    reportNetwork(res.error)
    loadError.value = res.error ? messageFor(res.error) : ''
    if (res.error) return
    const got = res.data as Settlement
    data.value = got
    today.value = got.today
    closedMonths.value = got.closedMonths
  }

  // month가 null이면 업체의 지난달
  async function load(month: string | null): Promise<void> {
    if (month === null || data.value?.month !== month) data.value = null
    error.value = ''
    await read(month)
  }

  // 마감·취소 공통. 실패해도 다시 읽어, 원하던 상태가 되어 있으면(응답을 잃었거나 남이 먼저 함) 성공으로 본다.
  async function write(name: string, args: (s: Settlement) => Record<string, unknown>, wantClosed: boolean): Promise<boolean> {
    const current = data.value
    if (current === null || saving.value) return false
    const mine = epoch
    saving.value = true
    error.value = ''
    const res = await supabase.rpc(name, args(current))
    if (mine !== epoch) return false
    reportNetwork(res.error)
    // 그사이 다른 달로 갔으면 그 화면은 건드리지 않는다
    if (data.value?.month === current.month) await read(current.month)
    if (mine !== epoch) return false
    saving.value = false
    if (!res.error) return true
    if (data.value?.month !== current.month) return false
    if ((data.value.closed !== null) === wantClosed) return true
    error.value = res.error.message === 'conflict' ? UI.settlement.changed : messageFor(res.error)
    return false
  }

  const close = (note: string) =>
    write('settlement_close', (s) => ({ p_month: s.month, p_note: note, p_seen: seenOf(s.data, s.version) }), true)
  const reopen = () => write('settlement_reopen', (s) => ({ p_month: s.month }), false)

  return { data, today, closedMonths, loading, saving, error, loadError, load, close, reopen }
})
