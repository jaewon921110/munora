import { createPinia, setActivePinia } from 'pinia'
import { parsePriceList, type PriceList, type QuoteInput } from '@munora/pricing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { offline, resetConnection } from '../lib/connection'
import { memoryBackend, type Draft } from '../lib/draftBackend'
import { ERROR_MESSAGES } from '../messages'

interface Op {
  name: string
  args: unknown[]
}

interface Call {
  table: string
  ops: Op[]
}

type Result = { data: unknown; error: unknown }
type Costs = (number | null)[]

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  // 표 호출 기록(테이블과 메서드 순서)
  calls: [] as { table: string; ops: { name: string; args: unknown[] }[] }[],
  // 표 응답을 정한다
  respond: (() => ({ data: null, error: null })) as (call: {
    table: string
    ops: { name: string; args: unknown[] }[]
  }) => Result | Promise<Result>,
  // RPC 응답을 정한다
  rpcRespond: (() => ({ data: null, error: null })) as (name: string, args: unknown) => Result,
}))

vi.mock('../lib/supabase', () => ({
  supabase: { auth: {}, rpc: h.rpc, from: h.from },
}))

import { useConsults } from './consults'
import { useDrafts } from './drafts'
import { useOfflineCache } from './offlineCache'
import { useQuoteEditor } from './quoteEditor'
import { useSession, type SessionMembership } from './session'

// 시험용 가격표: 상품 2(3연동·여닫이), 그룹 2(필수 단일 색상, 선택 다중 부가), 수량당 그룹 1, 현장 표시 자동 항목 1, 지역 1
function fixture(): PriceList {
  return parsePriceList({
    version: 1,
    settings: { vatRatePct: 10, vatDisplay: 'exclusive', maxDiscountPct: 50, discountWarnPct: 20, costEstimatePct: 60 },
    products: [
      { id: 'p1', name: '3연동', price: 1_000_000, cost: 600_000, leaves: 3, auto: false, groupIds: ['color', 'extra', 'qty'], disabledOptionIds: [] },
      { id: 'p2', name: '여닫이', price: 500_000, leaves: 1, auto: false, groupIds: ['color'], disabledOptionIds: ['c3'] },
    ],
    groups: [
      { id: 'color', name: '색상', select: 'single', required: true, unit: 'fixed' },
      { id: 'extra', name: '부가', select: 'multi', required: false, unit: 'fixed' },
      { id: 'qty', name: '잠금', select: 'multi', required: false, unit: 'per_qty', qtyBasis: 'leaves' },
    ],
    options: [
      { id: 'c1', groupId: 'color', name: '화이트', price: 0 },
      { id: 'c2', groupId: 'color', name: '블랙', price: 60_000, cost: 30_000 },
      { id: 'c3', groupId: 'color', name: '그레이', price: 20_000 },
      { id: 'x1', groupId: 'extra', name: '도어스톱', price: 15_000 },
      { id: 'q1', groupId: 'qty', name: '잠금장치', price: 10_000, cost: 5_000 },
    ],
    autoItems: [
      { id: 'kick', name: '하부 몰딩', price: 15_000, unit: 'fixed', when: { match: 'all', conds: [{ type: 'context_flag', flag: 'kick' }] } },
    ],
    promos: [],
    areas: [{ id: 'r1', name: '서울', fee: 50_000 }],
  })
}

const FX = fixture()
// 최신 가격표: 상품 1의 부가 옵션(x1)을 뺀 버전. 문 1만 금액이 달라진다.
const LATEST = { ...FX, options: FX.options.filter((o) => o.id !== 'x1') } as PriceList

const CONSULT_ROW = {
  id: 'c1',
  customer_name: '홍길동',
  customer_phone: '010-1234-5678',
  site_address: '서울시 강남구',
  memo: '',
  assignee_id: null,
  created_by: 'u1',
  status: 'open',
  signed_quote_id: null,
  version: 3,
  created_at: '2026-12-01T00:00:00Z',
  updated_at: '2026-12-01T00:00:00Z',
}

const ALL = Object.fromEntries(
  ['cost', 'sign', 'end_consult', 'end_done', 'reopen', 'delete', 'delete_signed', 'crew', 'view_all', 'edit_all', 'members', 'settings', 'stats', 'finance', 'download'].map(
    (k) => [k, true],
  ),
)

function membership(over: Partial<SessionMembership> = {}): SessionMembership {
  return {
    tenantId: 't1',
    tenantName: '샘플 업체',
    role: 'owner',
    canManageMembers: true,
    canEditPricing: true,
    suspended: false,
    displayName: '김사장',
    can: ALL as SessionMembership['can'],
    ...over,
  }
}

// 시험 중 DB에 있는 견적안 상태(상태·입력)와 원가 행
let dbStatus = 'draft'
let dbConsultStatus = 'open'
let dbInput: QuoteInput
let dbCosts: Costs | null = null
let dbItems: Record<string, number | null> = {}
let dbVersion = 1
let dbPriceList = 'v1'

// 객체 키 순서만 뒤집는다(jsonb는 키 순서를 보존하지 않으므로 서버가 이렇게 돌려줄 수 있다)
function reverseKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(reverseKeys)
  if (v !== null && typeof v === 'object') {
    return Object.fromEntries(Object.keys(v).reverse().map((k) => [k, reverseKeys((v as Record<string, unknown>)[k])]))
  }
  return v
}

function makeDoor(productId: string, options: Record<string, string[]>, label: string) {
  return { label, productId, options, context: { widthMm: 1200, heightMm: 2300, qty: {}, flags: [] } }
}

function quoteRow(id: string) {
  return {
    id,
    quote_no: `Q-${id}`,
    consult_id: 'c1',
    status: dbStatus,
    version: dbVersion,
    price_list_version_id: dbPriceList,
    input: dbInput,
  }
}

// 체인을 흉내 낸다. 메서드는 기록만 하고, await하면 h.respond가 정한 응답을 준다.
function builder(table: string) {
  const call: Call = { table, ops: [] }
  h.calls.push(call)
  const chain: Record<string, unknown> = {}
  const step =
    (name: string) =>
    (...args: unknown[]) => {
      call.ops.push({ name, args })
      return chain
    }
  for (const name of ['select', 'insert', 'update', 'delete', 'eq', 'in', 'order', 'range', 'abortSignal', 'setHeader']) chain[name] = step(name)
  const run = (): Promise<Result> => Promise.resolve(h.respond(call))
  chain.maybeSingle = () => {
    call.ops.push({ name: 'maybeSingle', args: [] })
    return run()
  }
  chain.then = (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => run().then(res, rej)
  return chain
}

const has = (call: Call, name: string) => call.ops.some((o) => o.name === name)
const eqOf = (call: Call, column: string) => call.ops.find((o) => o.name === 'eq' && o.args[0] === column)?.args[1]
const payloadOf = (call: Call) => call.ops.find((o) => o.name === 'update' || o.name === 'insert')?.args[0] as Record<string, unknown>
const updates = (table: string) => h.calls.filter((c) => c.table === table && has(c, 'update'))

// 기본 응답: 견적안·상담·원가 읽기와 견적안·원가 쓰기(한 행 성공)
function defaultRespond(call: Call): Result {
  if (call.table === 'quotes' && has(call, 'maybeSingle')) {
    const embed = String(call.ops.find((o) => o.name === 'select')?.args[0]).includes('quote_costs')
    const costs = dbCosts === null ? null : { custom: dbCosts, items: dbItems }
    return { data: { ...quoteRow(String(eqOf(call, 'id'))), ...(embed ? { quote_costs: costs } : {}) }, error: null }
  }
  if (call.table === 'consults' && has(call, 'maybeSingle')) return { data: { ...CONSULT_ROW, status: dbConsultStatus }, error: null }
  if (call.table === 'quotes' && has(call, 'update')) {
    // DB 트리거처럼, 직접 입력이 바뀐 저장은 원가 행을 지운다
    const next = (payloadOf(call) as { input: QuoteInput }).input
    // DB 규칙(0050): 일반 줄이 바뀌면 일반 줄 원가를 지우고, 청구 줄만 바뀌면 원가가 줄을 따라간다. 항목 원가는 그대로다.
    const plain = (q: QuoteInput) => JSON.stringify(q.custom.filter((l) => !l.item).map((l) => [l.name, l.qty, l.price]))
    if (plain(next) !== plain(dbInput)) dbCosts = Object.keys(dbItems).length > 0 ? next.custom.map(() => null) : null
    else if (dbCosts !== null) {
      const old = dbCosts
      dbCosts = next.custom.map((l) =>
        l.item ? null : (old[dbInput.custom.findIndex((o) => !o.item && o.name === l.name)] ?? null),
      )
    }
    return { data: [{ version: 2 }], error: null }
  }
  if (call.table === 'quote_costs' && has(call, 'maybeSingle')) {
    return { data: dbCosts === null ? null : { custom: dbCosts, items: dbItems }, error: null }
  }
  if (call.table === 'quote_costs' && has(call, 'update')) return { data: [{ quote_id: 'q1' }], error: null }
  return { data: null, error: null }
}

// 로그인 상태(사장, 업체 t1, 사용자 u1)를 세션 스토어에 직접 넣는다. 초기화 조회는 이 시험의 대상이 아니다.
function signIn(over: Partial<SessionMembership> = {}) {
  const session = useSession()
  session.user = { id: 'u1', email: 'u1@example.com' }
  session.membership = membership(over)
  return session
}

// 견적 q1을 연다(편집 스토어를 만들기 전에 로그인해야 한다)
async function openQuote(over: Partial<SessionMembership> = {}) {
  signIn(over)
  const store = useQuoteEditor()
  await store.load('q1')
  return store
}

// 대기 중인 Promise 체인이 끝날 때까지 미세 작업을 넘긴다
async function settle(): Promise<void> {
  for (let i = 0; i < 60; i++) await Promise.resolve()
}

beforeEach(() => {
  // Node 24의 navigator.locks는 시험 사이에 잠금이 남는다(Node 22에는 없다). 잠금 시험만 따로 흉내 낸다.
  vi.stubGlobal('navigator', { onLine: true })
  vi.useFakeTimers()
  vi.clearAllMocks()
  h.calls.length = 0
  dbStatus = 'draft'
  dbConsultStatus = 'open'
  dbCosts = null
  dbItems = {}
  dbVersion = 1
  dbPriceList = 'v1'
  dbInput = {
    doors: [makeDoor('p1', { color: ['c1'] }, '현관'), makeDoor('p2', { color: ['c1'] }, '거실')],
    areaId: 'r1',
    custom: [{ name: '보강', qty: 2, price: 15_000 }],
    discountPct: 0,
  }
  h.respond = defaultRespond
  h.rpcRespond = (name) => {
    if (name === 'price_list_version_for_quote') return { data: { id: 'v1', seq: 1, doc: FX }, error: null }
    if (name === 'price_list_current') return { data: { id: 'v1', seq: 1, doc: FX }, error: null }
    return { data: null, error: null }
  }
  setActivePinia(createPinia())
  h.from.mockImplementation((table: string) => builder(table))
  h.rpc.mockImplementation((name: string, args: unknown) => {
    // 직접 입력 저장 함수는 원가를 다시 확인한 뒤의 견적안 갱신이다. 갱신 한 건으로 기록해 견적안 쓰기를 보는 시험이 그대로 통한다.
    if (name === 'quote_input_update') {
      const a = args as { p_quote: string; p_version: number; p_input: QuoteInput; p_expected_costs: unknown }
      if (JSON.stringify(dbCosts ?? []) !== JSON.stringify(a.p_expected_costs)) {
        const rejected = Promise.resolve({ data: null, error: { message: 'conflict' } })
        return Object.assign(rejected, { abortSignal: () => rejected, setHeader: () => ({ abortSignal: () => rejected }) })
      }
      const chain = h.from('quotes') as Record<string, (...v: unknown[]) => unknown>
      chain.update({ input: a.p_input })
      chain.eq('id', a.p_quote)
      chain.eq('version', a.p_version)
      return chain
    }
    // 원가 저장 함수는 조건부 원가 갱신 한 건으로 기록한다. 0행(값이 달라짐)은 서버가 conflict로 거절한다.
    if (name === 'quote_costs_save') {
      const a = args as { p_quote: string; p_expected: unknown; p_custom: unknown; p_expected_items: Record<string, number | null>; p_items: Record<string, number | null> }
      const chain = h.from('quote_costs') as Record<string, (...v: unknown[]) => unknown> & PromiseLike<Result>
      const items = Object.keys(a.p_items)
      chain.update({ custom: a.p_custom, ...(items.length > 0 ? { items: a.p_items } : {}) })
      chain.eq('quote_id', a.p_quote)
      chain.eq('custom', JSON.stringify(a.p_expected))
      return {
        abortSignal: (signal: unknown) => {
          chain.abortSignal(signal)
          return chain.then((r) => {
            if (r.error) return r
            if ((r.data as unknown[] | null)?.length === 0 || items.some((k) => (dbItems[k] ?? null) !== (a.p_expected_items[k] ?? null)))
              return { data: null, error: { message: 'conflict' } }
            dbItems = { ...dbItems, ...a.p_items }
            return { data: null, error: null }
          })
        },
      }
    }
    // 실제 rpc 빌더처럼 abortSignal을 이어 부를 수 있다
    const res = Promise.resolve(h.rpcRespond(name, args))
    return Object.assign(res, { abortSignal: () => res })
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('useQuoteEditor 자동 저장', () => {
  it('두 번 change → 1초 전에는 쓰기 없음, 1초 뒤 update 한 번', async () => {
    const store = await openQuote()
    store.change((i) => {
      i.discountPct = 3
    })
    await vi.advanceTimersByTimeAsync(500)
    store.change((i) => {
      i.discountPct = 4
    })
    await vi.advanceTimersByTimeAsync(999)
    expect(updates('quotes')).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(updates('quotes')).toHaveLength(1)
    expect(payloadOf(updates('quotes')[0]).input).toMatchObject({ discountPct: 4 })
  })

  it('견적 입력을 쓰는 세 경로는 모두 열림 방향을 아는 화면이라는 표시를 보낸다(0043)', async () => {
    h.rpcRespond = (name) => ({
      data: name.startsWith('price_list_') ? { id: name === 'price_list_current' ? 'v2' : 'v1', seq: 2, doc: FX } : null,
      error: null,
    })
    const store = await openQuote()
    store.change((i) => {
      i.discountPct = 3
    })
    await store.flush()
    store.change((i) => {
      i.custom[0].name = '보강판'
    })
    await store.flush()
    await store.reprice()
    const sent = updates('quotes').map((c) => c.ops.find((o) => o.name === 'setHeader')?.args)
    expect(h.rpc.mock.calls.filter(([name]) => name === 'quote_input_update')).toHaveLength(1)
    expect(sent).toEqual([['x-munora-quote', '3'], ['x-munora-quote', '3'], ['x-munora-quote', '3']])
  })

  it('첫 저장이 version: 2를 돌려주면 다음 저장은 .eq(version, 2)이고 state === saved', async () => {
    const store = await openQuote()
    let n = 0
    h.respond = (call) => {
      if (call.table === 'quotes' && has(call, 'update')) {
        n += 1
        return { data: [{ version: n === 1 ? 2 : 3 }], error: null }
      }
      return defaultRespond(call)
    }
    store.change((i) => {
      i.discountPct = 3
    })
    expect(await store.flush()).toBe(true)
    store.change((i) => {
      i.discountPct = 4
    })
    expect(await store.flush()).toBe(true)
    const ups = updates('quotes')
    expect(eqOf(ups[1], 'version')).toBe(2)
    expect(store.state).toBe('saved')
  })

  it('update 0행 → state === conflict, 이후 change·flush에서 쓰기 호출 없음', async () => {
    const store = await openQuote()
    h.respond = (call) => (call.table === 'quotes' && has(call, 'update') ? { data: [], error: null } : defaultRespond(call))
    store.change((i) => {
      i.discountPct = 3
    })
    expect(await store.flush()).toBe(false)
    expect(store.state).toBe('conflict')
    expect(store.error).toBe(ERROR_MESSAGES.conflict)
    store.change((i) => {
      i.discountPct = 9
    })
    expect(await store.flush()).toBe(false)
    await vi.advanceTimersByTimeAsync(2000)
    expect(updates('quotes')).toHaveLength(1)
    // 원가는 견적과 함께 읽는다. 따로 읽거나 쓰지 않는다.
    expect(h.calls.filter((c) => c.table === 'quote_costs')).toHaveLength(0)
  })

  it('update 0행이고 서버에 저장된 입력이 우리 저장과 다르면 conflict(다른 사람이 먼저 고침)', async () => {
    const store = await openQuote()
    // 다른 탭이 서버에 다른 할인율을 저장해 두었다
    dbInput = { ...dbInput, discountPct: 5 }
    h.respond = (call) => (call.table === 'quotes' && has(call, 'update') ? { data: [], error: null } : defaultRespond(call))
    store.change((i) => {
      i.discountPct = 3
    })
    expect(await store.flush()).toBe(false)
    expect(store.state).toBe('conflict')
    expect(store.error).toBe(ERROR_MESSAGES.conflict)
  })

  it('직접 입력 원가가 있는 저장: update의 input에 cost 키 없음, 그 뒤 quote_costs 쓰기의 custom이 [5000]', async () => {
    const store = await openQuote()
    store.change((i, c) => {
      i.discountPct = 3
      c[0] = 5000
    })
    expect(await store.flush()).toBe(true)
    const up = updates('quotes')[0]
    expect(JSON.stringify(payloadOf(up))).not.toContain('"cost"')
    const costWrite = h.calls.find((c) => c.table === 'quote_costs' && has(c, 'update'))
    expect(costWrite && payloadOf(costWrite)).toEqual({ custom: [5000] })
    expect(costWrite).toBeDefined()
    expect(h.calls.indexOf(up)).toBeLessThan(h.calls.indexOf(costWrite as Call))
  })

  it('원가만 바꿈 → quotes update 없음, quote_costs만', async () => {
    const store = await openQuote()
    store.change((_i, c) => {
      c[0] = 5000
    })
    expect(await store.flush()).toBe(true)
    expect(updates('quotes')).toHaveLength(0)
    expect(updates('quote_costs')).toHaveLength(1)
    expect(payloadOf(updates('quote_costs')[0])).toEqual({ custom: [5000] })
    expect(h.rpc).toHaveBeenCalledWith('quote_costs_save', expect.objectContaining({ p_version: 1 }))
  })

  it('문당 줄의 수량만 바뀌면 원가 행이 남으므로 원가를 함께 고쳐도 충돌이 아니다', async () => {
    dbCosts = [null]
    dbItems = { w1: 5000 }
    dbInput = { ...dbInput, custom: [{ ...dbInput.custom[0], item: 'w1', perDoor: true }] }
    const store = await openQuote()
    store.change((i, c) => {
      i.custom[0].qty = 3
      c[0] = 6000
    })
    expect(await store.flush()).toBe(true)
    expect(payloadOf(updates('quote_costs')[0])).toEqual({ custom: [null], items: { w1: 6000 } })
  })

  it('청구 줄을 넣고 원가를 함께 고쳐도 기존 원가는 남고 충돌이 아니다', async () => {
    dbCosts = [5000]
    const store = await openQuote()
    store.change((i, c) => {
      i.custom.push({ name: '철거비', qty: 1, price: 1, item: 'w1' })
      c.push(null)
      c[0] = 6000
    })
    expect(await store.flush()).toBe(true)
    expect(payloadOf(updates('quote_costs')[0])).toEqual({ custom: [6000, null] })
  })

  const billed = { name: '철거비', qty: 1, price: 1, item: 'w1' }
  function billedQuote(cost: number) {
    dbInput = { ...dbInput, custom: [billed] }
    dbCosts = [null]
    dbItems = { w1: cost }
  }
  const remove = (i: QuoteInput, c: Costs) => {
    i.custom.splice(0, 1)
    c.splice(0, 1)
  }
  const add = (i: QuoteInput, c: Costs) => {
    i.custom.push({ ...billed })
    c.push(null)
  }

  it('청구 줄만 바뀐 저장 뒤에는 다른 기기가 바꾼 원가를 따른다(옛 값을 남기지 않는다)', async () => {
    dbInput = { ...dbInput, custom: [{ name: '손잡이', qty: 1, price: 1 }] }
    dbCosts = [100]
    const store = await openQuote()
    dbCosts = [150]
    store.change((i, c) => {
      i.custom.push({ ...billed })
      c.push(null)
    })
    expect(await store.flush()).toBe(true)
    expect(store.costs).toEqual([150, null])
    expect(updates('quote_costs')).toHaveLength(0)
  })

  it('저장소에서 초안을 읽지 못한 견적은 그렇다고 알린다', async () => {
    const backend = memoryBackend()
    backend.get = () => Promise.reject(new Error('read'))
    signIn()
    useDrafts().use(backend)
    const store = useQuoteEditor()
    await store.load('q1')
    expect(store.quote).not.toBeNull()
    expect(store.draftUnread).toBe(true)
  })

  it('원가는 견적 입력과 한 번의 조회로 읽는다(그 사이 줄이 바뀌어 다른 줄에 붙지 않게)', async () => {
    billedQuote(900)
    const store = await openQuote()
    expect(store.costs).toEqual([900])
    expect(h.calls.filter((c) => c.table === 'quote_costs')).toHaveLength(0)
  })

  it('원가 권한이 없어지면 열어 둔 견적과 받아 둔 사본에서 원가를 버린다', async () => {
    billedQuote(900)
    h.respond = (call) =>
      call.table === 'quotes' && !has(call, 'maybeSingle')
        ? { data: [{ ...quoteRow('q1'), created_at: '', quote_approvals: [], quote_costs: { custom: dbCosts, items: dbItems } }], error: null }
        : defaultRespond(call)
    const store = await openQuote()
    const cache = useOfflineCache()
    await cache.prefetch('c1')
    expect(cache.quote('q1')?.items).toEqual({ w1: 900 })
    signIn({ can: { ...membership().can, cost: false } })
    expect(store.costs).toEqual([null])
    expect(cache.quote('q1')?.items).toEqual({})
    expect(cache.quote('q1')?.costs).toEqual([])
    expect(JSON.stringify(store.$state)).not.toContain('900')
  })

  it('권한이 없어지는 사이에 끝난 원가 저장은 사본에 원가를 되살리지 않는다', async () => {
    billedQuote(900)
    let release!: () => void
    h.respond = (call) => {
      if (call.table === 'quotes' && !has(call, 'maybeSingle') && !has(call, 'update'))
        return { data: [{ ...quoteRow('q1'), created_at: '', quote_approvals: [], quote_costs: { custom: dbCosts, items: dbItems } }], error: null }
      if (call.table === 'quote_costs' && has(call, 'update'))
        return new Promise<Result>((r) => (release = () => r(defaultRespond(call)))) as unknown as Result
      return defaultRespond(call)
    }
    const store = await openQuote()
    const cache = useOfflineCache()
    await cache.prefetch('c1')
    store.change((_, c) => {
      c[0] = 950
    })
    const saved = store.flush()
    await settle()
    signIn({ can: { ...membership().can, cost: false } })
    release()
    await saved
    expect(cache.quote('q1')?.items).toEqual({})
    expect(JSON.stringify(cache.quote('q1')?.costs)).not.toContain('950')
  })

  it('지웠던 청구 줄을 다시 넣으면 원가가 그대로이고, 손대지 않은 원가는 쓰지 않는다(다른 기기 값을 덮지 않는다)', async () => {
    billedQuote(900)
    const store = await openQuote()
    expect(store.costs).toEqual([900])
    dbItems = { w1: 1000 } // 다른 기기가 고쳤다
    store.change(remove)
    expect(await store.flush()).toBe(true)
    store.change(add)
    expect(store.costs).toEqual([900])
    expect(await store.flush()).toBe(true)
    expect(updates('quote_costs')).toHaveLength(0)
    expect(dbItems).toEqual({ w1: 1000 })
  })

  it('청구 원가는 항목별로 읽은 값과 함께 쓰고, 줄 배열에는 넣지 않는다', async () => {
    billedQuote(900)
    const store = await openQuote()
    store.change((_, c) => {
      c[0] = 950
    })
    expect(await store.flush()).toBe(true)
    expect(payloadOf(updates('quote_costs')[0])).toEqual({ custom: [null], items: { w1: 950 } })
    expect(dbItems).toEqual({ w1: 950 })
  })

  it('고치려는 청구 원가를 다른 기기가 바꿨으면 충돌이다', async () => {
    billedQuote(900)
    const store = await openQuote()
    dbItems = { w1: 1000 }
    store.change((_, c) => {
      c[0] = 950
    })
    expect(await store.flush()).toBe(false)
    expect(store.state).toBe('conflict')
    expect(dbItems).toEqual({ w1: 1000 })
  })

  it('고친 청구 원가는 저장하기 전에 줄을 빼도 저장된다', async () => {
    billedQuote(900)
    const store = await openQuote()
    store.change((_, c) => {
      c[0] = 950
    })
    store.change(remove)
    expect(await store.flush()).toBe(true)
    expect(dbItems).toEqual({ w1: 950 })
  })

  it('계정을 바꾸면 앞 계정의 청구 원가가 따라오지 않는다', async () => {
    billedQuote(900)
    const store = await openQuote()
    store.change(remove)
    expect(await store.flush()).toBe(true)
    dbInput = { ...dbInput, custom: [] }
    dbCosts = []
    signIn({ role: 'staff', can: { ...membership().can, cost: false } })
    useSession().user = { id: 'u2', email: 'u2@example.com' }
    await store.load('q1')
    store.change(add)
    expect(store.costs).toEqual([null])
    expect(JSON.stringify(store.$state)).not.toContain('900')
  })

  it('직접 입력 이름을 바꿈 → 새 버전과 빈 기준값으로 원가를 다시 쓴다(행이 없으면 서버가 넣는다)', async () => {
    dbCosts = [5000]
    const store = await openQuote()
    store.change((i) => {
      i.custom[0].name = '새이름'
    })
    expect(await store.flush()).toBe(true)
    expect(updates('quotes')).toHaveLength(1)
    expect(h.rpc).toHaveBeenCalledWith('quote_costs_save', { p_quote: 'q1', p_version: 2, p_expected: [], p_custom: [5000], p_expected_items: {}, p_items: {} })
  })

  it('can.cost가 없으면 quote_costs 조회·쓰기 없음', async () => {
    const store = await openQuote({ can: { ...ALL, cost: false } as SessionMembership['can'] })
    store.change((i) => {
      i.discountPct = 3
    })
    expect(await store.flush()).toBe(true)
    expect(updates('quotes')).toHaveLength(1)
    expect(h.calls.filter((c) => c.table === 'quote_costs')).toHaveLength(0)
  })

  it('저장 응답을 기다리는 동안 change → 두 번째 update에 마지막 값', async () => {
    const store = await openQuote()
    let release!: (r: Result) => void
    let n = 0
    h.respond = (call) => {
      if (call.table === 'quotes' && has(call, 'update')) {
        n += 1
        return n === 1 ? new Promise<Result>((r) => (release = r)) : { data: [{ version: 3 }], error: null }
      }
      return defaultRespond(call)
    }
    store.change((i) => {
      i.discountPct = 3
    })
    const first = store.flush()
    await settle()
    store.change((i) => {
      i.discountPct = 7
    })
    release({ data: [{ version: 2 }], error: null })
    expect(await first).toBe(true)
    const ups = updates('quotes')
    expect(ups).toHaveLength(2)
    expect(eqOf(ups[1], 'version')).toBe(2)
    expect(payloadOf(ups[1]).input).toMatchObject({ discountPct: 7 })
  })

  it('저장 실패 → state === error, flush() 재호출로 같은 값 전송', async () => {
    const store = await openQuote()
    let n = 0
    h.respond = (call) => {
      if (call.table === 'quotes' && has(call, 'update')) {
        n += 1
        return n === 1 ? { data: null, error: { message: 'network down' } } : { data: [{ version: 2 }], error: null }
      }
      return defaultRespond(call)
    }
    store.change((i) => {
      i.discountPct = 3
    })
    expect(await store.flush()).toBe(false)
    expect(store.state).toBe('error')
    expect(await store.flush()).toBe(true)
    expect(store.state).toBe('saved')
    const ups = updates('quotes')
    expect(payloadOf(ups[0]).input).toEqual(payloadOf(ups[1]).input)
  })

  it('status: signed 견적 → readonly, change 무시', async () => {
    dbStatus = 'signed'
    const store = await openQuote()
    expect(store.readonly).toBe(true)
    store.change((i) => {
      i.discountPct = 3
    })
    expect(await store.flush()).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(updates('quotes')).toHaveLength(0)
  })

  it('status: sent(승인 요청 중) 견적 → readonly, change 무시, 저장 쓰기 없음', async () => {
    dbStatus = 'sent'
    const store = await openQuote()
    expect(store.readonly).toBe(true)
    store.change((i) => {
      i.discountPct = 3
    })
    expect(await store.flush()).toBe(true)
    await vi.advanceTimersByTimeAsync(2000)
    expect(updates('quotes')).toHaveLength(0)
  })

  it('reprice: 최신 가격표에 없는 옵션이 빠지고 price_list_version_id가 바뀌며, 금액이 달라진 문 번호를 돌려준다', async () => {
    dbInput = {
      ...dbInput,
      doors: [makeDoor('p1', { color: ['c1'], extra: ['x1'] }, '현관'), makeDoor('p2', { color: ['c1'] }, '거실')],
    }
    h.rpcRespond = (name) => {
      if (name === 'price_list_version_for_quote') return { data: { id: 'v1', seq: 1, doc: FX }, error: null }
      if (name === 'price_list_current') return { data: { id: 'v2', seq: 2, doc: LATEST }, error: null }
      return { data: null, error: null }
    }
    const store = await openQuote()
    expect(store.newerPriceList).toBe(true)
    const changed = await store.reprice()
    expect(changed).toEqual([0])
    const up = updates('quotes')[0]
    expect(payloadOf(up)).toMatchObject({ price_list_version_id: 'v2' })
    expect((payloadOf(up).input as QuoteInput).doors[0].options).toEqual({ color: ['c1'] })
    expect(eqOf(up, 'version')).toBe(1)
    expect(store.quote?.priceListVersionId).toBe('v2')
    expect(store.newerPriceList).toBe(false)
  })

  it('reprice 뒤의 change는 새 version으로 저장되고 conflict가 아니다', async () => {
    h.rpcRespond = (name) => {
      if (name === 'price_list_version_for_quote') return { data: { id: 'v1', seq: 1, doc: FX }, error: null }
      if (name === 'price_list_current') return { data: { id: 'v2', seq: 2, doc: LATEST }, error: null }
      return { data: null, error: null }
    }
    const store = await openQuote()
    await store.reprice()
    store.change((i) => {
      i.discountPct = 5
    })
    await vi.advanceTimersByTimeAsync(1000)
    await settle()
    const ups = updates('quotes')
    expect(ups).toHaveLength(2)
    expect(eqOf(ups[1], 'version')).toBe(2)
    expect(store.state).toBe('saved')
  })

  it('reprice의 update 0행 → conflict', async () => {
    h.rpcRespond = (name) => {
      if (name === 'price_list_version_for_quote') return { data: { id: 'v1', seq: 1, doc: FX }, error: null }
      if (name === 'price_list_current') return { data: { id: 'v2', seq: 2, doc: LATEST }, error: null }
      return { data: null, error: null }
    }
    const store = await openQuote()
    h.respond = (call) => (call.table === 'quotes' && has(call, 'update') ? { data: [], error: null } : defaultRespond(call))
    expect(await store.reprice()).toEqual([])
    expect(store.state).toBe('conflict')
  })

  it('A의 저장이 예약된 채 load(B) → update는 A의 id로만 가고 B에는 쓰기 없음', async () => {
    const store = await openQuote()
    store.change((i) => {
      i.discountPct = 3
    })
    await store.load('q2')
    await vi.advanceTimersByTimeAsync(3000)
    await settle()
    const ups = updates('quotes')
    expect(ups).toHaveLength(1)
    expect(eqOf(ups[0], 'id')).toBe('q1')
    expect(h.calls.filter((c) => c.table === 'quote_costs' && has(c, 'update')).every((c) => eqOf(c, 'quote_id') === 'q1')).toBe(true)
    expect(store.quote?.id).toBe('q2')
  })

  it('다른 견적을 여는 중에는 이전 견적의 화면 상태를 비운다(응답을 기다리는 동안)', async () => {
    const store = await openQuote()
    expect(store.quote?.id).toBe('q1')
    // q2의 견적 행 읽기는 끝나지 않는다
    h.respond = (call) =>
      call.table === 'quotes' && eqOf(call, 'id') === 'q2' ? new Promise<Result>(() => {}) : defaultRespond(call)
    void store.load('q2')
    await settle()
    expect(store.loading).toBe(true)
    expect(store.quote).toBeNull()
    expect(store.consult).toBeNull()
    expect(store.doc).toBeNull()
    expect(store.state).toBe('saved')
  })
  it('reprice 쓰기가 실패하면 화면 입력과 가격표 버전은 그대로 두고, 이후 저장은 원래 옵션을 보낸다', async () => {
    dbInput = {
      ...dbInput,
      doors: [makeDoor('p1', { color: ['c1'], extra: ['x1'] }, '현관'), makeDoor('p2', { color: ['c1'] }, '거실')],
    }
    h.rpcRespond = (name) => {
      if (name === 'price_list_version_for_quote') return { data: { id: 'v1', seq: 1, doc: FX }, error: null }
      if (name === 'price_list_current') return { data: { id: 'v2', seq: 2, doc: LATEST }, error: null }
      return { data: null, error: null }
    }
    const store = await openQuote()
    h.respond = (call) =>
      call.table === 'quotes' && has(call, 'update') && 'price_list_version_id' in (payloadOf(call) as object)
        ? { data: null, error: { message: 'boom' } }
        : defaultRespond(call)
    expect(await store.reprice()).toEqual([])
    expect(store.input.doors[0].options).toEqual({ color: ['c1'], extra: ['x1'] })
    expect(store.quote?.priceListVersionId).toBe('v1')
    store.change((i) => {
      i.discountPct = 3
    })
    expect(await store.flush()).toBe(true)
    const sent = payloadOf(updates('quotes')[1])
    expect(sent).not.toHaveProperty('price_list_version_id')
    expect((sent.input as QuoteInput).doors[0].options).toEqual({ color: ['c1'], extra: ['x1'] })
  })

  it('reprice 쓰기가 진행 중이면 change는 무시되고 repricing이 켜져 있다', async () => {
    dbInput = {
      ...dbInput,
      doors: [makeDoor('p1', { color: ['c1'], extra: ['x1'] }, '현관'), makeDoor('p2', { color: ['c1'] }, '거실')],
    }
    h.rpcRespond = (name) => {
      if (name === 'price_list_version_for_quote') return { data: { id: 'v1', seq: 1, doc: FX }, error: null }
      if (name === 'price_list_current') return { data: { id: 'v2', seq: 2, doc: LATEST }, error: null }
      return { data: null, error: null }
    }
    const store = await openQuote()
    let release!: (r: Result) => void
    h.respond = (call) =>
      call.table === 'quotes' && has(call, 'update') && 'price_list_version_id' in (payloadOf(call) as object)
        ? new Promise<Result>((r) => (release = r))
        : defaultRespond(call)
    const job = store.reprice()
    await settle()
    expect(store.repricing).toBe(true)
    store.change((i) => {
      i.discountPct = 9
    })
    release({ data: [{ version: 2 }], error: null })
    expect(await job).toEqual([0])
    expect(store.repricing).toBe(false)
    expect(store.input.discountPct).toBe(0)
    expect(store.quote?.priceListVersionId).toBe('v2')
  })

  it('저장 중에 사용자가 바뀌면 뒤이은 견적 원가 쓰기를 하지 않고 상태를 비운다', async () => {
    const store = await openQuote()
    let release!: (r: Result) => void
    h.respond = (call) =>
      call.table === 'quotes' && has(call, 'update') ? new Promise<Result>((r) => (release = r)) : defaultRespond(call)
    store.change((i, c) => {
      i.discountPct = 3
      c[0] = 5000
    })
    const first = store.flush()
    await settle()
    useSession().user = { id: 'u2', email: 'u2@example.com' }
    release({ data: [{ version: 2 }], error: null })
    expect(await first).toBe(false)
    expect(h.calls.filter((c) => c.table === 'quote_costs' && has(c, 'update'))).toHaveLength(0)
    expect(store.quote).toBeNull()
    expect(store.state).toBe('saved')
    expect(store.error).toBe('')
  })

  it('사용자나 업체가 바뀌면 예약된 저장을 보내지 않는다', async () => {
    const store = await openQuote()
    store.change((i) => {
      i.discountPct = 3
    })
    useSession().membership = membership({ tenantId: 't2' })
    await vi.advanceTimersByTimeAsync(2000)
    await settle()
    expect(updates('quotes')).toHaveLength(0)
    expect(store.quote).toBeNull()
  })

  it('같은 견적을 다시 열 때도 열기 전에 지금 편집을 먼저 보낸다', async () => {
    const store = await openQuote()
    store.change((i) => {
      i.discountPct = 3
    })
    await store.load('q1')
    expect(updates('quotes')).toHaveLength(1)
    expect(payloadOf(updates('quotes')[0]).input).toMatchObject({ discountPct: 3 })
  })

  it('저장 중 같은 견적을 다시 열어도 편집은 무시되고 충돌이 생기지 않는다', async () => {
    const store = await openQuote()
    store.change((i) => {
      i.discountPct = 3
    })
    let release!: (r: Result) => void
    h.respond = (call) =>
      call.table === 'quotes' && has(call, 'update') ? new Promise<Result>((r) => (release = r)) : defaultRespond(call)
    const first = store.flush()
    await settle()
    const reloading = store.load('q1')
    store.change((i) => {
      i.discountPct = 9
    })
    release({ data: [{ version: 2 }], error: null })
    expect(await first).toBe(true)
    await reloading
    expect(store.state).toBe('saved')
    expect(store.error).toBe('')
    expect(updates('quotes')).toHaveLength(1)
  })

  it('저장한 원가 줄 수가 직접 입력과 다르면 입력 길이에 맞추고, 줄을 더하면 원가 칸도 더해진다', async () => {
    dbCosts = [5000, 7000]
    const store = await openQuote()
    expect(store.costs).toEqual([5000])
    store.change((i) => {
      i.custom.push({ name: '추가', qty: 1, price: 1 })
    })
    expect(store.costs).toEqual([5000, null])
    expect(await store.flush()).toBe(true)
    expect(payloadOf(updates('quote_costs')[0])).toEqual({ custom: [5000, null] })
  })

  it('직접 입력을 저장한 직후 다른 기기가 원가를 넣었으면 덮어쓰지 않고 충돌', async () => {
    dbCosts = [5000]
    const store = await openQuote()
    h.respond = (call) => {
      const res = defaultRespond(call)
      if (call.table === 'quotes' && has(call, 'update')) dbCosts = [9999, 1]
      return res
    }
    store.change((i) => {
      i.custom.push({ name: '추가', qty: 1, price: 1 })
    })
    expect(await store.flush()).toBe(false)
    expect(store.state).toBe('conflict')
    expect(updates('quote_costs')).toHaveLength(0)
  })

  it('원가를 읽고 저장하는 사이에 다른 기기가 원가를 바꾸면 서버가 거절하고 충돌', async () => {
    dbCosts = [5000]
    const store = await openQuote()
    h.respond = (call) => {
      const res = defaultRespond(call)
      if (call.table === 'quote_costs' && has(call, 'maybeSingle')) dbCosts = [9999]
      return res
    }
    store.change((i) => {
      i.custom[0].name = '새이름'
    })
    expect(await store.flush()).toBe(false)
    expect(store.state).toBe('conflict')
    expect(updates('quotes')).toHaveLength(0)
    expect(updates('quote_costs')).toHaveLength(0)
  })

  it('저장 응답이 유실돼 서버에는 저장됐으면 재시도가 saved로 끝난다', async () => {
    const store = await openQuote()
    let first = true
    h.respond = (call) => {
      if (call.table === 'quotes' && has(call, 'update')) {
        if (first) {
          first = false
          dbVersion = 2
          dbInput = (payloadOf(call) as { input: QuoteInput }).input
          return { data: null, error: { message: 'lost' } }
        }
        return { data: [], error: null }
      }
      return defaultRespond(call)
    }
    store.change((i) => {
      i.discountPct = 3
    })
    expect(await store.flush()).toBe(false)
    expect(await store.flush()).toBe(true)
    expect(store.state).toBe('saved')
    expect(store.error).toBe('')
  })

  it('0행이고 저장 내용이 실제로 다르면 여전히 충돌이다', async () => {
    const store = await openQuote()
    h.respond = (call) => (call.table === 'quotes' && has(call, 'update') ? { data: [], error: null } : defaultRespond(call))
    store.change((i) => {
      i.discountPct = 3
    })
    expect(await store.flush()).toBe(false)
    expect(store.state).toBe('conflict')
  })

  it('앞선 저장이 진행 중일 때 사용자가 바뀌면 뒤에 기다리던 저장을 보내지 않는다', async () => {
    const store = await openQuote()
    let release!: (r: Result) => void
    h.respond = (call) =>
      call.table === 'quotes' && has(call, 'update') ? new Promise<Result>((r) => (release = r)) : defaultRespond(call)
    store.change((i) => {
      i.discountPct = 3
    })
    const first = store.flush()
    await settle()
    store.change((i) => {
      i.discountPct = 4
    })
    const queued = store.flush()
    useSession().user = { id: 'u2', email: 'u2@example.com' }
    release({ data: [{ version: 2 }], error: null })
    await first
    expect(await queued).toBe(false)
    expect(updates('quotes')).toHaveLength(1)
    expect(store.quote).toBeNull()
  })

  it('저장 응답이 유실돼 서버가 키 순서만 다르게 돌려줘도 같은 내용으로 보고 재시도가 saved로 끝난다', async () => {
    dbInput = {
      ...dbInput,
      doors: [makeDoor('p1', { color: ['c1'], extra: ['x1'] }, '현관'), makeDoor('p2', { color: ['c1'] }, '거실')],
    }
    const store = await openQuote()
    let first = true
    h.respond = (call) => {
      if (call.table === 'quotes' && has(call, 'update')) {
        if (first) {
          first = false
          dbVersion = 2
          dbInput = reverseKeys((payloadOf(call) as { input: QuoteInput }).input) as QuoteInput
          return { data: null, error: { message: 'lost' } }
        }
        return { data: [], error: null }
      }
      return defaultRespond(call)
    }
    store.change((i) => {
      i.discountPct = 3
    })
    expect(await store.flush()).toBe(false)
    expect(await store.flush()).toBe(true)
    expect(store.state).toBe('saved')
  })

  it('저장 0행이고 입력은 같아도 서버 가격표가 다르면 충돌이다', async () => {
    const store = await openQuote()
    h.respond = (call) => {
      if (call.table === 'quotes' && has(call, 'update')) return { data: [], error: null }
      return defaultRespond(call)
    }
    store.change((i) => {
      i.discountPct = 3
    })
    // 다른 사람이 같은 입력으로 가격표만 새로 바꿔 저장했다
    dbVersion = 2
    dbPriceList = 'v2'
    dbInput = { ...dbInput, discountPct: 3 }
    expect(await store.flush()).toBe(false)
    expect(store.state).toBe('conflict')
  })

  it('reprice 0행이고 서버 가격표가 다르면 충돌이다', async () => {
    dbInput = {
      ...dbInput,
      doors: [makeDoor('p1', { color: ['c1'], extra: ['x1'] }, '현관'), makeDoor('p2', { color: ['c1'] }, '거실')],
    }
    h.rpcRespond = (name) => {
      if (name === 'price_list_version_for_quote') return { data: { id: 'v1', seq: 1, doc: FX }, error: null }
      if (name === 'price_list_current') return { data: { id: 'v2', seq: 2, doc: LATEST }, error: null }
      return { data: null, error: null }
    }
    const store = await openQuote()
    h.respond = (call) => {
      if (call.table === 'quotes' && has(call, 'update')) {
        // 서버에는 다른 사람이 v3 가격표로 바꿔 둔 견적이 있다
        dbVersion = 2
        dbPriceList = 'v3'
        return { data: [], error: null }
      }
      return defaultRespond(call)
    }
    expect(await store.reprice()).toEqual([])
    expect(store.state).toBe('conflict')
  })

  it('reprice 응답이 유실돼 서버에는 적용됐으면 재시도가 충돌 없이 끝난다', async () => {
    dbInput = {
      ...dbInput,
      doors: [makeDoor('p1', { color: ['c1'], extra: ['x1'] }, '현관'), makeDoor('p2', { color: ['c1'] }, '거실')],
    }
    h.rpcRespond = (name) => {
      if (name === 'price_list_version_for_quote') return { data: { id: 'v1', seq: 1, doc: FX }, error: null }
      if (name === 'price_list_current') return { data: { id: 'v2', seq: 2, doc: LATEST }, error: null }
      return { data: null, error: null }
    }
    const store = await openQuote()
    let first = true
    h.respond = (call) => {
      const isReprice = call.table === 'quotes' && has(call, 'update') && 'price_list_version_id' in (payloadOf(call) as object)
      if (isReprice) {
        if (first) {
          first = false
          dbVersion = 2
          dbPriceList = 'v2'
          dbInput = (payloadOf(call) as { input: QuoteInput }).input
          return { data: null, error: { message: 'lost' } }
        }
        return { data: [], error: null }
      }
      return defaultRespond(call)
    }
    expect(await store.reprice()).toEqual([])
    expect(await store.reprice()).toEqual([0])
    expect(store.state).not.toBe('conflict')
    expect(store.quote?.priceListVersionId).toBe('v2')
  })
})

describe('초안', () => {
  const NET = { message: 'TypeError: Failed to fetch' }
  let online: { respond: typeof h.respond; rpc: typeof h.rpcRespond }

  beforeEach(() => {
    resetConnection()
    online = { respond: h.respond, rpc: h.rpcRespond }
  })

  function goOffline() {
    h.respond = () => ({ data: null, error: NET })
    h.rpcRespond = () => ({ data: null, error: NET })
  }
  function goOnline() {
    h.respond = online.respond
    h.rpcRespond = online.rpc
  }
  const drafts = () => useDrafts().refresh('u1', 't1')

  // 새 pinia에서 같은 기기 저장소를 쓰는 편집기를 연다(새로 고침한 것과 같다)
  async function openWithDrafts(over: Partial<SessionMembership> = {}, backend = memoryBackend()) {
    const open = async () => {
      signIn(over)
      useDrafts().use(backend)
      const store = useQuoteEditor()
      await store.load('q1')
      return store
    }
    const store = await open()
    const reopen = async () => {
      setActivePinia(createPinia())
      return open()
    }
    return { store, backend, reopen }
  }

  // 끊긴 채 3으로 고친 뒤, 서버는 version 5 · 할인 9로 바뀌어 있다
  async function conflictSetup() {
    const { store, reopen } = await openWithDrafts()
    goOffline()
    store.change((i) => {
      i.discountPct = 3
    })
    await store.flush()
    goOnline()
    dbVersion = 5
    dbInput = { ...dbInput, discountPct: 9 }
    return reopen()
  }

  // 예전 화면이 남긴 초안: 끊긴 채 고친 뒤 초안에서 표시를 지운다
  async function oldDraft() {
    const opened = await openWithDrafts()
    goOffline()
    opened.store.change((i) => {
      i.discountPct = 3
    })
    await opened.store.flush()
    await opened.backend.update('u1:q1', (d) => (d === undefined ? undefined : { ...d, writer: undefined }))
    goOnline()
    h.calls.length = 0
    return opened
  }
  const marks = () => updates('quotes').map((c) => c.ops.find((o) => o.name === 'setHeader')?.args[1])

  it('예전 초안은 예전 표시로 올려 서버가 열림 방향을 지키게 하고, 내 것으로 덮기를 고른 뒤에만 새 표시를 쓴다(0043)', async () => {
    const { reopen } = await oldDraft()
    h.respond = (call) =>
      call.table === 'quotes' && has(call, 'update') && call.ops.find((o) => o.name === 'setHeader')?.args[1] === '1'
        ? { data: null, error: { message: 'conflict' } }
        : defaultRespond(call)
    const store = await reopen()
    await store.flush()
    expect(marks()).toEqual(['1'])
    expect(store.state).toBe('conflict')
    expect(await store.resolveMine()).toBe(true)
    // 서버에 청구 줄이 없으므로 덮기는 새 화면의 쓰기(3)다
    expect(marks()).toEqual(['1', '3'])
  })

  it('청구 항목을 모르던 화면의 초안(writer 2)은 2로 올려 서버가 청구 줄을 지키게 한다(0050)', async () => {
    const opened = await oldDraft()
    await opened.backend.update('u1:q1', (d) => (d === undefined ? undefined : { ...d, writer: 2 }))
    // 서버 견적에 청구 줄이 있으면 3만 받는다
    dbInput = { ...dbInput, custom: [...dbInput.custom, { name: '철거비', qty: 1, price: 1, item: 'w1' }] }
    h.respond = (call) =>
      call.table === 'quotes' && has(call, 'update') && call.ops.find((o) => o.name === 'setHeader')?.args[1] !== '3'
        ? { data: null, error: { message: 'conflict' } }
        : defaultRespond(call)
    const store = await opened.reopen()
    await store.flush()
    expect(await store.resolveMine()).toBe(false)
    expect(marks()).toEqual(['2', '2'])
  })

  it('예전 초안이 저장되면(서버에 지킬 방향이 없었다) 그 뒤의 저장과 가격표 적용은 새 표시를 보낸다(0043)', async () => {
    const { reopen } = await oldDraft()
    const store = await reopen()
    await store.flush()
    store.change((i) => {
      i.discountPct = 4
    })
    await store.flush()
    expect(marks()).toEqual(['1', '3'])
  })

  it('예전 초안 뒤에 가격표를 다시 적용해도 그 다음 저장은 새 표시를 보낸다(0043)', async () => {
    const { reopen, backend } = await oldDraft()
    // 입력에 남은 편집이 없는 예전 초안: 가격표 적용이 첫 입력 쓰기가 된다
    await backend.update('u1:q1', (d) => (d === undefined ? undefined : { ...d, savedJson: JSON.stringify(d.input) }))
    h.rpcRespond = (name) => ({
      data: name.startsWith('price_list_') ? { id: name === 'price_list_current' ? 'v2' : 'v1', seq: 2, doc: FX } : null,
      error: null,
    })
    const store = await reopen()
    await store.reprice()
    store.change((i) => {
      i.discountPct = 4
    })
    await store.flush()
    expect(marks()).toEqual(['1', '3'])
  })

  it('예전 초안을 뒤에서 올릴 때도 예전 표시를 보낸다(0043)', async () => {
    const { backend } = await oldDraft()
    setActivePinia(createPinia())
    signIn()
    useDrafts().use(backend)
    await useQuoteEditor().syncDrafts()
    expect(marks()).toEqual(['1'])
  })

  it('오프라인에서 고친 청구 원가는 줄을 빼고 새로 고침해도 남는다', async () => {
    dbInput = { ...dbInput, custom: [{ name: '철거비', qty: 1, price: 1, item: 'w1' }] }
    dbCosts = [null]
    dbItems = { w1: 100 }
    const { store, reopen } = await openWithDrafts()
    goOffline()
    store.change((_, c) => {
      c[0] = 200
    })
    store.change((i, c) => {
      i.custom.splice(0, 1)
      c.splice(0, 1)
    })
    await store.flush()
    goOnline()
    const again = await reopen()
    again.change((i, c) => {
      i.custom.push({ name: '철거비', qty: 1, price: 1, item: 'w1' })
      c.push(null)
    })
    expect(again.costs).toEqual([200])
    expect(await again.flush()).toBe(true)
    expect(dbItems).toEqual({ w1: 200 })
  })

  it('원가 권한이 없어지면 항목에만 원가가 남은 초안도 지운다', async () => {
    dbInput = { ...dbInput, custom: [{ name: '철거비', qty: 1, price: 1, item: 'w1' }] }
    dbCosts = [null]
    dbItems = { w1: 100 }
    const { store } = await openWithDrafts()
    goOffline()
    store.change((_, c) => {
      c[0] = 777
    })
    store.change((i, c) => {
      i.custom.splice(0, 1)
      c.splice(0, 1)
    })
    await store.flush()
    expect(JSON.stringify(await drafts())).toContain('777')
    signIn({ can: { ...membership().can, cost: false } })
    await settle()
    expect(JSON.stringify(await drafts())).not.toContain('777')
  })

  const noCost = () => ({ can: { ...membership().can, cost: false } })

  it('권한이 없어진 뒤 여는 초안의 원가는 읽지 않는다', async () => {
    dbCosts = [5000]
    const { store, backend } = await openWithDrafts()
    goOffline()
    store.change((_, c) => {
      c[0] = 777
    })
    await store.flush()
    goOnline()
    setActivePinia(createPinia())
    const again = await openWithDrafts(noCost(), backend)
    expect(again.store.costs).toEqual([null])
    expect(JSON.stringify(again.store.$state)).not.toContain('777')
  })

  it('편집기를 만들기 전에 원가 권한이 없어진 것을 알았어도 끊긴 채 초안에서 원가를 지운다', async () => {
    const backend = memoryBackend()
    const other = { id: 'q9', quoteNo: 'Q-q9', consultId: 'c1', status: 'draft', version: 1, priceListVersionId: 'v1' }
    signIn(noCost())
    useDrafts().use(backend)
    await useDrafts().put({
      userId: 'u1', tenantId: 't1', head: other, input: dbInput, costs: [777], savedJson: '{}', savedCustom: '[]', savedCosts: [],
      blocked: null,
    })
    goOffline()
    useQuoteEditor()
    await settle()
    expect(JSON.stringify(await drafts())).not.toContain('777')
  })

  it('원가 권한이 없어지면 끊긴 상태에서도 열지 않은 견적의 초안에서 원가를 지운다', async () => {
    const { store } = await openWithDrafts()
    const other = { id: 'q9', quoteNo: 'Q-q9', consultId: 'c1', status: 'draft', version: 1, priceListVersionId: 'v1' }
    await useDrafts().put({
      userId: 'u1', tenantId: 't1', head: other, input: dbInput, costs: [777], savedJson: '{}', savedCustom: '[]', savedCosts: [],
      blocked: 'conflict',
    })
    goOffline()
    signIn(noCost())
    await settle()
    expect(JSON.stringify(await drafts())).not.toContain('777')
    expect(store.costs).not.toContain(777)
  })

  it('초안을 여는 중에 원가 권한이 없어져도 기기의 초안에서 원가를 지운다', async () => {
    dbCosts = [5000]
    const { store, backend } = await openWithDrafts()
    goOffline()
    store.change((_, c) => {
      c[0] = 777
    })
    await store.flush()
    goOnline()
    dbVersion = 5
    dbInput = { ...dbInput, discountPct: 9 }
    setActivePinia(createPinia())
    signIn()
    useDrafts().use(backend)
    const again = useQuoteEditor()
    let release!: () => void
    h.respond = (call) =>
      call.table === 'quotes' && has(call, 'maybeSingle')
        ? (new Promise<Result>((r) => (release = () => r(defaultRespond(call)))) as unknown as Result)
        : defaultRespond(call)
    const loading = again.load('q1')
    await settle()
    signIn(noCost())
    release()
    await loading
    await settle()
    expect(again.state).toBe('conflict')
    expect(JSON.stringify(await drafts())).not.toContain('777')
  })

  it('올리는 중에 원가 권한이 없어지면 충돌 표시가 원가를 다시 쓰지 않는다', async () => {
    dbCosts = [5000]
    const { store, backend } = await openWithDrafts()
    goOffline()
    store.change((_, c) => {
      c[0] = 777
    })
    await store.flush()
    goOnline()
    dbVersion = 5
    dbInput = { ...dbInput, discountPct: 9 }
    setActivePinia(createPinia())
    signIn()
    useDrafts().use(backend)
    const again = useQuoteEditor()
    let release!: () => void
    h.respond = (call) =>
      call.table === 'quotes' && has(call, 'maybeSingle')
        ? (new Promise<Result>((r) => (release = () => r(defaultRespond(call)))) as unknown as Result)
        : defaultRespond(call)
    const done = again.syncDrafts()
    await settle()
    signIn(noCost())
    await settle()
    // 권한을 다시 받은 뒤에 응답이 와도, 앞서 읽어 둔 원가는 되살리지 않는다
    signIn()
    await settle()
    release()
    await done
    await settle()
    expect((await drafts())[0]?.blocked).toBe('conflict')
    expect(JSON.stringify(await drafts())).not.toContain('777')
  })

  it('닫힌 견적을 올리는 중에 원가 권한이 없어지면 사본에 항목 원가를 넣지 않는다', async () => {
    dbInput = { ...dbInput, custom: [{ name: '철거비', qty: 1, price: 1, item: 'w1' }] }
    dbCosts = [null]
    dbItems = { w1: 900 }
    const { store, backend } = await openWithDrafts()
    goOffline()
    store.change((_, c) => {
      c[0] = 950
    })
    await store.flush()
    goOnline()
    setActivePinia(createPinia())
    signIn()
    useDrafts().use(backend)
    const again = useQuoteEditor()
    const cache = useOfflineCache()
    let release!: () => void
    h.respond = (call) => {
      if (call.table === 'quotes' && !has(call, 'maybeSingle') && !has(call, 'update'))
        return { data: [{ ...quoteRow('q1'), created_at: '', quote_approvals: [], quote_costs: { custom: dbCosts, items: dbItems } }], error: null }
      if (call.table === 'quote_costs' && has(call, 'maybeSingle'))
        return new Promise<Result>((r) => (release = () => r(defaultRespond(call)))) as unknown as Result
      return defaultRespond(call)
    }
    await cache.prefetch('c1')
    const done = again.syncDrafts()
    await settle()
    signIn(noCost())
    release()
    await done
    await settle()
    expect(cache.quote('q1')?.items).toEqual({})
    expect(cache.quote('q1')?.costs).toEqual([])
  })

  it('덮어쓰기의 원가 조회 중에 권한이 없어지면 응답의 원가를 넣지 않는다', async () => {
    dbInput = { ...dbInput, custom: [{ name: '철거비', qty: 1, price: 1, item: 'w1' }] }
    dbCosts = [null]
    dbItems = { w1: 900 }
    const store = await conflictSetup()
    let release!: () => void
    const before = h.respond
    h.respond = (call) =>
      call.table === 'quote_costs' && has(call, 'maybeSingle')
        ? (new Promise<Result>((r) => (release = () => r(before(call)))) as unknown as Result)
        : before(call)
    const done = store.resolveMine()
    await settle()
    signIn(noCost())
    release()
    await done
    expect(store.costs).toEqual([null])
  })

  it('change는 서버 저장 전에 초안을 남긴다', async () => {
    const { store } = await openWithDrafts()
    store.change((i) => {
      i.discountPct = 3
    })
    await settle()
    expect((await drafts())[0]).toMatchObject({ head: { id: 'q1', version: 1 }, input: { discountPct: 3 } })
    expect(updates('quotes')).toHaveLength(0)
    expect(store.draftSafe).toBe(true)
  })

  it('저장이 끝나면 초안을 지운다', async () => {
    const { store } = await openWithDrafts()
    store.change((i) => {
      i.discountPct = 3
    })
    expect(await store.flush()).toBe(true)
    expect(await drafts()).toEqual([])
  })

  it('끊긴 저장은 초안에 남고 오프라인이 된다', async () => {
    const { store } = await openWithDrafts()
    goOffline()
    store.change((i) => {
      i.discountPct = 3
    })
    expect(await store.flush()).toBe(false)
    expect(store.state).toBe('error')
    expect(offline.value).toBe(true)
    expect(await drafts()).toHaveLength(1)
  })

  it('다시 열면 같은 version의 초안을 올린다', async () => {
    const { store, reopen } = await openWithDrafts()
    goOffline()
    store.change((i) => {
      i.discountPct = 3
    })
    await store.flush()
    goOnline()
    const again = await reopen()
    expect(again.input.discountPct).toBe(3)
    await vi.advanceTimersByTimeAsync(1000)
    await settle()
    expect(payloadOf(updates('quotes').at(-1) as Call).input).toMatchObject({ discountPct: 3 })
    expect(await drafts()).toEqual([])
  })

  it('서버가 바뀌었으면 덮어쓰지 않고 충돌로 내 값을 보인다', async () => {
    const again = await conflictSetup()
    expect(again.state).toBe('conflict')
    expect(again.conflictKind).toBe('conflict')
    expect(again.input.discountPct).toBe(3)
    await vi.advanceTimersByTimeAsync(2000)
    expect(updates('quotes').filter((c) => eqOf(c, 'version') === 5)).toHaveLength(0)
  })

  it('resolveMine은 최신 version 위에 내 값을 쓴다', async () => {
    const again = await conflictSetup()
    h.calls.length = 0
    expect(await again.resolveMine()).toBe(true)
    expect(eqOf(updates('quotes')[0], 'version')).toBe(5)
    expect(payloadOf(updates('quotes')[0]).input).toMatchObject({ discountPct: 3 })
    expect(await drafts()).toEqual([])
  })

  it('resolveTheirs는 초안을 버리고 서버 값을 보인다', async () => {
    const again = await conflictSetup()
    await again.resolveTheirs()
    expect(again.input.discountPct).toBe(9)
    expect(again.state).toBe('saved')
    expect(await drafts()).toEqual([])
  })

  it('서버 가격표가 다르면 서버 값을 보이고 내 것으로 덮어쓰기는 없다', async () => {
    const { store, reopen } = await openWithDrafts()
    goOffline()
    store.change((i) => {
      i.discountPct = 3
    })
    await store.flush()
    goOnline()
    dbVersion = 2
    dbPriceList = 'v2'
    const again = await reopen()
    expect(again.state).toBe('conflict')
    expect(again.canKeepMine).toBe(false)
    expect(again.input.discountPct).toBe(0)
    expect(await drafts()).toHaveLength(1)
  })

  it('다른 탭이 초안을 먼저 썼으면 충돌', async () => {
    const { store, backend } = await openWithDrafts()
    goOffline()
    store.change((i) => {
      i.discountPct = 3
    })
    await settle()
    await backend.update('u1:q1', (p) => ({ ...(p as Draft), rev: 'other-tab' }))
    store.change((i) => {
      i.discountPct = 4
    })
    await settle()
    expect(store.state).toBe('conflict')
  })

  it('다른 기기가 원가만 바꿨으면 덮어쓰지 않고 충돌', async () => {
    dbCosts = [1000]
    const { store } = await openWithDrafts()
    dbCosts = [5000]
    store.change((_i, c) => {
      c[0] = 7000
    })
    expect(await store.flush()).toBe(false)
    expect(store.state).toBe('conflict')
    expect(updates('quote_costs')).toHaveLength(0)
  })

  it('원가 확인과 쓰기 사이에 다른 기기가 바꾸면 덮어쓰지 않고 충돌', async () => {
    dbCosts = [1000]
    const { store } = await openWithDrafts()
    // 읽을 때는 그대로였지만 쓰는 순간에는 값이 달라 서버가 거절한다
    h.respond = (call) => {
      if (call.table === 'quote_costs' && has(call, 'update')) return { data: [], error: null }
      return defaultRespond(call)
    }
    store.change((_i, c) => {
      c[0] = 7000
    })
    expect(await store.flush()).toBe(false)
    expect(store.state).toBe('conflict')
    expect(eqOf(updates('quote_costs')[0], 'custom')).toBe('[1000]')
  })

  it('원가 권한이 없으면 초안에 원가를 넣지 않는다', async () => {
    const { store } = await openWithDrafts({ can: { ...ALL, cost: false } as SessionMembership['can'] })
    store.change((i) => {
      i.discountPct = 3
    })
    await settle()
    expect((await drafts())[0].costs).toEqual([])
  })
})
describe('오프라인 사본', () => {
  const NET = { message: 'TypeError: Failed to fetch' }

  beforeEach(() => {
    resetConnection()
    // 상담 c1의 견적안 두 건(목록 읽기)
    const rows = () =>
      ['q1', 'q2'].map((id) => ({ ...quoteRow(id), created_at: '2026-12-01T00:00:00Z', quote_approvals: [] }))
    h.respond = (call) => {
      if (call.table === 'quotes' && !has(call, 'maybeSingle') && !has(call, 'update')) return { data: rows(), error: null }
      if (call.table === 'quote_costs' && has(call, 'in')) return { data: [], error: null }
      return defaultRespond(call)
    }
  })
  afterEach(() => vi.unstubAllGlobals())

  function goOffline() {
    h.respond = () => ({ data: null, error: NET })
    h.rpcRespond = () => ({ data: null, error: NET })
  }

  async function openCached(over: Partial<SessionMembership> = {}) {
    signIn(over)
    useDrafts().use(memoryBackend())
    const store = useQuoteEditor()
    await store.load('q1')
    await useOfflineCache().prefetch('c1')
    await settle()
    return store
  }

  it('미리 읽은 뒤 끊겨도 다른 견적안을 연다', async () => {
    const store = await openCached()
    goOffline()
    await store.load('q2')
    expect(store.quote).toMatchObject({ id: 'q2', version: 1 })
    expect(store.error).toBe('')
  })

  it('고친 값은 견적안을 오가도 남는다', async () => {
    const store = await openCached()
    goOffline()
    store.change((i) => {
      i.discountPct = 3
    })
    await store.load('q2')
    await store.load('q1')
    expect(store.input.discountPct).toBe(3)
    expect(store.state).not.toBe('conflict')
  })

  it('저장이 끝난 값은 끊긴 뒤에도 그대로다', async () => {
    const store = await openCached()
    store.change((i) => {
      i.discountPct = 4
    })
    expect(await store.flush()).toBe(true)
    goOffline()
    await store.load('q2')
    await store.load('q1')
    expect(store.input.discountPct).toBe(4)
    expect(store.quote?.version).toBe(2)
    expect(store.state).toBe('saved')
  })

  it('navigator가 오프라인이면 서버를 부르지 않는다', async () => {
    const store = await openCached()
    vi.stubGlobal('navigator', { onLine: false })
    h.calls.length = 0
    h.rpc.mockClear()
    await store.load('q2')
    expect(h.calls).toHaveLength(0)
    expect(h.rpc).not.toHaveBeenCalled()
    expect(store.quote?.id).toBe('q2')
  })

  it('응답이 없으면 8초 뒤 사본으로 연다', async () => {
    const store = await openCached()
    h.respond = () => new Promise<Result>(() => {})
    const p = store.load('q2')
    await vi.advanceTimersByTimeAsync(8000)
    await p
    expect(store.quote?.id).toBe('q2')
    expect(offline.value).toBe(true)
  })

  it('네트워크 오류가 아니면 사본을 쓰지 않는다', async () => {
    const store = await openCached()
    h.respond = () => ({ data: null, error: { code: '42501' } })
    await store.load('q2')
    expect(store.quote).toBeNull()
  })

  it('원가 권한이 없으면 원가를 읽지 않는다', async () => {
    signIn({ can: { ...ALL, cost: false } as SessionMembership['can'] })
    await useOfflineCache().prefetch('c1')
    expect(h.calls.filter((c) => c.table === 'quote_costs')).toHaveLength(0)
  })

  it('끊겨도 상담 화면을 사본으로 열고, 올리지 못한 값으로 합계를 낸다', async () => {
    const store = await openCached()
    const consults = useConsults()
    goOffline()
    await consults.open('c1')
    const before = consults.quotes[0].total
    store.change((i) => {
      i.discountPct = 10
    })
    await store.flush()
    await consults.open('c1')
    expect(consults.current?.customerName).toBe('홍길동')
    expect(consults.quotes.map((q) => q.id)).toEqual(['q1', 'q2'])
    expect(before).not.toBeNull()
    expect(consults.quotes[0].total).toBeLessThan(before as number)
    expect(consults.error).toBe('')
  })

  it('사용자가 바뀌면 사본을 비운다', async () => {
    const session = signIn()
    const cache = useOfflineCache()
    await cache.prefetch('c1')
    expect(cache.quote('q1')).not.toBeNull()
    session.user = { id: 'u2', email: 'u2@example.com' }
    expect(cache.quote('q1')).toBeNull()
    expect(cache.consult('c1')).toBeNull()
  })
})
describe('올리기', () => {
  const NET = { message: 'TypeError: Failed to fetch' }
  let online: { respond: typeof h.respond; rpc: typeof h.rpcRespond }
  // 서버에서 견적이 지워진 경우를 흉내 낸다
  let gone = false

  beforeEach(() => {
    resetConnection()
    gone = false
    const rows = () =>
      ['q1', 'q2'].map((id) => ({ ...quoteRow(id), created_at: '2026-12-01T00:00:00Z', quote_approvals: [] }))
    h.respond = (call) => {
      if (call.table === 'quotes' && !has(call, 'maybeSingle') && !has(call, 'update')) return { data: rows(), error: null }
      if (call.table === 'quote_costs' && has(call, 'in')) return { data: [], error: null }
      if (gone && call.table === 'quotes' && has(call, 'maybeSingle')) return { data: null, error: null }
      return defaultRespond(call)
    }
    online = { respond: h.respond, rpc: h.rpcRespond }
  })
  afterEach(() => vi.unstubAllGlobals())

  function goOffline() {
    h.respond = () => ({ data: null, error: NET })
    h.rpcRespond = () => ({ data: null, error: NET })
  }
  const drafts = () => useDrafts().refresh('u1', 't1')

  // q1을 끊긴 채 고치고 q2로 옮긴 뒤 다시 연결된 상태
  async function leftBehind(
    edit: (i: QuoteInput, c: Costs) => void = (i) => {
      i.discountPct = 3
    },
  ) {
    signIn()
    useDrafts().use(memoryBackend())
    const store = useQuoteEditor()
    await store.load('q1')
    await useOfflineCache().prefetch('c1')
    goOffline()
    store.change(edit)
    await store.load('q2')
    await settle()
    h.respond = online.respond
    h.rpcRespond = online.rpc
    h.calls.length = 0
    return store
  }

  it('화면에 없는 견적의 초안을 올린다', async () => {
    const store = await leftBehind()
    await store.syncDrafts()
    expect(eqOf(updates('quotes')[0], 'id')).toBe('q1')
    expect(await drafts()).toEqual([])
    expect(offline.value).toBe(false)
  })

  it('동시에 두 번 불러도 한 번만 쓴다', async () => {
    const store = await leftBehind()
    await Promise.all([store.syncDrafts(), store.syncDrafts()])
    expect(updates('quotes')).toHaveLength(1)
  })

  it('올리는 중에 그 견적을 열어도 충돌이 아니다', async () => {
    const store = await leftBehind()
    await Promise.all([store.syncDrafts(), store.load('q1')])
    await vi.advanceTimersByTimeAsync(1000)
    await settle()
    expect(store.state).toBe('saved')
    expect(await drafts()).toEqual([])
  })

  it('원가만 고쳤어도 서버 입력이 바뀌었으면 쓰지 않는다', async () => {
    const store = await leftBehind((_i, c) => {
      c[0] = 7000
    })
    dbVersion = 4
    dbInput = { ...dbInput, discountPct: 9 }
    await store.syncDrafts()
    expect(updates('quotes')).toHaveLength(0)
    expect(updates('quote_costs')).toHaveLength(0)
    expect((await drafts())[0].blocked).toBe('conflict')
  })

  it('서명된 견적은 locked', async () => {
    const store = await leftBehind()
    dbStatus = 'signed'
    await store.syncDrafts()
    expect((await drafts())[0].blocked).toBe('locked')
    expect(updates('quotes')).toHaveLength(0)
  })

  it.each(['consult_done', 'consult_closed'])('%s로 거부되면 막힘으로 남고 다시 보내지 않는다', async (message) => {
    const store = await leftBehind()
    h.respond = (call) =>
      call.table === 'quotes' && has(call, 'update') ? { data: null, error: { code: 'P0001', message } } : online.respond(call)
    await store.syncDrafts()
    expect((await drafts())[0].blocked).toBe('locked')
    h.calls.length = 0
    await store.syncDrafts()
    expect(updates('quotes')).toHaveLength(0)
  })

  it('막힌 초안은 상담이 완료인 동안은 버리기만, 다시 열리면 고를 수 있다', async () => {
    const store = await leftBehind()
    h.respond = (call) =>
      call.table === 'quotes' && has(call, 'update') ? { data: null, error: { code: 'P0001', message: 'consult_done' } } : online.respond(call)
    await store.syncDrafts()
    h.respond = online.respond
    dbConsultStatus = 'done'
    await store.load('q1')
    expect(store.conflictKind).toBe('locked')
    expect(store.readonly).toBe(true)
    await store.load('q2')
    dbConsultStatus = 'signed'
    await store.load('q1')
    expect(store.conflictKind).toBe('conflict')
    expect(store.input.discountPct).toBe(3)
  })

  it('없어진 견적은 deleted이고 버릴 수 있다', async () => {
    const store = await leftBehind()
    gone = true
    await store.syncDrafts()
    expect((await drafts())[0].blocked).toBe('deleted')
    expect(updates('quotes')).toHaveLength(0)
    await store.discardDraft('q1')
    expect(await drafts()).toEqual([])
  })

  it('응답을 잃었어도 서버에 내 값이 있으면 초안을 지운다', async () => {
    const store = await leftBehind()
    dbVersion = 2
    dbInput = { ...dbInput, discountPct: 3 }
    await store.syncDrafts()
    expect(await drafts()).toEqual([])
  })

  it('사용자가 바뀌면 이전 사용자의 초안을 올리지 않는다', async () => {
    const store = await leftBehind()
    const p = store.syncDrafts()
    useSession().user = { id: 'u2', email: 'u2@example.com' }
    await p
    expect(updates('quotes')).toHaveLength(0)
  })

  it('다른 탭이 열고 있는 견적은 올리지 않는다', async () => {
    const store = await leftBehind()
    vi.stubGlobal('navigator', {
      onLine: true,
      locks: { request: (_n: string, _o: unknown, cb: (lock: null) => unknown) => Promise.resolve(cb(null)) },
    })
    await store.syncDrafts()
    expect(updates('quotes')).toHaveLength(0)
    expect(await drafts()).toHaveLength(1)
  })

  it('원가 권한이 없어지면 남은 초안의 원가를 지운다', async () => {
    const store = await leftBehind((_i, c) => {
      c[0] = 7000
    })
    dbStatus = 'signed'
    useSession().membership = membership({ can: { ...ALL, cost: false } as SessionMembership['can'] })
    await store.syncDrafts()
    expect((await drafts())[0]).toMatchObject({ costs: [], savedCosts: [] })
  })

  it('로그아웃: 못 올린 초안은 확인한 뒤에만 지운다', async () => {
    const store = await leftBehind()
    goOffline()
    const ask = vi.fn(() => false)
    expect(await store.prepareSignOut(ask)).toBe(false)
    expect(ask).toHaveBeenCalledWith(1)
    expect(await drafts()).toHaveLength(1)
    expect(await store.prepareSignOut(() => true)).toBe(true)
    expect(await drafts()).toEqual([])
  })

  it('로그아웃: 묻는 사이 생긴 초안은 지우지 않고 다시 묻는다', async () => {
    const store = await leftBehind()
    goOffline()
    const [other] = await drafts()
    if (other === undefined) throw new Error('no draft')
    const ask = vi.fn(async (n: number) => {
      if (ask.mock.calls.length > 1) return false
      await useDrafts().put({ ...other, head: { ...other.head, id: 'q-late' } })
      return n === 1
    })
    expect(await store.prepareSignOut(ask)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(2)
    // 첫 확인에 동의해도 그사이 바뀌었으면 아무것도 지우지 않는다. 두 번째에서 취소해 둘 다 남는다
    expect(await drafts()).toHaveLength(2)
    expect(await store.prepareSignOut(() => true)).toBe(true)
    expect(await drafts()).toEqual([])
  })

  it('로그아웃: 지운 직후 다른 탭이 남긴 초안도 묻는다', async () => {
    const store = await leftBehind()
    goOffline()
    // 목록은 반응형이라 그대로는 저장소에 복제되지 않는다
    const first = JSON.parse(JSON.stringify((await drafts())[0])) as Draft
    const backend = memoryBackend()
    await backend.update('u1:q1', () => first)
    let late = true
    useDrafts().use({
      ...backend,
      removeExactly: async (userId, approved) => {
        const done = await backend.removeExactly(userId, approved)
        if (late) await backend.update('u1:q-late', () => ({ ...first, head: { ...first.head, id: 'q-late' } }))
        late = false
        return done
      },
    })
    const ask = vi.fn(() => ask.mock.calls.length === 1)
    expect(await store.prepareSignOut(ask)).toBe(false)
    expect(ask).toHaveBeenCalledTimes(2)
    expect((await backend.all()).map((d) => d.head.id)).toEqual(['q-late'])
  })

  it('로그아웃: 지우지 못하면 남긴 채 나갈지 묻는다', async () => {
    const store = await leftBehind()
    goOffline()
    const list = await drafts()
    const fail = async () => { throw new Error('full') }
    useDrafts().use({ get: async () => list[0], all: async () => list, update: fail, removeExactly: fail })
    const leftover = vi.fn(() => false)
    expect(await store.prepareSignOut(() => true, leftover)).toBe(false)
    expect(leftover).toHaveBeenCalledTimes(1)
    expect(await store.prepareSignOut(() => true, () => true)).toBe(true)
    // 초안을 읽지 못해도 조용히 나가지 않는다
    useDrafts().use({ get: async () => undefined, all: fail, update: fail, removeExactly: fail })
    const ask = vi.fn(() => true)
    expect(await store.prepareSignOut(ask, leftover)).toBe(false)
    expect(ask).not.toHaveBeenCalled()
    expect(leftover).toHaveBeenCalledTimes(2)
  })

  it('로그아웃: 올릴 수 있으면 묻지 않고 올린 뒤 끝낸다', async () => {
    const store = await leftBehind()
    const ask = vi.fn(() => false)
    expect(await store.prepareSignOut(ask)).toBe(true)
    expect(ask).not.toHaveBeenCalled()
    expect(updates('quotes')).toHaveLength(1)
  })
})
describe('초안의 사용자 격리', () => {
  beforeEach(() => resetConnection())

  async function openOne() {
    signIn()
    useDrafts().use(memoryBackend())
    const store = useQuoteEditor()
    await store.load('q1')
    return store
  }

  it('저장 응답을 기다리는 동안 사용자가 바뀌면 새 사용자 이름으로 초안을 쓰지 않는다', async () => {
    const store = await openOne()
    let release!: (r: Result) => void
    h.respond = (call) =>
      call.table === 'quotes' && has(call, 'update') ? new Promise<Result>((r) => (release = r)) : defaultRespond(call)
    store.change((i) => {
      i.discountPct = 3
    })
    const first = store.flush()
    await settle()
    useSession().user = { id: 'u2', email: 'u2@example.com' }
    release({ data: [{ version: 2 }], error: null })
    await first
    await settle()
    expect(await useDrafts().refresh('u2', 't1')).toEqual([])
  })

  it('사용자가 바뀌면 이전 사용자의 초안 목록이 남지 않는다', async () => {
    const store = await openOne()
    store.change((i) => {
      i.discountPct = 3
    })
    await settle()
    expect(useDrafts().list).toHaveLength(1)
    useSession().user = { id: 'u2', email: 'u2@example.com' }
    expect(useDrafts().list).toEqual([])
    await settle()
    expect(useDrafts().list).toEqual([])
  })

  it('전환 직전에 시작한 초안 쓰기가 늦게 끝나도 목록을 되살리지 않는다', async () => {
    const store = await openOne()
    store.change((i) => {
      i.discountPct = 3
    })
    useSession().user = { id: 'u2', email: 'u2@example.com' }
    await settle()
    expect(useDrafts().list).toEqual([])
    expect(await useDrafts().refresh('u1', 't1')).toHaveLength(1)
  })
})
describe('최종 리뷰에서 나온 것', () => {
  let online: typeof h.respond
  beforeEach(() => {
    resetConnection()
    online = h.respond = (call) => {
      if (call.table === 'quotes' && !has(call, 'maybeSingle') && !has(call, 'update')) return { data: [], error: null }
      if (call.table === 'quote_costs' && has(call, 'in')) return { data: [], error: null }
      return defaultRespond(call)
    }
  })

  const drafts = () => useDrafts().refresh('u1', 't1')
  const fail = () => ({ data: null, error: { message: 'TypeError: Failed to fetch' } })
  const hang = () => new Promise<Result>(() => {})

  // q1을 끊긴 채 고치고 q2로 옮긴 뒤 다시 연결된 상태
  async function leftBehind(edit: (i: QuoteInput, c: Costs) => void) {
    dbCosts = [1000]
    signIn()
    useDrafts().use(memoryBackend())
    const store = useQuoteEditor()
    await store.load('q1')
    await useOfflineCache().prefetch('c1')
    h.respond = fail
    store.change(edit)
    await settle()
    await store.load('q2').catch(() => {})
    await settle()
    h.respond = online
    h.calls.length = 0
    return store
  }

  const moreCustom = (i: QuoteInput) => {
    i.custom[0].qty = 3
  }

  it('직접 입력을 고친 초안도 다른 기기가 바꾼 원가를 덮지 않는다', async () => {
    const store = await leftBehind(moreCustom)
    dbCosts = [5000]
    await store.syncDrafts()
    await settle()
    expect(updates('quotes')).toHaveLength(0)
    expect(updates('quote_costs')).toHaveLength(0)
    expect((await drafts())[0].blocked).toBe('conflict')
  })

  it('직접 입력을 올린 응답을 잃었어도(원가 행은 DB가 지움) 가짜 충돌이 아니다', async () => {
    const store = await leftBehind(moreCustom)
    dbVersion = 2
    dbInput = { ...dbInput, custom: [{ name: '보강', qty: 3, price: 15_000 }] }
    dbCosts = null
    await store.syncDrafts()
    expect(payloadOf(updates('quote_costs')[0])).toEqual({ custom: [1000] })
    expect(await drafts()).toEqual([])
  })

  it('올리기 요청이 매달려도 8초 뒤 풀리고 다음에 다시 올린다', async () => {
    const store = await leftBehind((i) => {
      i.discountPct = 3
    })
    h.respond = (call) => (call.table === 'quotes' && has(call, 'maybeSingle') ? hang() : online(call))
    const first = store.syncDrafts()
    await vi.advanceTimersByTimeAsync(8000)
    await first
    h.respond = online
    await store.syncDrafts()
    expect(await drafts()).toEqual([])
  })

  it('저장 요청이 매달려도 8초 뒤 오류로 남고 다음 저장이 간다', async () => {
    signIn()
    useDrafts().use(memoryBackend())
    const store = useQuoteEditor()
    await store.load('q1')
    h.respond = (call) => (call.table === 'quotes' && has(call, 'update') ? hang() : online(call))
    store.change((i) => {
      i.discountPct = 3
    })
    const first = store.flush()
    await vi.advanceTimersByTimeAsync(8000)
    expect(await first).toBe(false)
    expect(store.state).toBe('error')
    h.respond = online
    expect(await store.flush()).toBe(true)
  })

  it('8초에 끊은 원가 쓰기는 요청까지 취소한다(늦게 도착해 새 값을 덮지 않게)', async () => {
    signIn()
    useDrafts().use(memoryBackend())
    const store = useQuoteEditor()
    await store.load('q1')
    h.respond = (call) => (call.table === 'quote_costs' && has(call, 'update') ? hang() : online(call))
    store.change((_i, c) => {
      c[0] = 5000
    })
    const first = store.flush()
    await vi.advanceTimersByTimeAsync(8000)
    expect(await first).toBe(false)
    const signal = updates('quote_costs')[0].ops.find((o) => o.name === 'abortSignal')?.args[0] as AbortSignal | undefined
    expect(signal?.aborted).toBe(true)
  })

  it('저장을 기다리는 사이 사용자가 바뀌면 올리기가 이전 사용자의 초안 목록을 부르지 않는다', async () => {
    signIn()
    useDrafts().use(memoryBackend())
    const store = useQuoteEditor()
    await store.load('q1')
    let release!: (r: Result) => void
    h.respond = (call) =>
      call.table === 'quotes' && has(call, 'update') ? new Promise<Result>((r) => (release = r)) : online(call)
    store.change((i) => {
      i.discountPct = 3
    })
    const job = store.syncDrafts()
    await settle()
    useSession().user = { id: 'u2', email: 'u2@example.com' }
    release({ data: [{ version: 2 }], error: null })
    await job
    await settle()
    expect(useDrafts().list).toEqual([])
  })
})