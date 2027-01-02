import { createPinia, setActivePinia } from 'pinia'
import type { PriceList } from '@munora/pricing'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyInput } from '../lib/quote'
import { ERROR_MESSAGES } from '../messages'

interface Op {
  name: string
  args: unknown[]
}

type Result = { data: unknown; error: unknown }

const h = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  // 표 호출 기록(테이블과 연결된 메서드 순서)
  calls: [] as { table: string; ops: { name: string; args: unknown[] }[] }[],
  // 순서 확인용 기록: 표 읽기·쓰기와 RPC를 호출된 순서대로 남긴다
  log: [] as string[],
  // 표 응답을 정한다(기본은 빈 응답)
  respond: (() => ({ data: null, error: null })) as (call: { table: string; ops: { name: string; args: unknown[] }[] }) => Result | Promise<Result>,
  // RPC 응답을 정한다
  rpcRespond: (() => ({ data: null, error: null })) as (name: string, args: unknown) => Result,
}))

vi.mock('../lib/supabase', () => ({
  supabase: { auth: {}, rpc: h.rpc, from: h.from },
}))

import {
  CONSULT_COLS,
  consultStatusLabel,
  dayLabel,
  isConsultNameValid,
  matchConsult,
  quoteStatusLabel,
  sameFields,
  toConsult,
  totalLabel,
  trimFields,
  useConsults,
  type Consult,
} from './consults'
import { useSession, type SessionMembership } from './session'

// 체인을 흉내 낸다. 메서드는 기록만 하고, await하면 h.respond가 정한 응답을 준다.
function builder(table: string) {
  const call = { table, ops: [] as Op[] }
  h.calls.push(call)
  const chain: Record<string, unknown> = {}
  const step =
    (name: string) =>
    (...args: unknown[]) => {
      call.ops.push({ name, args })
      return chain
    }
  for (const name of ['select', 'insert', 'update', 'delete', 'eq', 'in', 'order', 'range', 'gt', 'limit']) chain[name] = step(name)
  const run = (): Promise<Result> => {
    h.log.push(`${table}:${call.ops.map((o) => o.name).join('.')}`)
    return Promise.resolve(h.respond(call))
  }
  chain.single = () => {
    call.ops.push({ name: 'single', args: [] })
    return run()
  }
  chain.maybeSingle = () => {
    call.ops.push({ name: 'maybeSingle', args: [] })
    return run()
  }
  chain.then = (res: (v: Result) => unknown, rej: (e: unknown) => unknown) => run().then(res, rej)
  return chain
}

// 호출 중 특정 표의 특정 메서드가 들어간 호출을 찾는다
function callsOn(table: string, method: string): { table: string; ops: Op[] }[] {
  return h.calls.filter((c) => c.table === table && c.ops.some((o) => o.name === method))
}

function argsOf(call: { ops: Op[] }, method: string): unknown[] {
  return call.ops.find((o) => o.name === method)?.args ?? []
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

const PRICE_DOC = { products: [], options: [], autoItems: [], settings: {} } as unknown as PriceList

// 로그인 상태(사장, 업체 t1)를 세션 스토어에 직접 넣는다. 초기화 조회는 이 시험의 대상이 아니다.
function signIn(over: Partial<SessionMembership> = {}, userId = 'u1') {
  const session = useSession()
  session.user = { id: userId, email: `${userId}@example.com` }
  session.membership = membership(over)
  return session
}

beforeEach(() => {
  vi.clearAllMocks()
  h.calls.length = 0
  h.log.length = 0
  h.respond = () => ({ data: null, error: null })
  h.rpcRespond = () => ({ data: null, error: null })
  setActivePinia(createPinia())
  h.from.mockImplementation((table: string) => builder(table))
  h.rpc.mockImplementation(async (name: string, args: unknown) => {
    h.log.push(`rpc:${name}`)
    return h.rpcRespond(name, args)
  })
})

describe('상담 화면 보조 함수', () => {
  it('고객 이름은 앞뒤 공백을 뺀 1~60자일 때만 맞다고 본다', () => {
    expect(isConsultNameValid('')).toBe(false)
    expect(isConsultNameValid('   ')).toBe(false)
    expect(isConsultNameValid(' 홍길동 ')).toBe(true)
    expect(isConsultNameValid('a'.repeat(60))).toBe(true)
    expect(isConsultNameValid('a'.repeat(61))).toBe(false)
  })

  it('저장 전에 글자 칸의 앞뒤 공백을 뺀다', () => {
    expect(
      trimFields({ customerName: ' 홍길동 ', customerPhone: ' 010-1234-5678 ', siteAddress: ' 강남 ', memo: ' 메모 ', assigneeId: 'u1' }),
    ).toEqual({ customerName: '홍길동', customerPhone: '010-1234-5678', siteAddress: '강남', memo: '메모', assigneeId: 'u1' })
  })

  it('두 입력이 같은지는 다섯 칸을 모두 비교한다', () => {
    const base = { customerName: '홍길동', customerPhone: '010', siteAddress: '강남', memo: '메모', assigneeId: 'u1' }
    expect(sameFields(base, { ...base })).toBe(true)
    expect(sameFields(base, { ...base, memo: '다른 메모' })).toBe(false)
    expect(sameFields(base, { ...base, assigneeId: null })).toBe(false)
  })

  it('합계는 원 단위로 보이고, 없으면 대시로 보인다', () => {
    expect(totalLabel(1234567)).toBe('1,234,567원')
    expect(totalLabel(0)).toBe('0원')
    expect(totalLabel(null)).toBe('—')
  })

  it('견적안 상태는 초안, 서명, 서명 · 대체됨으로 나뉜다', () => {
    expect(quoteStatusLabel({ status: 'draft', replaced: false, phase: null })).toBe('초안')
    expect(quoteStatusLabel({ status: 'signed', replaced: false, phase: null })).toBe('서명')
    expect(quoteStatusLabel({ status: 'signed', replaced: true, phase: null })).toBe('서명 · 대체됨')
  })

  it('상담 상태 문구와 수정일(로컬 날짜)을 만든다', () => {
    expect(consultStatusLabel('signed')).toBe('서명 확정')
    expect(consultStatusLabel('closed')).toBe('종료')
    expect(consultStatusLabel('done')).toBe('시공 완료')
    expect(dayLabel(new Date(2026, 11, 5, 12).toISOString())).toBe('2026.12.05')
  })
})

describe('matchConsult', () => {
  const c: Consult = toConsult(CONSULT_ROW)

  it('이름·연락처·주소를 부분 일치로 찾고 대소문자를 가리지 않는다', () => {
    expect(matchConsult(c, '길동', '')).toBe(true)
    expect(matchConsult(c, '강남', '')).toBe(true)
    expect(matchConsult({ ...c, customerName: 'Kim' }, 'kim', '')).toBe(true)
  })

  it('연락처는 하이픈을 무시하고 맞춘다', () => {
    expect(matchConsult(c, '01012345678', '')).toBe(true)
    expect(matchConsult(c, '0101-2345', '')).toBe(true)
    expect(matchConsult(c, '9999', '')).toBe(false)
  })

  it('상태 필터와 빈 검색어를 처리한다', () => {
    expect(matchConsult(c, '', '')).toBe(true)
    expect(matchConsult(c, '', 'open')).toBe(true)
    expect(matchConsult(c, '', 'closed')).toBe(false)
    expect(matchConsult(c, '홍', 'closed')).toBe(false)
  })
})

describe('useConsults', () => {
  it('save는 version으로 거르고, 0행이면 충돌 문구를 낸다', async () => {
    signIn()
    const store = useConsults()
    h.respond = (call) => {
      if (call.table === 'consults' && call.ops.some((o) => o.name === 'maybeSingle')) return { data: CONSULT_ROW, error: null }
      if (call.table === 'consults' && call.ops.some((o) => o.name === 'update')) return { data: [], error: null }
      return { data: [], error: null }
    }
    await store.open('c1')

    const ok = await store.save({ customerName: '홍길동', customerPhone: '', siteAddress: '', memo: '', assigneeId: null }, 3)

    expect(ok).toBe(false)
    expect(store.error).toBe(ERROR_MESSAGES.conflict)
    const upd = callsOn('consults', 'update')[0]
    expect(argsOf(upd, 'eq')).toEqual(['id', 'c1'])
    expect(h.calls.find((c) => c.ops.some((o) => o.name === 'update'))?.ops.filter((o) => o.name === 'eq').map((o) => o.args)).toEqual([
      ['id', 'c1'],
      ['version', 3],
    ])
    expect(upd.ops.some((o) => o.name === 'select' && o.args[0] === 'version')).toBe(true)
  })

  it('save가 성공하면 돌려받은 version으로 현재 상담을 고친다', async () => {
    signIn()
    const store = useConsults()
    h.respond = (call) => {
      if (call.ops.some((o) => o.name === 'maybeSingle')) return { data: CONSULT_ROW, error: null }
      if (call.ops.some((o) => o.name === 'update')) return { data: [{ version: 4 }], error: null }
      return { data: [], error: null }
    }
    await store.open('c1')

    const ok = await store.save({ customerName: '김철수', customerPhone: '', siteAddress: '', memo: '', assigneeId: null }, 3)

    expect(ok).toBe(true)
    expect(store.current?.version).toBe(4)
    expect(store.current?.customerName).toBe('김철수')
  })

  it('act("close")는 consult_close를 p_version과 함께 부르고 다시 읽는다', async () => {
    signIn()
    const store = useConsults()
    h.respond = (call) => (call.ops.some((o) => o.name === 'maybeSingle') ? { data: CONSULT_ROW, error: null } : { data: [], error: null })
    await store.open('c1')
    h.log.length = 0

    const ok = await store.act('close')

    expect(ok).toBe(true)
    expect(h.rpc).toHaveBeenCalledWith('consult_close', { p_id: 'c1', p_version: 3 })
    // 종료 뒤에 상담을 다시 읽어야 한다
    const rpcAt = h.log.indexOf('rpc:consult_close')
    const rereadAt = h.log.findIndex((l) => l === 'consults:select.eq.maybeSingle')
    expect(rpcAt).toBeGreaterThanOrEqual(0)
    expect(rereadAt).toBeGreaterThan(rpcAt)
  })

  it('act("delete")는 다시 읽지 않고 비우며 오류를 지운다', async () => {
    signIn()
    const store = useConsults()
    h.respond = (call) => (call.ops.some((o) => o.name === 'maybeSingle') ? { data: CONSULT_ROW, error: null } : { data: [], error: null })
    await store.open('c1')
    store.error = '이전 오류'
    h.log.length = 0

    const ok = await store.act('delete')

    expect(ok).toBe(true)
    expect(h.rpc).toHaveBeenCalledWith('consult_delete', { p_id: 'c1', p_version: 3 })
    expect(h.log).toEqual(['rpc:consult_delete'])
    expect(store.current).toBeNull()
    expect(store.quotes).toEqual([])
    expect(store.error).toBe('')
  })

  it('열기가 진행 중일 때 삭제하면 늦게 온 열기가 지운 상담을 되살리지 않고, 로딩도 풀린다', async () => {
    signIn()
    const store = useConsults()
    h.respond = (call) => (call.ops.some((o) => o.name === 'maybeSingle') ? { data: CONSULT_ROW, error: null } : { data: [], error: null })
    await store.open('c1')

    // 두 번째 열기의 응답을 손으로 늦춘다
    let release!: (r: Result) => void
    const held = new Promise<Result>((resolve) => {
      release = resolve
    })
    h.respond = (call) => (call.ops.some((o) => o.name === 'maybeSingle') ? held : { data: [], error: null })
    const pending = store.open('c1')

    const deleted = await store.act('delete')
    expect(deleted).toBe(true)
    expect(store.current).toBeNull()

    // 지운 뒤에야 늦은 열기 응답이 도착한다
    release({ data: CONSULT_ROW, error: null })
    await pending

    expect(store.current).toBeNull()
    expect(store.quotes).toEqual([])
    expect(store.loading).toBe(false)
  })

  it('save는 호출한 쪽이 본 version(baseVersion)으로 거른다. 현재 상담의 version을 쓰지 않는다', async () => {
    signIn()
    const store = useConsults()
    h.respond = (call) => {
      if (call.ops.some((o) => o.name === 'maybeSingle')) return { data: CONSULT_ROW, error: null }
      if (call.ops.some((o) => o.name === 'update')) return { data: [], error: null }
      return { data: [], error: null }
    }
    await store.open('c1')
    // 편집을 시작할 때 본 version은 2였고, 그 뒤 현재 상담은 3으로 다시 읽혔다고 가정
    const ok = await store.save({ customerName: '홍길동', customerPhone: '', siteAddress: '', memo: '', assigneeId: null }, 2)

    expect(ok).toBe(false)
    expect(store.error).toBe(ERROR_MESSAGES.conflict)
    const eqs = h.calls.find((c) => c.ops.some((o) => o.name === 'update'))?.ops.filter((o) => o.name === 'eq').map((o) => o.args)
    expect(eqs).toEqual([
      ['id', 'c1'],
      ['version', 2],
    ])
  })

  it('act 중에 사용자가 다른 상담으로 가면 그 상담을 다시 읽거나 비우지 않는다', async () => {
    signIn()
    const store = useConsults()
    h.respond = (call) => (call.ops.some((o) => o.name === 'maybeSingle') ? { data: CONSULT_ROW, error: null } : { data: [], error: null })
    await store.open('c1')
    // 종료 RPC가 도는 사이 화면이 c2로 바뀐다
    h.rpcRespond = () => {
      store.current = toConsult({ ...CONSULT_ROW, id: 'c2', version: 1 })
      return { data: null, error: null }
    }
    h.log.length = 0

    const closed = await store.act('close')
    expect(closed).toBe(true)
    expect(store.current?.id).toBe('c2')
    expect(h.log.some((l) => l === 'consults:select.eq.maybeSingle')).toBe(false)

    // 삭제는 c1에 대해 불렀는데, 그 사이 화면이 c2로 바뀌는 상황을 다시 만든다
    store.current = toConsult(CONSULT_ROW)
    const deleted = await store.act('delete')
    expect(deleted).toBe(true)
    expect(store.current?.id).toBe('c2')
  })

  it('초안 3개가 가격표 버전 2종이면 가격표 읽기는 2번만 부른다', async () => {
    signIn()
    const store = useConsults()
    const drafts = [
      { id: 'q1', quote_no: '2026-0001', status: 'draft', input: emptyInput(), price_list_version_id: 'v1', created_at: '2026-12-01T00:00:00Z' },
      { id: 'q2', quote_no: '2026-0002', status: 'draft', input: emptyInput(), price_list_version_id: 'v1', created_at: '2026-12-01T00:00:01Z' },
      { id: 'q3', quote_no: '2026-0003', status: 'draft', input: emptyInput(), price_list_version_id: 'v2', created_at: '2026-12-01T00:00:02Z' },
    ]
    h.respond = (call) => {
      if (call.ops.some((o) => o.name === 'maybeSingle')) return { data: CONSULT_ROW, error: null }
      if (call.table === 'quotes') return { data: drafts, error: null }
      return { data: [], error: null }
    }
    h.rpcRespond = (name) =>
      name === 'price_list_version_for_quote' ? { data: { id: 'v', seq: 1, doc: PRICE_DOC }, error: null } : { data: null, error: null }

    await store.open('c1')

    const versionCalls = h.rpc.mock.calls.filter((c) => c[0] === 'price_list_version_for_quote')
    expect(versionCalls).toHaveLength(2)
    expect(store.quotes.map((q) => q.quoteNo)).toEqual(['2026-0001', '2026-0002', '2026-0003'])
  })

  it('서명본 조회는 합계 열만 고르고 doc_html이나 전체 열(*)을 읽지 않는다', async () => {
    signIn()
    const store = useConsults()
    const signed = [{ id: 'q1', quote_no: '2026-0001', status: 'signed', input: emptyInput(), price_list_version_id: 'v1', created_at: '2026-12-01T00:00:00Z' }]
    h.respond = (call) => {
      if (call.ops.some((o) => o.name === 'maybeSingle')) return { data: { ...CONSULT_ROW, status: 'signed', signed_quote_id: 'q1' }, error: null }
      if (call.table === 'quotes') return { data: signed, error: null }
      if (call.table === 'quote_signatures') return { data: [{ quote_id: 'q1', total: 1_100_000 }], error: null }
      return { data: [], error: null }
    }

    await store.open('c1')

    const sig = callsOn('quote_signatures', 'select')[0]
    const cols = String(argsOf(sig, 'select')[0])
    expect(cols).toBe('quote_id, total:snapshot->result->total')
    expect(cols).not.toContain('doc_html')
    expect(cols).not.toContain('*')
    expect(store.quotes[0]).toMatchObject({ id: 'q1', total: 1_100_000, replaced: false })
  })

  it('createQuote는 현재 가격표 번호와 빈 입력으로 견적안을 만든다', async () => {
    signIn()
    const store = useConsults()
    h.respond = (call) => {
      if (call.ops.some((o) => o.name === 'maybeSingle')) return { data: CONSULT_ROW, error: null }
      if (call.ops.some((o) => o.name === 'insert')) return { data: { id: 'new1' }, error: null }
      return { data: [], error: null }
    }
    h.rpcRespond = (name) => (name === 'price_list_current' ? { data: { id: 'v2', seq: 2, doc: PRICE_DOC }, error: null } : { data: null, error: null })
    await store.open('c1')

    const id = await store.createQuote()

    expect(id).toBe('new1')
    const ins = callsOn('quotes', 'insert')[0]
    expect(argsOf(ins, 'insert')[0]).toEqual({ consult_id: 'c1', price_list_version_id: 'v2', input: emptyInput() })
  })

  it('가격표가 없으면 견적안을 만들지 않고 안내한다', async () => {
    signIn()
    const store = useConsults()
    h.respond = (call) => (call.ops.some((o) => o.name === 'maybeSingle') ? { data: CONSULT_ROW, error: null } : { data: [], error: null })
    h.rpcRespond = (name) => (name === 'price_list_current' ? { data: null, error: null } : { data: null, error: null })
    await store.open('c1')

    const id = await store.createQuote()

    expect(id).toBeNull()
    expect(callsOn('quotes', 'insert')).toHaveLength(0)
    expect(store.error).toBe('적용된 가격표가 없습니다. 가격 설정에서 먼저 적용해 주세요.')
  })

  it('목록은 빈 응답이 올 때까지 범위를 밀어 가며 모두 읽는다', async () => {
    signIn()
    const store = useConsults()
    const pages: Record<number, Record<string, unknown>[]> = {
      0: [{ ...CONSULT_ROW, id: 'a' }, { ...CONSULT_ROW, id: 'b' }],
      2: [{ ...CONSULT_ROW, id: 'c' }],
      3: [],
    }
    h.respond = (call) => {
      if (call.table === 'consults') {
        const from = Number(argsOf({ ops: call.ops.filter((o) => o.name === 'range') }, 'range')[0])
        return { data: pages[from] ?? [], error: null }
      }
      return { data: [], error: null }
    }

    await store.loadList()

    expect(store.list.map((c) => c.id)).toEqual(['a', 'b', 'c'])
    const ranges = callsOn('consults', 'range').map((c) => argsOf(c, 'range'))
    expect(ranges).toEqual([
      [0, 999],
      [2, 1001],
      [3, 1002],
    ])
    expect(callsOn('consults', 'select')[0].ops.find((o) => o.name === 'select')?.args[0]).toBe(CONSULT_COLS)
  })

  it('구성원 이름: 이름이 있으면 그 이름, 없으면 역할 이름으로 쓴다', async () => {
    signIn()
    const store = useConsults()
    h.respond = (call) => {
      if (call.table === 'memberships') {
        return {
          data: [
            { user_id: 'u1', role: 'owner' },
            { user_id: 'u2', role: 'counselor' },
          ],
          error: null,
        }
      }
      if (call.table === 'profiles') return { data: [{ id: 'u1', display_name: '김사장' }], error: null }
      return { data: [], error: null }
    }

    await store.loadList()

    expect(store.members).toEqual([
      { userId: 'u1', name: '김사장' },
      { userId: 'u2', name: '이름 미등록 · 영업팀' },
    ])
  })

  it('늦게 도착한 이전 상담 응답은 나중에 연 상담을 덮지 못한다', async () => {
    signIn()
    const store = useConsults()
    let releaseA!: (v: Result) => void
    const pendingA = new Promise<Result>((resolve) => {
      releaseA = resolve
    })
    h.respond = (call) => {
      if (call.ops.some((o) => o.name === 'maybeSingle')) {
        if (call.ops.find((o) => o.name === 'eq')?.args[1] === 'c1') return pendingA
        return { data: { ...CONSULT_ROW, id: 'c2' }, error: null }
      }
      return { data: [], error: null }
    }

    const first = store.open('c1')
    await store.open('c2')
    releaseA({ data: { ...CONSULT_ROW, id: 'c1' }, error: null })
    await first

    expect(store.current?.id).toBe('c2')
    expect(store.loading).toBe(false)
  })

  it('다른 상담을 여는 동안에는 이전 상담을 비워 편집하지 못하게 한다', async () => {
    signIn()
    const store = useConsults()
    let releaseB!: (v: Result) => void
    const pendingB = new Promise<Result>((resolve) => {
      releaseB = resolve
    })
    h.respond = (call) => {
      if (call.ops.some((o) => o.name === 'maybeSingle')) {
        if (call.ops.find((o) => o.name === 'eq')?.args[1] === 'c2') return pendingB
        return { data: CONSULT_ROW, error: null }
      }
      return { data: [], error: null }
    }
    await store.open('c1')
    expect(store.current?.id).toBe('c1')

    const second = store.open('c2')

    expect(store.current).toBeNull()
    expect(store.quotes).toEqual([])
    expect(store.loading).toBe(true)
    releaseB({ data: { ...CONSULT_ROW, id: 'c2' }, error: null })
    await second
    expect(store.current?.id).toBe('c2')
  })

  it('늦게 도착한 이전 목록 응답은 나중 목록을 덮지 못한다', async () => {
    signIn()
    const store = useConsults()
    let releaseA!: (v: Result) => void
    const pendingA = new Promise<Result>((resolve) => {
      releaseA = resolve
    })
    let first = true
    h.respond = (call) => {
      if (call.table !== 'consults') return { data: [], error: null }
      if (first) {
        first = false
        return pendingA
      }
      const from = Number(call.ops.find((o) => o.name === 'range')?.args[0] ?? 0)
      return { data: from === 0 ? [{ ...CONSULT_ROW, id: 'b' }] : [], error: null }
    }

    const a = store.loadList()
    await store.loadList()
    releaseA({ data: [{ ...CONSULT_ROW, id: 'a' }], error: null })
    await a

    expect(store.list.map((c) => c.id)).toEqual(['b'])
    expect(store.loading).toBe(false)
  })

  it('사용자가 바뀌면 이전 상태를 비운다', async () => {
    const session = signIn()
    const store = useConsults()
    // 첫 페이지에만 한 건을 주고, 그 뒤는 빈 응답으로 끝낸다
    h.respond = (call) => {
      const from = Number(call.ops.find((o) => o.name === 'range')?.args[0] ?? 0)
      return { data: call.table === 'consults' && from === 0 ? [{ ...CONSULT_ROW }] : [], error: null }
    }
    await store.loadList()
    expect(store.list).toHaveLength(1)

    session.user = { id: 'u9', email: 'u9@example.com' }

    expect(store.list).toEqual([])
    expect(store.current).toBeNull()
  })

  it('requote는 재견적 RPC를 부르고 견적안을 다시 읽는다', async () => {
    signIn()
    const store = useConsults()
    h.respond = (call) => (call.ops.some((o) => o.name === 'maybeSingle') ? { data: CONSULT_ROW, error: null } : { data: [], error: null })
    h.rpcRespond = (name) => (name === 'quote_requote' ? { data: 'nq1', error: null } : { data: null, error: null })
    await store.open('c1')

    const id = await store.requote('q1')

    expect(id).toBe('nq1')
    expect(h.rpc).toHaveBeenCalledWith('quote_requote', { p_quote_id: 'q1' })
  })

  it('deleteQuote는 0행이면 실패하고 안내한다', async () => {
    signIn()
    const store = useConsults()
    h.respond = (call) => {
      if (call.ops.some((o) => o.name === 'maybeSingle')) return { data: CONSULT_ROW, error: null }
      if (call.ops.some((o) => o.name === 'delete')) return { data: [], error: null }
      return { data: [], error: null }
    }
    await store.open('c1')

    const ok = await store.deleteQuote('q1')

    expect(ok).toBe(false)
    expect(store.error).toBe(ERROR_MESSAGES.not_found)
  })
})

const FUTURE = '2099-01-01T00:00:00Z'
const PAST = '2000-01-01T00:00:00Z'

describe('온라인 승인 표시', () => {
  it('견적안 상태 문구: 승인 대기·만료·수정 요청', () => {
    expect(quoteStatusLabel({ status: 'sent', replaced: false, phase: 'sent' })).toBe('승인 대기')
    expect(quoteStatusLabel({ status: 'sent', replaced: false, phase: 'expired' })).toBe('만료')
    expect(quoteStatusLabel({ status: 'revision_requested', replaced: false, phase: 'revision' })).toBe('수정 요청')
  })

  it('견적안 읽기: 승인 단계와 수정 요청 글(최신 승인 요청 기준)을 붙인다', async () => {
    signIn()
    const store = useConsults()
    const rows = [
      {
        id: 'q1',
        quote_no: '2026-0001',
        status: 'revision_requested',
        input: emptyInput(),
        price_list_version_id: 'v1',
        created_at: '2026-12-01T00:00:00Z',
        quote_approvals: [
          { status: 'pending', expires_at: FUTURE, created_at: '2026-12-01T00:00:00Z', note: null },
          { status: 'revision', expires_at: FUTURE, created_at: '2026-12-02T00:00:00Z', note: '문 색을 바꿔 주세요' },
        ],
      },
      {
        id: 'q2',
        quote_no: '2026-0002',
        status: 'sent',
        input: emptyInput(),
        price_list_version_id: 'v1',
        created_at: '2026-12-01T00:00:01Z',
        quote_approvals: [{ status: 'pending', expires_at: PAST, created_at: '2026-12-03T00:00:00Z', note: null }],
      },
      {
        id: 'q3',
        quote_no: '2026-0003',
        status: 'sent',
        input: emptyInput(),
        price_list_version_id: 'v1',
        created_at: '2026-12-01T00:00:02Z',
        quote_approvals: [{ status: 'pending', expires_at: FUTURE, created_at: '2026-12-03T00:00:00Z', note: null }],
      },
      { id: 'q4', quote_no: '2026-0004', status: 'draft', input: emptyInput(), price_list_version_id: 'v1', created_at: '2026-12-01T00:00:03Z' },
    ]
    h.respond = (call) => {
      if (call.ops.some((o) => o.name === 'maybeSingle')) return { data: CONSULT_ROW, error: null }
      if (call.table === 'quotes') return { data: rows, error: null }
      return { data: [], error: null }
    }
    h.rpcRespond = (name) =>
      name === 'price_list_version_for_quote' ? { data: { id: 'v1', seq: 1, doc: PRICE_DOC }, error: null } : { data: null, error: null }

    await store.open('c1')

    const byId = Object.fromEntries(store.quotes.map((q) => [q.id, q]))
    expect(byId.q1).toMatchObject({ phase: 'revision', note: '문 색을 바꿔 주세요' })
    expect(byId.q2).toMatchObject({ phase: 'expired', note: null })
    expect(byId.q3).toMatchObject({ phase: 'sent', note: null })
    expect(byId.q4).toMatchObject({ phase: null, note: null })
  })

  it('상담 목록 배지: 수정 요청 > 만료 > 승인 대기 순으로 상담마다 하나만 고른다', async () => {
    signIn()
    const store = useConsults()
    const badgeRows = [
      { consult_id: 'c1', status: 'sent', quote_approvals: [{ status: 'pending', expires_at: FUTURE, created_at: '2026-12-01T00:00:00Z', note: null }] },
      { consult_id: 'c1', status: 'revision_requested', quote_approvals: [{ status: 'revision', expires_at: FUTURE, created_at: '2026-12-02T00:00:00Z', note: '수정' }] },
      { consult_id: 'c2', status: 'sent', quote_approvals: [{ status: 'pending', expires_at: PAST, created_at: '2026-12-01T00:00:00Z', note: null }] },
      { consult_id: 'c2', status: 'sent', quote_approvals: [{ status: 'pending', expires_at: FUTURE, created_at: '2026-12-02T00:00:00Z', note: null }] },
      { consult_id: 'c3', status: 'sent', quote_approvals: [{ status: 'pending', expires_at: FUTURE, created_at: '2026-12-01T00:00:00Z', note: null }] },
      { consult_id: 'c4', status: 'draft', quote_approvals: null },
    ]
    h.respond = (call) => {
      if (call.table === 'quotes' && call.ops.some((o) => o.name === 'limit')) return { data: badgeRows, error: null }
      return { data: [], error: null }
    }

    await store.loadList()

    expect(store.approvalBadges.get('c1')).toBe('수정 요청')
    expect(store.approvalBadges.get('c2')).toBe('만료')
    expect(store.approvalBadges.get('c3')).toBe('승인 대기')
    expect(store.approvalBadges.has('c4')).toBe(false)
    const badgeQuery = h.calls.find((c) => c.table === 'quotes' && c.ops.some((o) => o.name === 'limit'))
    expect(badgeQuery).toBeDefined()
    if (badgeQuery === undefined) return
    expect(String(argsOf(badgeQuery, 'select')[0])).toContain('quote_approvals(')
    expect(argsOf(badgeQuery, 'in')).toEqual(['status', ['sent', 'revision_requested']])
  })

  it('배지 읽기가 실패해도 상담 목록은 뜨고 배지만 없다', async () => {
    signIn()
    const store = useConsults()
    h.respond = (call) => {
      // 상담은 첫 쪽에만 준다(빈 쪽이 와야 읽기가 끝난다)
      if (call.table === 'consults') return { data: call.ops.some((o) => o.name === 'range' && o.args[0] === 0) ? [CONSULT_ROW] : [], error: null }
      if (call.table === 'quotes' && call.ops.some((o) => o.name === 'limit')) return { data: null, error: { message: 'boom' } }
      return { data: [], error: null }
    }

    await store.loadList()

    expect(store.list.map((c) => c.id)).toEqual(['c1'])
    expect(store.error).toBe('')
    expect(store.approvalBadges.size).toBe(0)
  })
})

describe('구성원만 읽기', () => {
  it('일정 화면용으로 구성원 이름을 읽는다', async () => {
    setActivePinia(createPinia())
    h.from.mockImplementation((table: string) => builder(table))
    h.respond = (call) => {
      if (call.table === 'memberships') return { data: [{ user_id: 'u2', role: 'staff' }], error: null }
      if (call.table === 'profiles') return { data: [{ id: 'u2', display_name: '박팀장' }], error: null }
      return { data: null, error: null }
    }
    const store = useConsults()
    await store.loadMembers()
    expect(store.members).toEqual([{ userId: 'u2', name: '박팀장' }])
  })
})

describe('승인 배지 1,000건 초과', () => {
  it('1,000행이 넘으면 다음 쪽도 읽는다', async () => {
    signIn()
    const store = useConsults()
    const row = (id: string) => ({
      consult_id: id,
      status: 'revision_requested',
      quote_approvals: [{ status: 'revision', expires_at: '2099-01-01T00:00:00Z', created_at: '2026-12-01T00:00:00Z', note: null }],
    })
    h.respond = (call) => {
      if (call.table !== 'quotes' || !call.ops.some((o) => o.name === 'limit')) return { data: [], error: null }
      const after = call.ops.find((o) => o.name === 'gt')?.args[1]
      return { data: after === undefined ? Array.from({ length: 1000 }, (_, i) => ({ id: `q${i}`, ...row(`c${i}`) })) : [{ id: 'z', ...row('last') }], error: null }
    }

    await store.loadList()

    expect(store.approvalBadges.get('last')).toBe('수정 요청')
  })
})
