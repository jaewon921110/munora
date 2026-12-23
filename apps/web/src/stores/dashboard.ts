// 홈 대시보드 읽기. 할 일과 매출은 따로 읽어, 하나가 실패해도 다른 쪽은 남는다. 범위와 권한은 서버가 정한다.
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { reportNetwork } from '../lib/connection'
import type { DashboardTodo, Sales } from '../lib/dashboard'
import { supabase } from '../lib/supabase'
import { messageFor } from '../messages'
import { useSession } from './session'

// 함수 하나의 결과. 순번이 다르면(새로 읽기 시작했거나 비웠으면) 늦게 온 응답을 버린다.
function reader<T>(name: string) {
  const data = ref<T | null>(null)
  const loading = ref(false)
  const error = ref('')
  let seq = 0

  function reset(): void {
    seq += 1
    data.value = null
    loading.value = false
    error.value = ''
  }

  // 실패해도 이전 값은 남긴다
  async function load(): Promise<void> {
    const mine = ++seq
    loading.value = true
    error.value = ''
    const res = await supabase.rpc(name)
    if (mine !== seq) return
    loading.value = false
    reportNetwork(res.error)
    if (res.error) error.value = messageFor(res.error)
    else data.value = res.data as T
  }

  return { data, loading, error, load, reset }
}

export const useDashboard = defineStore('dashboard', () => {
  const session = useSession()
  const todo = reader<DashboardTodo>('dashboard_todo')
  const sales = reader<Sales>('dashboard_sales')
  // 마감할 달. 실패해도 알리지 않는다(알림 한 줄이 빠질 뿐이다)
  const due = reader<string>('settlement_due')

  function reset(): void {
    todo.reset()
    sales.reset()
    due.reset()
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

  return {
    todo: todo.data,
    todoError: todo.error,
    loadingTodo: todo.loading,
    loadTodo: () => Promise.all([todo.load(), due.load()]),
    due: due.data,
    sales: sales.data,
    salesError: sales.error,
    loadingSales: sales.loading,
    loadSales: sales.load,
  }
})
