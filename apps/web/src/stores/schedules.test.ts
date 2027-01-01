import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ERROR_MESSAGES } from '../messages'

type Result = { data: unknown; error: unknown }

const h = vi.hoisted(() => ({ rpc: vi.fn(), invoke: vi.fn(async () => ({ data: null, error: null })) }))

vi.mock('../lib/supabase', () => ({ supabase: { auth: {}, rpc: h.rpc, from: vi.fn(), functions: { invoke: h.invoke } } }))

import { useSchedules } from './schedules'
import type { Schedule } from '../lib/schedule'
import { useSession, type SessionMembership } from './session'

const ok = (data: unknown): Result => ({ data, error: null })
const fail = (message: string): Result => ({ data: null, error: { code: 'P0001', message } })
const calls = (name: string) => h.rpc.mock.calls.filter((c) => c[0] === name).map((c) => c[1])
const row = (id: string) => ({ id, version: 2, crew: [] as { userId: string; name: string }[] })

const INPUT = { consultId: 'c1', kind: 'install' as const, onDate: '2026-12-28', atTime: '14:00', memo: '열쇠', crew: ['u2'] }

function signIn(userId = 'u1') {
  const session = useSession()
  session.user = { id: userId, email: `${userId}@example.com` }
  session.membership = { tenantId: 't1' } as SessionMembership
  return session
}

beforeEach(() => {
  setActivePinia(createPinia())
  h.rpc.mockReset()
  h.invoke.mockClear()
  h.rpc.mockImplementation(async (name: string) => ok(name === 'schedule_list' ? [row('s1')] : null))
  signIn()
})

describe('일정 스토어', () => {
  it('조건대로 읽는다', async () => {
    const store = useSchedules()
    await store.load({ from: '2026-12-21', to: null, overdueBefore: '2026-12-21' })
    expect(calls('schedule_list')).toEqual([{ p_from: '2026-12-21', p_to: null, p_consult: null, p_overdue_before: '2026-12-21' }])
    expect(store.items.map((s) => s.id)).toEqual(['s1'])
    expect(store.loading).toBe(false)
    expect(store.error).toBe('')
  })

  it('저장은 인자를 그대로 보내고 마지막 조건으로 다시 읽는다', async () => {
    const store = useSchedules()
    await store.load({ from: null, to: null, consultId: 'c1' })
    expect(await store.save(null, null, INPUT)).toBe(true)
    expect(calls('schedule_save')).toEqual([
      { p_id: null, p_version: null, p_consult: 'c1', p_kind: 'install', p_on: '2026-12-28', p_at: '14:00', p_memo: '열쇠', p_crew: ['u2'] },
    ])
    expect(calls('schedule_list')).toHaveLength(2)
    expect(calls('schedule_list')[1]).toEqual(calls('schedule_list')[0])
  })

  it('저장·취소에 성공하면 담당자와 빠진 사람에게 알리라고 하고, 실패하면 하지 않는다', async () => {
    const crewed = { ...row('s1'), crew: [{ userId: 'u3', name: '시공' }] } as unknown as Schedule
    h.rpc.mockImplementation(async (name: string) => ok(name === 'schedule_list' ? [crewed] : name === 'schedule_save' ? 's1' : null))
    const store = useSchedules()
    await store.load({ from: null, to: null })
    await store.save('s1', 2, INPUT)
    expect(h.invoke).toHaveBeenLastCalledWith('push-schedule', { body: { scheduleId: 's1', removed: ['u3'] } })
    await store.cancel(crewed)
    expect(h.invoke).toHaveBeenLastCalledWith('push-schedule', { body: { scheduleId: 's1', removed: [] } })
    h.invoke.mockClear()
    await store.save(null, null, { ...INPUT, crew: [] })
    h.rpc.mockImplementation(async (name: string) => (name === 'schedule_list' ? ok([crewed]) : fail('conflict')))
    await store.save('s1', 1, INPUT)
    await store.cancel(crewed)
    expect(h.invoke).not.toHaveBeenCalled()
  })

  it('충돌이면 false와 문구를 남기고 다시 읽는다', async () => {
    const store = useSchedules()
    await store.load({ from: null, to: null })
    h.rpc.mockImplementation(async (name: string) => (name === 'schedule_list' ? ok([row('s2')]) : fail('conflict')))
    expect(await store.save('s1', 1, INPUT)).toBe(false)
    expect(store.error).toBe(ERROR_MESSAGES.conflict)
    expect(store.items.map((s) => s.id)).toEqual(['s2'])
  })

  it.each([
    ['cancel', 'schedule_cancel'],
    ['done', 'schedule_done'],
    ['undone', 'schedule_undone'],
  ] as const)('%s는 %s를 id와 버전으로 부른다', async (action, name) => {
    const store = useSchedules()
    await store.load({ from: null, to: null })
    const s = store.items[0]
    if (s === undefined) throw new Error('일정이 없다')
    expect(await store[action](s)).toBe(true)
    expect(calls(name)).toEqual([{ p_id: 's1', p_version: 2 }])
  })

  it('늦게 온 이전 읽기는 버린다', async () => {
    let release!: (r: Result) => void
    h.rpc.mockImplementationOnce(() => new Promise<Result>((resolve) => (release = resolve)))
    const store = useSchedules()
    const first = store.load({ from: '2026-12-01', to: null })
    await store.load({ from: '2027-01-01', to: null })
    release(ok([row('old')]))
    await first
    expect(store.items.map((s) => s.id)).toEqual(['s1'])
  })

  it('조건이 바뀌면 읽는 동안 이전 목록을 비운다', async () => {
    const store = useSchedules()
    await store.load({ from: null, to: null, consultId: 'c1' })
    h.rpc.mockImplementationOnce(() => new Promise<Result>(() => {}))
    void store.load({ from: null, to: null, consultId: 'c2' })
    expect(store.items).toEqual([])
  })

  it('사용자가 바뀌면 비우고, 그 전에 시작한 읽기는 버린다', async () => {
    const store = useSchedules()
    await store.load({ from: null, to: null })
    let release!: (r: Result) => void
    h.rpc.mockImplementationOnce(() => new Promise<Result>((resolve) => (release = resolve)))
    const pending = store.load({ from: null, to: null })
    signIn('u9')
    expect(store.items).toEqual([])
    release(ok([row('old')]))
    await pending
    expect(store.items).toEqual([])
  })

  it('쓰기 실패는 읽기 실패로 보이지 않고, 읽기 실패만 loadError에 남는다', async () => {
    const store = useSchedules()
    await store.load({ from: null, to: null })
    h.rpc.mockImplementation(async (name: string) => (name === 'schedule_list' ? ok([row('s1')]) : fail('conflict')))
    await store.save('s1', 1, INPUT)
    expect(store.loadError).toBe('')
    h.rpc.mockImplementation(async () => fail('forbidden'))
    await store.load({ from: null, to: null })
    expect(store.loadError).toBe(ERROR_MESSAGES.forbidden)
  })

  it('같은 업체의 구성원 정보가 새로 들어와도 목록을 지우지 않는다', async () => {
    const store = useSchedules()
    await store.load({ from: null, to: null })
    const session = useSession()
    session.membership = { tenantId: 't1' } as SessionMembership
    session.membership = null
    session.membership = { tenantId: 't1' } as SessionMembership
    expect(store.items.map((s) => s.id)).toEqual(['s1'])
  })

  it('업체가 바뀌면 비운다', async () => {
    const store = useSchedules()
    await store.load({ from: null, to: null })
    useSession().membership = { tenantId: 't2' } as SessionMembership
    expect(store.items).toEqual([])
  })

  it('겹침 확인은 실패하면 빈 목록이다', async () => {
    const store = useSchedules()
    h.rpc.mockImplementation(async () => ok([{ atTime: '14:00', kind: 'install' }]))
    expect(await store.busy('u2', '2026-12-28', null)).toEqual([{ atTime: '14:00', kind: 'install' }])
    expect(calls('schedule_busy')).toEqual([{ p_user: 'u2', p_on: '2026-12-28', p_except: null }])
    h.rpc.mockImplementation(async () => fail('forbidden'))
    expect(await store.busy('u2', '2026-12-28', null)).toEqual([])
  })
})
