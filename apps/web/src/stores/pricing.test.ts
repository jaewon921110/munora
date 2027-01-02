import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PriceList } from '@munora/pricing'
import { DEFAULT_SETTINGS, changedFields, promoKindPatch } from '../lib/pricing'
import { ERROR_MESSAGES } from '../messages'

type AuthListener = (event: string, session: unknown) => void

const h = vi.hoisted(() => ({
  auth: {
    getSession: vi.fn(),
    onAuthStateChange: vi.fn(),
    signInWithPassword: vi.fn(),
    signOut: vi.fn(),
  },
  rpc: vi.fn(),
  from: vi.fn(),
  // 쓰기 호출 기록용(인자만 남긴다)
  update: vi.fn(),
  insert: vi.fn(),
  eq: vi.fn(),
  order: vi.fn(),
  // 모든 표 읽기·쓰기의 마지막 단계. 테스트가 결과를 바꿔 끼울 수 있다.
  exec: vi.fn(),
  listeners: new Set<AuthListener>(),
  // 호출 순서 확인용 기록(쓰기와 RPC)
  log: [] as string[],
  // 읽기 때 돌려줄 표 내용
  tables: {} as Record<string, Record<string, unknown>[]>,
  membershipRow: null as unknown,
  rpcResult: {} as Record<string, { data: unknown; error: unknown }>,
}))

vi.mock('../lib/supabase', () => ({
  supabase: { auth: h.auth, rpc: h.rpc, from: h.from },
}))

import { usePricing } from './pricing'
import { useSession } from './session'

const OWNER = { role: 'owner', tenant_id: 't1', perms: {}, perm_sets: null, tenants: { name: '샘플 업체', status: 'active' } }
const SUSPENDED = { ...OWNER, tenants: { name: '샘플 업체', status: 'suspended' } }
const SETTINGS_COLUMNS = 'vat_rate_pct, vat_display, max_discount_pct, discount_warn_pct, cost_estimate_pct'
const SETTINGS_ROW = { vat_rate_pct: 10, vat_display: 'exclusive', max_discount_pct: 50, discount_warn_pct: 20, cost_estimate_pct: 60 }

const P1 = { id: 'p1', name: '3연동', price: 1_000_000, cost: null, leaves: 3, auto: false, sort_order: 0, hidden: false }
const G1 = { id: 'g1', name: '색상', select_mode: 'single', required: true, unit: 'fixed', qty_basis: null, sort_order: 0, hidden: false }
const G2 = { id: 'g2', name: '손잡이', select_mode: 'single', required: false, unit: 'fixed', qty_basis: null, sort_order: 1, hidden: false }
const O1 = { id: 'o1', group_id: 'g1', name: '백색', price: 0, cost: null, sort_order: 0, hidden: false }
const O2 = { id: 'o2', group_id: 'g1', name: '흑색', price: 10_000, cost: null, sort_order: 0, hidden: false }
const O3 = { id: 'o3', group_id: 'g2', name: '가로형', price: 5_000, cost: null, sort_order: 0, hidden: false }
const R1 = { id: 'r1', name: '봄 할인', kind: 'amount', amount_won: 50_000, percent: null, when: { match: 'all', conds: [{ type: 'always' }] }, sort_order: 0, hidden: false }

function later<T>(value: T, ms = 10): Promise<T> {
  return new Promise((resolve) => setTimeout(() => resolve(value), ms))
}

// 세션 스토어를 주어진 멤버십으로 채운다(members 테스트와 같은 방식)
async function signedInAs(row: unknown, userId = 'u1') {
  h.auth.getSession.mockResolvedValue({ data: { session: { user: { id: userId, email: `${userId}@example.com` } } }, error: null })
  h.membershipRow = row
  const session = useSession()
  await session.init()
  return session
}

// 표를 채우고 멤버십으로 로그인한 뒤 읽는다. 읽기가 남긴 기록은 지운다.
async function setup(tables: Record<string, Record<string, unknown>[]> = {}, row: unknown = OWNER) {
  // 테스트끼리 픽스처 객체를 공유하지 않도록 복사해서 넣는다
  h.tables = structuredClone(tables)
  await signedInAs(row)
  const store = usePricing()
  await store.load()
  h.log.length = 0
  h.update.mockClear()
  h.eq.mockClear()
  h.insert.mockClear()
  return store
}

function builder(table: string, op: string, args: unknown[]) {
  const c: Record<string, unknown> = {
    eq: (col: string, val: unknown) => {
      h.eq(col, val)
      return c
    },
    order: (col: string) => {
      h.order(col)
      args.push({ order: col })
      return c
    },
    gt: (col: string, val: unknown) => {
      args.push({ after: [[col, val]] })
      return c
    },
    or: (expr: string) => {
      // 'a.gt.X,and(a.eq.X,b.gt.Y)'
      const m = /^(\w+)\.gt\.([^,]+),and\(\w+\.eq\.[^,]+,(\w+)\.gt\.([^)]+)\)$/.exec(expr)
      args.push({ after: m ? [[m[1], m[2]], [m[3], m[4]]] : [] })
      return c
    },
    select: () => c,
    single: () => h.exec(table, op, args, 'single'),
    maybeSingle: () => h.exec(table, op, args, 'maybeSingle'),
    then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => h.exec(table, op, args, 'then').then(res, rej),
  }
  return c
}

beforeEach(() => {
  vi.clearAllMocks()
  h.listeners.clear()
  h.log.length = 0
  h.tables = {}
  h.rpcResult = {}
  setActivePinia(createPinia())
  h.auth.onAuthStateChange.mockImplementation((listener: AuthListener) => {
    h.listeners.add(listener)
    return { data: { subscription: { unsubscribe: () => h.listeners.delete(listener) } } }
  })
  h.auth.getSession.mockResolvedValue({ data: { session: null }, error: null })
  h.from.mockImplementation((table: string) => ({
    select: (cols: string) => builder(table, 'select', [cols]),
    insert: (values: unknown) => {
      h.log.push(`insert:${table}`)
      h.insert(values)
      return builder(table, 'insert', [values])
    },
    update: (patch: unknown) => {
      h.log.push(`update:${table}`)
      h.update(patch)
      return builder(table, 'update', [patch])
    },
    delete: () => {
      h.log.push(`delete:${table}`)
      return builder(table, 'delete', [])
    },
  }))
  h.exec.mockImplementation(async (table: string, op: string, args: unknown[], mode: string) => {
    if (table === 'memberships') return { data: h.membershipRow, error: null }
    if (op === 'select') {
      // 서버처럼 주어진 키로 줄 세워 키 다음부터, 한 번에 1,000행까지만 준다(max_rows)
      const parts = args as { order?: string; after?: [string, unknown][] }[]
      const keys = parts.flatMap((x) => (x?.order ? [x.order] : []))
      const after = parts.find((x) => x?.after)?.after ?? []
      const compare = (row: Record<string, unknown>, key: [string, unknown][]) => {
        for (const [col, val] of key) if (row[col] !== val) return String(row[col]) < String(val) ? -1 : 1
        return 0
      }
      const rows = [...(h.tables[table] ?? [])]
        .sort((x, y) => compare(x, keys.map((k) => [k, y[k]] as [string, unknown])))
        .filter((row) => after.length === 0 || compare(row, after) > 0)
        .slice(0, 1000)
      return { data: mode === 'maybeSingle' ? (rows[0] ?? null) : rows, error: null }
    }
    if (op === 'insert' && mode === 'single') return { data: { id: 'new1', ...(args[0] as object) }, error: null }
    // 갱신은 바뀐 행을 돌려준다(0행이면 저장되지 않은 것이다)
    if (op === 'update') return { data: [{ id: 'x' }], error: null }
    return { data: null, error: null }
  })
  h.rpc.mockImplementation(async (name: string) => {
    h.log.push(`rpc:${name}`)
    if (name in h.rpcResult) return h.rpcResult[name]
    return { data: name === 'price_list_pending' ? 0 : null, error: null }
  })
})

afterEach(() => {
  vi.useRealTimers()
})

describe('usePricing', () => {
  it('update는 고친 열만 보내고 id로 거른다', async () => {
    const store = await setup({ products: [P1] })

    await expect(store.update('products', 'p1', { price: 1_300_000 })).resolves.toBe(true)

    expect(h.update).toHaveBeenCalledWith({ price: 1_300_000 })
    expect(h.eq).toHaveBeenCalledWith('id', 'p1')
    expect(store.products[0].price).toBe(1_300_000)
    expect(store.status['products:p1']).toBe('saved')
  })

  it('원가를 볼 수 없게 되면 읽어 둔 가격표를 버린다', async () => {
    const store = await setup({ products: [P1] })
    expect(store.products).toHaveLength(1)
    useSession().confirmed = false
    expect(store.products).toEqual([])
  })

  it('다른 곳에서 지운 행을 고치면(0행) 저장 실패로 알린다', async () => {
    const store = await setup({ products: [P1] })
    h.exec.mockResolvedValueOnce({ data: [], error: null })

    await expect(store.update('products', 'p1', { price: 1 })).resolves.toBe(false)

    expect(store.products[0].price).toBe(1_000_000)
    expect(store.status['products:p1']).toBe('error')
  })

  it('쓰기 뒤 변경 수를 서버에서 다시 읽는다', async () => {
    const store = await setup({ products: [P1] })

    await store.update('products', 'p1', { price: 1 })

    expect(h.log).toEqual(['update:products', 'rpc:price_list_pending'])
  })

  it('실패하면 로컬 값을 바꾸지 않고 오류를 알린다', async () => {
    const store = await setup({ products: [P1] })
    h.exec.mockResolvedValueOnce({ data: null, error: { code: '23514' } })

    await expect(store.update('products', 'p1', { price: 1 })).resolves.toBe(false)

    expect(store.products[0].price).toBe(1_000_000)
    expect(store.status['products:p1']).toBe('error')
    expect(store.alertText).toBe('입력값이 허용 범위를 벗어났습니다.')
  })

  it('적용은 진행 중인 저장이 끝난 뒤에 부른다', async () => {
    const store = await setup({ options: [O1] })
    h.exec.mockReturnValueOnce(later({ data: null, error: null }, 20))

    const saving = store.update('options', 'o1', { price: 10 })
    // 줄에 선 저장도 대기 중에 '저장 중'이고, 적용 버튼은 바로 잠긴다
    expect(store.status['options:o1']).toBe('saving')
    const publishing = store.publish()
    expect(store.publishing).toBe(true)
    expect(await store.publish()).toBe(false)
    await publishing
    await saving

    expect(h.log.indexOf('update:options')).toBeLessThan(h.log.indexOf('rpc:price_list_publish'))
    expect(h.log.filter((line) => line === 'rpc:price_list_publish')).toHaveLength(1)
    expect(store.publishing).toBe(false)
  })

  it('적용 실패는 항목 이름이 붙은 문구', async () => {
    const store = await setup({ products: [P1], option_groups: [G1] })
    h.rpcResult.price_list_publish = { data: null, error: { message: 'required group empty', details: 'p1 g1' } }

    await expect(store.publish()).resolves.toBe(false)

    expect(store.publishError).toBe(`${ERROR_MESSAGES['required group empty']} (3연동 · 색상)`)
  })

  it('프로모션 종류 바꾸기는 한 번의 update', async () => {
    const store = await setup({ promo_rules: [R1] })

    await store.update('promo_rules', 'r1', promoKindPatch('percent', 3))

    expect(h.update).toHaveBeenCalledTimes(1)
    expect(h.update).toHaveBeenCalledWith({ kind: 'percent', percent: 3, amount_won: null })
  })

  it('문 모양·그림 효과 열을 읽고, 가격표 변경 표시에는 들지 않는다', async () => {
    const doc = {
      products: [{ id: 'p1', name: '3연동', price: 1_000_000, cost: null, leaves: 3, auto: false, groupIds: [], disabledOptionIds: [], hidden: false }],
    } as unknown as PriceList
    h.rpcResult.price_list_current = { data: { doc, seq: 1 }, error: null }
    const store = await setup({
      products: [{ ...P1, template_key: 'swing' }],
      options: [{ ...O1, attrs: { look: { frame: '#112233' } } }],
    })

    const cols = h.exec.mock.calls.filter((c) => c[1] === 'select').map((c) => [c[0], String((c[2] as string[])[0])])
    expect(cols).toEqual(expect.arrayContaining([['products', expect.stringContaining('template_key')], ['options', expect.stringContaining('attrs')]]))
    expect(store.products[0].template_key).toBe('swing')
    expect(changedFields('products', { ...store.products[0], group_ids: [], disabled_option_ids: [] }, store.published)).toEqual(new Set())
  })
  it('업체 설정 행이 없으면 insert, 있으면 update', async () => {
    let store = await setup({ pricing_settings: [] })

    await expect(store.saveSettings({ vat_rate_pct: 5 })).resolves.toBe(true)

    expect(h.insert).toHaveBeenCalledWith({ vat_rate_pct: 5 })
    expect(h.log).toEqual(['insert:pricing_settings', 'rpc:price_list_pending'])
    expect(store.settings).toEqual({ ...DEFAULT_SETTINGS, vat_rate_pct: 5 })

    store = await setup({ pricing_settings: [SETTINGS_ROW] })
    await expect(store.saveSettings({ vat_display: 'inclusive' })).resolves.toBe(true)

    expect(h.update).toHaveBeenCalledWith({ vat_display: 'inclusive' })
    expect(h.eq).toHaveBeenCalledWith('tenant_id', 't1')
    expect(h.log).toEqual(['update:pricing_settings', 'rpc:price_list_pending'])
  })

  it('순서: 모두 0이면 1..n으로 매기고 맞바꾼다', async () => {
    const store = await setup({ options: [O1, O2, { ...O3, group_id: 'g1' }] })

    await expect(store.move('options', 'o2', -1)).resolves.toBe(true)

    expect(h.update.mock.calls).toEqual([[{ sort_order: 1 }], [{ sort_order: 2 }], [{ sort_order: 3 }]])
    expect(h.eq.mock.calls.filter((c) => c[0] === 'id').map((c) => c[1])).toEqual(['o2', 'o1', 'o3'])
    expect(store.options.map((o) => o.id)).toEqual(['o2', 'o1', 'o3'])
  })

  it('순서: 이미 서로 다른 값이면 값만 맞바꾼다', async () => {
    const store = await setup({
      options: [
        { ...O1, sort_order: 1 },
        { ...O2, sort_order: 2 },
        { ...O3, group_id: 'g1', sort_order: 3 },
      ],
    })

    await store.move('options', 'o3', -1)

    expect(h.update.mock.calls).toEqual([[{ sort_order: 2 }], [{ sort_order: 3 }]])
    expect(store.options.map((o) => o.id)).toEqual(['o1', 'o3', 'o2'])
  })

  it('순서: 끝에서 더 옮기면 서버를 부르지 않고 false', async () => {
    const store = await setup({ options: [O1, O2] })

    await expect(store.move('options', 'o1', -1)).resolves.toBe(false)

    expect(h.update).not.toHaveBeenCalled()
    // 바뀐 것이 없으면 '저장 중' 표시를 남기지 않는다
    expect(store.status['options:o1']).toBeUndefined()
  })

  it('같은 행의 쓰기 두 건 중 하나가 무변경이어도 저장 상태는 저장됨으로 끝난다', async () => {
    const store = await setup({ options: [O1, O2] })

    // 둘 다 실행 전에 줄에 세운다. 둘째는 첫째가 옮긴 뒤 끝을 넘으므로 무변경이다.
    const first = store.move('options', 'o2', -1)
    const second = store.move('options', 'o2', -1)
    await expect(first).resolves.toBe(true)
    await expect(second).resolves.toBe(false)
    await store.idle()

    expect(store.status['options:o2']).toBe('saved')
  })

  it('읽기 전용(중지 업체)이면 서버를 부르지 않는다', async () => {
    const store = await setup({ products: [P1] }, SUSPENDED)

    expect(store.readonly).toBe(true)
    await expect(store.update('products', 'p1', { price: 1 })).resolves.toBe(false)
    expect(h.update).not.toHaveBeenCalled()
  })

  it('삭제하면 딸린 옵션·연결도 로컬에서 뺀다', async () => {
    const store = await setup({
      option_groups: [G1, G2],
      options: [O1, O2, O3],
      products: [P1],
      product_option_groups: [
        { product_id: 'p1', group_id: 'g1' },
        { product_id: 'p1', group_id: 'g2' },
      ],
      product_disabled_options: [
        { product_id: 'p1', option_id: 'o1' },
        { product_id: 'p1', option_id: 'o3' },
      ],
    })

    await expect(store.remove('option_groups', 'g1')).resolves.toBe(true)

    expect(h.log).toContain('delete:option_groups')
    expect(store.groups.map((g) => g.id)).toEqual(['g2'])
    // 지운 행의 상태 표시도 남기지 않는다
    expect(store.status['option_groups:g1']).toBeUndefined()
    expect(store.options.map((o) => o.id)).toEqual(['o3'])
    expect(store.links).toEqual([{ product_id: 'p1', group_id: 'g2' }])
    expect(store.disabled).toEqual([{ product_id: 'p1', option_id: 'o3' }])
  })

  it('추가는 범위 안 최댓값 + 1, 옵션은 같은 그룹 안에서만 센다', async () => {
    const store = await setup({ options: [{ ...O1, sort_order: 2 }, { ...O3, sort_order: 9 }] })

    const id = await store.add('options', { group_id: 'g1', name: '새 옵션', price: 0 })

    expect(id).toBe('new1')
    expect(h.insert).toHaveBeenCalledWith({ group_id: 'g1', name: '새 옵션', price: 0, sort_order: 3 })
    expect(store.options.at(-1)).toMatchObject({ id: 'new1', sort_order: 3 })
  })

  it('연결은 insert·delete만 쓴다', async () => {
    const store = await setup({ products: [P1], option_groups: [G2], product_option_groups: [{ product_id: 'p1', group_id: 'g1' }] })

    await expect(store.setLink('p1', 'g2', true)).resolves.toBe(true)
    await expect(store.setLink('p1', 'g1', false)).resolves.toBe(true)

    expect(h.log).toEqual([
      'insert:product_option_groups',
      'rpc:price_list_pending',
      'delete:product_option_groups',
      'rpc:price_list_pending',
    ])
    expect(store.links).toEqual([{ product_id: 'p1', group_id: 'g2' }])
  })

  it('불러오면 변경 수와 적용된 문서를 읽는다', async () => {
    const doc = { version: 1 }
    h.rpcResult.price_list_current = { data: { id: 'v1', seq: 1, doc }, error: null }
    h.rpcResult.price_list_pending = { data: 4, error: null }

    const store = await setup({ products: [P1] })

    expect(store.pending).toBe(4)
    expect(store.published).toEqual(doc)
    expect(store.products).toHaveLength(1)
    // 표는 바뀌지 않는 id 순으로 이어 읽는다
    expect(h.order.mock.calls[0]).toEqual(['id'])
  })

  it('적용 번호는 불러올 때와 적용 뒤에 현재 seq로 맞춘다', async () => {
    h.rpcResult.price_list_current = { data: { id: 'v1', seq: 3, doc: { version: 1 } }, error: null }
    const store = await setup({ products: [P1] })
    expect(store.publishedSeq).toBe(3)

    h.rpcResult.price_list_current = { data: { id: 'v2', seq: 4, doc: { version: 1 } }, error: null }
    await expect(store.publish()).resolves.toBe(true)
    expect(store.publishedSeq).toBe(4)
  })

  it('적용 번호가 없거나 다시 읽지 못하면 null', async () => {
    const store = await setup({ products: [P1] })
    expect(store.publishedSeq).toBeNull()

    h.rpcResult.price_list_current = { data: null, error: { message: 'boom' } }
    await expect(store.publish()).resolves.toBe(true)
    expect(store.publishedSeq).toBeNull()
  })

  it('say는 먼저 비우고 렌더 간격 뒤에 다시 적으며, 마지막 호출이 이긴다', async () => {
    const store = await setup({ products: [P1] })
    vi.useFakeTimers()

    store.say('저장했습니다.')
    store.say('저장했습니다.')
    expect(store.announce).toBe('')

    vi.advanceTimersByTime(100)
    expect(store.announce).toBe('저장했습니다.')
  })

  it('실패 알림은 alertText로 가고 뒤이은 성공이 지우지 않는다', async () => {
    const store = await setup({ products: [P1] })
    h.exec.mockResolvedValueOnce({ data: null, error: { code: '23514' } })
    await expect(store.update('products', 'p1', { price: 1 })).resolves.toBe(false)
    expect(store.alertText).toBe('입력값이 허용 범위를 벗어났습니다.')

    vi.useFakeTimers()
    await expect(store.update('products', 'p2', { price: 2 })).resolves.toBe(true)
    store.say('저장했습니다.')
    vi.advanceTimersByTime(100)

    expect(store.announce).toBe('저장했습니다.')
    expect(store.alertText).toBe('입력값이 허용 범위를 벗어났습니다.')
    vi.useRealTimers()
  })

  it('같은 칸의 실패 알림은 그 칸이 다시 성공하면 지운다', async () => {
    const store = await setup({ products: [P1] })
    h.exec.mockResolvedValueOnce({ data: null, error: { code: '23514' } })
    await expect(store.update('products', 'p1', { price: 1 })).resolves.toBe(false)
    expect(store.alertText).toBe('입력값이 허용 범위를 벗어났습니다.')

    await expect(store.update('products', 'p1', { price: 2 })).resolves.toBe(true)
    expect(store.alertText).toBe('')
  })

  it('다른 칸의 성공은 실패 알림을 지우지 않는다', async () => {
    const store = await setup({ products: [P1] })
    h.exec.mockResolvedValueOnce({ data: null, error: { code: '23514' } })
    await expect(store.update('products', 'p1', { price: 1 })).resolves.toBe(false)

    await expect(store.update('products', 'p2', { price: 2 })).resolves.toBe(true)
    expect(store.alertText).toBe('입력값이 허용 범위를 벗어났습니다.')
  })

  it('키 없는 쓰기(설정 저장)의 성공은 실패 알림을 지우지 않는다', async () => {
    const store = await setup({ products: [P1], pricing_settings: [SETTINGS_ROW] })
    h.exec.mockResolvedValueOnce({ data: null, error: { code: '23514' } })
    await expect(store.update('products', 'p1', { price: 1 })).resolves.toBe(false)

    await expect(store.saveSettings({ max_discount_pct: 40 })).resolves.toBe(true)
    expect(store.alertText).toBe('입력값이 허용 범위를 벗어났습니다.')
  })

  it('같은 실패가 두 번이면 alertText를 비웠다가 다시 적는다', async () => {
    const store = await setup({ products: [P1] })
    const message = '입력값이 허용 범위를 벗어났습니다.'
    h.exec.mockResolvedValueOnce({ data: null, error: { code: '23514' } })
    await store.update('products', 'p1', { price: 1 })
    expect(store.alertText).toBe(message)

    h.exec.mockResolvedValueOnce({ data: null, error: { code: '23514' } })
    vi.useFakeTimers()
    await expect(store.update('products', 'p1', { price: 1 })).resolves.toBe(false)
    expect(store.alertText).toBe('')

    vi.advanceTimersByTime(100)
    expect(store.alertText).toBe(message)
    vi.useRealTimers()
  })

  it('쓰기가 성공하면 적용 실패 알림이 사라진다', async () => {
    const store = await setup({ products: [P1], option_groups: [G1] })
    h.rpcResult.price_list_publish = { data: null, error: { message: 'required group empty', details: 'p1 g1' } }
    await expect(store.publish()).resolves.toBe(false)
    expect(store.publishError).not.toBe('')

    h.exec.mockResolvedValueOnce({ data: null, error: { code: '23514' } })
    await store.update('products', 'p1', { price: 1 })
    expect(store.publishError).not.toBe('')

    await expect(store.update('products', 'p1', { price: 2 })).resolves.toBe(true)
    expect(store.publishError).toBe('')
  })

  it('설정 행이 이미 있으면 insert 23505 뒤 update하고 다시 읽는다', async () => {
    const store = await setup({})
    expect(store.settings).toBeNull()
    h.exec
      .mockResolvedValueOnce({ data: null, error: { code: '23505' } })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: { ...SETTINGS_ROW, max_discount_pct: 40 }, error: null })

    await expect(store.saveSettings({ max_discount_pct: 40 })).resolves.toBe(true)

    expect(h.update).toHaveBeenCalledWith({ max_discount_pct: 40 })
    expect(h.eq).toHaveBeenLastCalledWith('tenant_id', 't1')
    expect(h.exec).toHaveBeenLastCalledWith('pricing_settings', 'select', [SETTINGS_COLUMNS], 'maybeSingle')
    expect(store.settings).toEqual({ ...SETTINGS_ROW, max_discount_pct: 40 })
    expect(store.alertText).toBe('')
  })

  it('insert 23505 뒤 update는 됐지만 다시 읽기가 실패하면 저장은 성공, loadError가 채워지고 alertText는 비어 있다', async () => {
    const store = await setup({})
    h.exec
      .mockResolvedValueOnce({ data: null, error: { code: '23505' } })
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'boom' } })

    await expect(store.saveSettings({ max_discount_pct: 40 })).resolves.toBe(true)

    expect(h.update).toHaveBeenCalledWith({ max_discount_pct: 40 })
    expect(store.loadError).not.toBe('')
    expect(store.alertText).toBe('')
    expect(store.settings).toBeNull()
  })

  it('사용자가 바뀌면 비운다', async () => {
    const store = await setup({ products: [P1], pricing_settings: [SETTINGS_ROW] })
    h.auth.signOut.mockResolvedValue({ error: null })
    expect(store.products).toHaveLength(1)

    await useSession().signOut()

    expect(store.products).toEqual([])
    expect(store.settings).toBeNull()
    expect(store.pending).toBeNull()
  })

  it('적용 뒤 읽기가 실패해도 적용은 성공이고 변경 수만 모른다', async () => {
    const store = await setup({ products: [P1] })
    h.rpcResult.price_list_current = { data: null, error: { message: 'boom' } }

    await expect(store.publish()).resolves.toBe(true)

    expect(store.publishError).toBe('')
    expect(store.pending).toBeNull()
  })

  it('쓰기 뒤 변경 수 읽기가 실패하면 저장은 성공, 변경 수는 모름', async () => {
    const store = await setup({ products: [P1] })
    h.rpcResult.price_list_pending = { data: null, error: { message: 'boom' } }

    await expect(store.update('products', 'p1', { price: 2 })).resolves.toBe(true)

    expect(store.status['products:p1']).toBe('saved')
    expect(store.loadError).toBe('')
    expect(store.pending).toBeNull()
  })

  it('삭제 실패는 그 행을 오류로 표시한다', async () => {
    const store = await setup({ option_groups: [G1], options: [O1] })
    h.exec.mockResolvedValueOnce({ data: null, error: { code: '23503' } })

    await expect(store.remove('option_groups', 'g1')).resolves.toBe(false)

    expect(store.status['option_groups:g1']).toBe('error')
    expect(store.groups.map((g) => g.id)).toEqual(['g1'])
  })

  it('순서 옮기기 실패는 옮기려던 행을 오류로 표시한다', async () => {
    const store = await setup({ options: [O1, O2] })
    h.exec.mockResolvedValueOnce({ data: null, error: { code: '23514' } })

    await expect(store.move('options', 'o2', -1)).resolves.toBe(false)

    expect(store.status['options:o2']).toBe('error')
  })
})

describe('목록과 단위', () => {
  it('옵션이 1,000개를 넘어도 모두 읽는다', async () => {
    const options = Array.from({ length: 1500 }, (_, i) => ({ ...O2, id: `o${i}`, sort_order: i }))
    const store = await setup({ option_groups: [G1], options })

    expect(store.options).toHaveLength(1500)
  })

  it('읽는 사이 앞의 옵션이 지워져도 뒤의 옵션이 빠지지 않는다', async () => {
    const serve = h.exec.getMockImplementation() as (...a: unknown[]) => Promise<unknown>
    let removed = false
    h.exec.mockImplementation(async (table: string, op: string, args: unknown[], mode: string) => {
      const res = await serve(table, op, args, mode)
      if (table === 'options' && !removed) {
        removed = true
        h.tables.options = h.tables.options.slice(1)
      }
      return res
    })
    const options = Array.from({ length: 1500 }, (_, i) => ({ ...O2, id: `o${String(i).padStart(4, '0')}`, sort_order: i }))
    const store = await setup({ option_groups: [G1], options })

    expect(new Set(store.options.map((o) => o.id)).size).toBe(1500)
  })

  it('키로 이어 읽고 sort_order, id 순으로 보여 준다', async () => {
    const products = [{ ...P1, id: 'b', sort_order: 1 }, { ...P1, id: 'c', sort_order: 0 }, { ...P1, id: 'a', sort_order: 1 }]
    const store = await setup({ products })

    expect(store.products.map((p) => p.id)).toEqual(['c', 'a', 'b'])
  })

  it('판매가·원가 저장은 화면이 본 단위(비율인지)를 조건으로 건다', async () => {
    const store = await setup({ option_groups: [G1], options: [{ ...O2 }] })

    await store.update('options', 'o2', { price: 50 })

    expect(h.eq).toHaveBeenCalledWith('option_is_percent', false)
  })

  it('그 사이 단위가 바뀌어 저장되지 않으면 충돌로 알리고 다시 읽는다', async () => {
    const store = await setup({ option_groups: [G1], options: [{ ...O2 }] })
    h.from.mockClear()
    h.exec.mockResolvedValueOnce({ data: [], error: null })

    await expect(store.update('options', 'o2', { price: 50 })).resolves.toBe(false)

    expect(h.from).toHaveBeenCalledWith('option_groups')
    expect(store.options[0].price).toBe(10_000)
  })
})

describe('비율 경계를 넘는 단위 전환', () => {
  it('서버 함수 한 번으로 바꾸고, 성공하면 옵션 금액을 0·비움으로 맞춘다', async () => {
    const store = await setup({ option_groups: [G1], options: [O2] })

    await expect(store.switchGroupUnit('g1', 'percent', null)).resolves.toBe(true)

    expect(h.rpc).toHaveBeenCalledWith('option_group_set_unit', { p_group: 'g1', p_from: 'fixed', p_unit: 'percent', p_qty_basis: null, p_seen: [['o2', 10_000, null]] })
    expect(h.update).not.toHaveBeenCalled()
    expect(store.groups[0].unit).toBe('percent')
    expect(store.options[0]).toMatchObject({ price: 0, cost: null })
  })

  it('읽은 뒤 옵션이 늘어 거절되면 다시 읽어, 다음 시도는 그 옵션까지 보낸다', async () => {
    const store = await setup({ option_groups: [G1], options: [{ ...O2 }] })
    h.tables.options = [{ ...O1 }, { ...O2 }]
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'conflict' } })

    await expect(store.switchGroupUnit('g1', 'percent', null)).resolves.toBe(false)
    expect(store.options.map((o) => o.id)).toEqual(['o1', 'o2'])

    await expect(store.switchGroupUnit('g1', 'percent', null)).resolves.toBe(true)
    const sent = h.rpc.mock.calls.filter((c) => c[0] === 'option_group_set_unit').at(-1)?.[1]
    expect(sent).toMatchObject({ p_seen: [['o1', 0, null], ['o2', 10_000, null]] })
  })

  it('부른 때 화면에 있던 단위와 금액을 보낸다(대기하는 사이 다시 읽혀도 그대로)', async () => {
    const store = await setup({ option_groups: [G1], options: [{ ...O2 }] })

    const switching = store.switchGroupUnit('g1', 'percent', null)
    // 앞선 쓰기의 충돌 처리가 표를 다시 읽어 금액이 바뀐 상황
    store.options[0].price = 20_000
    await switching

    expect(h.rpc).toHaveBeenCalledWith('option_group_set_unit', expect.objectContaining({ p_seen: [['o2', 10_000, null]] }))
  })

  it('비율 경계를 넘지 않으면 옵션 금액을 그대로 둔다', async () => {
    const store = await setup({ option_groups: [G1], options: [O2] })

    await expect(store.switchGroupUnit('g1', 'per_length', null)).resolves.toBe(true)

    expect(store.groups[0].unit).toBe('per_length')
    expect(store.options[0].price).toBe(10_000)
  })

  it('다른 곳에서 먼저 바꿨으면 실패를 알리고 다시 읽는다', async () => {
    const store = await setup({ option_groups: [G1], options: [O2] })
    h.rpcResult.option_group_set_unit = { data: null, error: { code: 'P0001', message: 'conflict' } }
    h.from.mockClear()

    await expect(store.switchGroupUnit('g1', 'percent', null)).resolves.toBe(false)

    expect(h.from).toHaveBeenCalledWith('option_groups')
    expect(store.status['option_groups:g1']).toBe('error')
  })

  it('실패하면 옵션 금액과 단위를 그대로 둔다', async () => {
    const store = await setup({ option_groups: [G1], options: [O2] })
    h.rpcResult.option_group_set_unit = { data: null, error: { code: '42501' } }

    await expect(store.switchGroupUnit('g1', 'percent', null)).resolves.toBe(false)

    expect(store.groups[0].unit).toBe('fixed')
    expect(store.options[0].price).toBe(10_000)
  })
})
