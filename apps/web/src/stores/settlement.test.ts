import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { seenOf, type Settlement } from '../lib/settlement'
import { ERROR_MESSAGES, NETWORK_ERROR, UI } from '../messages'

type Result = { data: unknown; error: unknown }
type Args = Record<string, unknown>

const h = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('../lib/supabase', () => ({ supabase: { auth: {}, rpc: h.rpc, from: vi.fn() } }))

import { useSession, type SessionMembership } from './session'
import { useSettlement } from './settlement'

const ok = (data: unknown): Result => ({ data, error: null })
const fail = (message: string): Result => ({ data: null, error: { code: 'P0001', message } })
const offline = (): Result => ({ data: null, error: { message: 'TypeError: fetch failed' } })
const calls = (name: string): Args[] => h.rpc.mock.calls.filter((c) => c[0] === name).map((c) => c[1] as Args)

const CLOSED = { at: '2026-12-02T01:00:00Z', byName: '김사장', note: '' }
const month = (m: string, over: Partial<Settlement> = {}): Settlement => ({
  month: m,
  today: '2026-12-23',
  data: {
    month: m,
    sales: { count: 1, supply: 1000, total: 1100 },
    ledger: { purchase: 500, payment: 0, sale: 0, receipt: 0 },
    byAssignee: [], byCrew: [], jobs: [],
  },
  closed: null,
  closedMonths: ['2026-10'],
  ...over,
})

let get: (p: string | null) => Result | Promise<Result>
let close: () => Result | Promise<Result>
let reopen: () => Result

function signIn(userId = 'u1', tenantId = 't1') {
  const session = useSession()
  session.user = { id: userId, email: `${userId}@example.com` }
  session.membership = { tenantId } as SessionMembership
}

beforeEach(() => {
  setActivePinia(createPinia())
  get = (p) => ok(month(p ?? '2026-11'))
  close = () => ok(null)
  reopen = () => ok(null)
  h.rpc.mockReset()
  h.rpc.mockImplementation(async (name: string, a: Args) => {
    if (name === 'settlement_get') return get(a.p_month as string | null)
    if (name === 'settlement_close') return close()
    if (name === 'settlement_reopen') return reopen()
    return ok(null)
  })
  signIn()
})

describe('정산 스토어: 읽기', () => {
  it('달 없이 읽으면 서버가 고른 달이 담긴다', async () => {
    const store = useSettlement()
    await store.load(null)
    expect(calls('settlement_get')).toEqual([{ p_month: null }])
    expect(store.data?.month).toBe('2026-11')
    expect(store.today).toBe('2026-12-23')
    expect(store.closedMonths).toEqual(['2026-10'])
  })

  it('달을 바꾸면 앞 달을 비우고 늦게 온 응답은 버린다', async () => {
    const store = useSettlement()
    await store.load('2026-11')
    let late: (r: Result) => void = () => {}
    get = () => new Promise<Result>((resolve) => { late = resolve })
    const slow = store.load('2026-09')
    expect(store.data).toBeNull()
    get = (p) => ok(month(String(p)))
    await store.load('2026-08')
    late(ok(month('2026-09')))
    await slow
    expect(store.data?.month).toBe('2026-08')
  })

  it('읽기에 실패해도 같은 달의 내용과 달 목록은 남는다', async () => {
    const store = useSettlement()
    await store.load('2026-11')
    get = () => offline()
    await store.load('2026-11')
    expect(store.loadError).toBe(NETWORK_ERROR)
    expect(store.data?.month).toBe('2026-11')
    await store.load('2026-09')
    expect(store.data).toBeNull()
    expect(store.today).toBe('2026-12-23')
    expect(store.closedMonths).toEqual(['2026-10'])
  })

  it('사용자나 업체가 바뀌면 비우고 앞의 응답은 버린다', async () => {
    const store = useSettlement()
    await store.load('2026-11')
    let late: (r: Result) => void = () => {}
    get = () => new Promise<Result>((resolve) => { late = resolve })
    const slow = store.load('2026-11')
    signIn('u1', 't2')
    expect([store.data, store.today, store.closedMonths]).toEqual([null, '', []])
    late(ok(month('2026-11')))
    await slow
    expect(store.data).toBeNull()
    expect(store.loading).toBe(false)
  })
})

describe('정산 스토어: 마감과 취소', () => {
  async function loaded() {
    const store = useSettlement()
    await store.load(null)
    return store
  }

  it('보던 값을 함께 보내고 같은 달을 다시 읽는다', async () => {
    const store = await loaded()
    get = (p) => ok(month(String(p), { closed: CLOSED }))
    expect(await store.close('메모')).toBe(true)
    expect(calls('settlement_close')).toEqual([
      { p_month: '2026-11', p_note: '메모', p_seen: seenOf(month('2026-11').data) },
    ])
    expect(calls('settlement_get').at(-1)).toEqual({ p_month: '2026-11' })
    expect(store.data?.closed).toEqual(CLOSED)
    expect(store.saving).toBe(false)
  })

  it('그사이 숫자가 바뀌면 새 값을 보이고 알린다', async () => {
    const store = await loaded()
    close = () => fail('conflict')
    get = () => ok(month('2026-11', { data: { ...month('2026-11').data, ledger: { purchase: 900, payment: 0, sale: 0, receipt: 0 } } }))
    expect(await store.close('')).toBe(false)
    expect(store.error).toBe(UI.settlement.changed)
    expect(store.data?.data.ledger.purchase).toBe(900)
  })

  it('응답을 잃었거나 남이 먼저 마감했으면 마감 상태를 보이고 성공으로 본다', async () => {
    for (const result of [offline, () => fail('conflict')]) {
      setActivePinia(createPinia())
      signIn()
      get = () => ok(month('2026-11'))
      const store = await loaded()
      close = result
      get = () => ok(month('2026-11', { closed: CLOSED }))
      expect(await store.close('')).toBe(true)
      expect(store.error).toBe('')
    }
  })

  it('다른 오류는 그 문구를 보인다', async () => {
    const store = await loaded()
    close = () => fail('forbidden')
    expect(await store.close('')).toBe(false)
    expect(store.error).toBe(ERROR_MESSAGES.forbidden)
  })

  it('저장 중에 또 눌러도 한 번만 보낸다', async () => {
    const store = await loaded()
    const first = store.close('')
    expect(await store.close('')).toBe(false)
    await first
    expect(calls('settlement_close')).toHaveLength(1)
  })

  it('마감하는 동안 다른 달로 가면 그 달을 덮어쓰지 않는다', async () => {
    const store = await loaded()
    let done: (r: Result) => void = () => {}
    close = () => new Promise<Result>((resolve) => { done = resolve })
    const saving = store.close('')
    await store.load('2026-09')
    done(ok(null))
    expect(await saving).toBe(true)
    expect(store.data?.month).toBe('2026-09')
    expect(store.saving).toBe(false)
  })

  it('마감 취소 뒤 다시 읽는다', async () => {
    get = () => ok(month('2026-11', { closed: CLOSED }))
    const store = await loaded()
    get = () => ok(month('2026-11'))
    expect(await store.reopen()).toBe(true)
    expect(calls('settlement_reopen')).toEqual([{ p_month: '2026-11' }])
    expect(store.data?.closed).toBeNull()
  })

  it('마감 취소에 실패하면 알린다', async () => {
    get = () => ok(month('2026-11', { closed: CLOSED }))
    const store = await loaded()
    reopen = () => fail('forbidden')
    expect(await store.reopen()).toBe(false)
    expect(store.error).toBe(ERROR_MESSAGES.forbidden)
  })
})
