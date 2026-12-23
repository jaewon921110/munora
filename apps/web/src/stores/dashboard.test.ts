import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ERROR_MESSAGES } from '../messages'

type Result = { data: unknown; error: unknown }

const h = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('../lib/supabase', () => ({ supabase: { auth: {}, rpc: h.rpc, from: vi.fn() } }))

import { useDashboard } from './dashboard'
import { useSession, type SessionMembership } from './session'

const ok = (data: unknown): Result => ({ data, error: null })
const fail = (message: string): Result => ({ data: null, error: { code: 'P0001', message } })
const calls = (name: string) => h.rpc.mock.calls.filter((c) => c[0] === name).map((c) => c[1])

const TODO = { today: '2026-12-23', overdue: [], unscheduled: [], revisions: [], expiring: [], fresh: [], schedules: [] }
const SALES = { today: '2026-12-23', days: [] }

function signIn(userId = 'u1') {
  const session = useSession()
  session.user = { id: userId, email: `${userId}@example.com` }
  session.membership = { tenantId: 't1' } as SessionMembership
  return session
}

beforeEach(() => {
  setActivePinia(createPinia())
  h.rpc.mockReset()
  h.rpc.mockImplementation(async (name: string) =>
    ok(name === 'dashboard_todo' ? TODO : name === 'settlement_due' ? '2026-11' : SALES))
  signIn()
})

describe('대시보드 스토어', () => {
  it('두 함수를 인자 없이 따로 읽는다', async () => {
    const store = useDashboard()
    await store.loadTodo()
    await store.loadSales()
    expect(calls('dashboard_todo')).toEqual([undefined])
    expect(calls('dashboard_sales')).toEqual([undefined])
    expect(store.todo).toEqual(TODO)
    expect(store.sales).toEqual(SALES)
    expect(store.loadingTodo || store.loadingSales).toBe(false)
  })

  it('할 일과 함께 마감할 달을 읽고, 사용자가 바뀌면 비운다', async () => {
    const store = useDashboard()
    await store.loadTodo()
    expect(calls('settlement_due')).toEqual([undefined])
    expect(store.due).toBe('2026-11')
    useSession().user = { id: 'u2', email: 'u2@example.com' }
    expect(store.due).toBeNull()
  })

  it('마감할 달을 못 읽어도 할 일은 오류가 아니다', async () => {
    h.rpc.mockImplementation(async (name: string) => (name === 'settlement_due' ? fail('forbidden') : ok(TODO)))
    const store = useDashboard()
    await store.loadTodo()
    expect(store.todo).toEqual(TODO)
    expect(store.todoError).toBe('')
    expect(store.due).toBeNull()
  })

  it('매출이 실패해도 할 일은 남는다', async () => {
    h.rpc.mockImplementation(async (name: string) => (name === 'dashboard_todo' ? ok(TODO) : fail('forbidden')))
    const store = useDashboard()
    await Promise.all([store.loadTodo(), store.loadSales()])
    expect(store.salesError).toBe(ERROR_MESSAGES.forbidden)
    expect(store.todo).toEqual(TODO)
    expect(store.todoError).toBe('')
  })

  it('다시 읽다 실패하면 이전 값을 지우지 않는다', async () => {
    const store = useDashboard()
    await store.loadTodo()
    h.rpc.mockImplementation(async () => fail('forbidden'))
    await store.loadTodo()
    expect(store.todo).toEqual(TODO)
    expect(store.todoError).toBe(ERROR_MESSAGES.forbidden)
  })

  it('사용자가 바뀌면 비운다', async () => {
    const store = useDashboard()
    await store.loadTodo()
    await store.loadSales()
    useSession().user = { id: 'u2', email: 'u2@example.com' }
    expect(store.todo).toBeNull()
    expect(store.sales).toBeNull()
  })

  it('업체가 바뀐 뒤 늦게 온 응답은 버린다', async () => {
    let answer: (value: Result) => void = () => {}
    h.rpc.mockImplementation(() => new Promise<Result>((resolve) => { answer = resolve }))
    const store = useDashboard()
    const pending = store.loadSales()
    useSession().membership = { tenantId: 't2' } as SessionMembership
    answer(ok(SALES))
    await pending
    expect(store.sales).toBeNull()
    expect(store.loadingSales).toBe(false)
  })
})
