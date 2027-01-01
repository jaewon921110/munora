import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { EntryInput, LedgerEntry, Vendor, VendorInput } from '../lib/ledger'
import { ERROR_MESSAGES, NETWORK_ERROR, UI } from '../messages'

type Result = { data: unknown; error: unknown }
type Args = Record<string, unknown>

const h = vi.hoisted(() => ({ rpc: vi.fn() }))

vi.mock('../lib/supabase', () => ({ supabase: { auth: {}, rpc: h.rpc, from: vi.fn() } }))

import { useLedger } from './ledger'
import { useSession, type SessionMembership } from './session'

const ok = (data: unknown): Result => ({ data, error: null })
const fail = (message: string): Result => ({ data: null, error: { code: 'P0001', message } })
const offline = (): Result => ({ data: null, error: { message: 'TypeError: fetch failed' } })
const calls = (name: string): Args[] => h.rpc.mock.calls.filter((c) => c[0] === name).map((c) => c[1] as Args)
const ids = (name: string) => calls(name).map((a) => a.p_id)

const vendor = (id: string, over: Partial<Vendor> = {}): Vendor => ({
  id, name: `거래처 ${id}`, kind: 'supplier', memo: '', active: true, version: 1, payable: 0, receivable: 0,
  bizNo: '', ownerName: '', phone: '', email: '', address: '', ...over,
})
const INPUT: EntryInput = { date: '2026-12-23', kind: 'purchase', amount: 1000, memo: '유리' }
const VENDOR: VendorInput = { name: '가자재', kind: 'supplier', memo: '', active: true, bizNo: '', ownerName: '', phone: '', email: '', address: '' }

// 서버 흉내: 저장된 것들. 각 시험이 add·save 응답을 바꾼다
let rows: Record<string, LedgerEntry[]> = {}
let list: Vendor[] = []
let onAdd: (a: Args) => Result
let onSave: (a: Args) => Result
let listResult: () => Result
let ledgerResult: (vendorId: string) => Result

function commit(a: Args): void {
  const vendorId = String(a.p_vendor)
  rows[vendorId] = [
    ...(rows[vendorId] ?? []),
    {
      id: String(a.p_id), date: String(a.p_date), kind: a.p_kind as LedgerEntry['kind'], amount: Number(a.p_amount),
      memo: String(a.p_memo), createdByName: '', voidedAt: null,
    },
  ]
}

function signIn(userId = 'u1') {
  const session = useSession()
  session.user = { id: userId, email: `${userId}@example.com` }
  session.membership = { tenantId: 't1' } as SessionMembership
}

beforeEach(() => {
  setActivePinia(createPinia())
  rows = {}
  list = []
  onAdd = (a) => (commit(a), ok(a.p_id))
  onSave = (a) => ok(a.p_id)
  listResult = () => ok(list)
  ledgerResult = (id) => ok({ today: '2026-12-23', vendor: vendor(id), entries: rows[id] ?? [], closedMonths: [] })
  h.rpc.mockReset()
  h.rpc.mockImplementation(async (name: string, a: Args) => {
    if (name === 'ledger_add') return onAdd(a)
    if (name === 'vendor_save') return onSave(a)
    if (name === 'vendor_list') return listResult()
    if (name === 'ledger_list') return ledgerResult(String(a.p_vendor))
    return ok(null)
  })
  signIn()
})

describe('원장 스토어: 중복 기록 방지', () => {
  it('응답을 잃고 금액을 고쳐 다시 보내도 같은 id를 쓴다', async () => {
    const store = useLedger()
    await store.loadDetail('A')
    onAdd = () => offline()
    expect(await store.addEntry('A', INPUT)).toBe(false)
    expect(store.error).toBe(NETWORK_ERROR)
    onAdd = (a) => (commit(a), ok(a.p_id))
    expect(await store.addEntry('A', { ...INPUT, amount: 2000 })).toBe(true)
    expect(ids('ledger_add')[1]).toBe(ids('ledger_add')[0])
  })

  it('conflict를 받으면 다시 불러오고 알린 뒤 새 id를 쓴다', async () => {
    const store = useLedger()
    await store.loadDetail('A')
    onAdd = () => fail('conflict')
    expect(await store.addEntry('A', INPUT)).toBe(false)
    expect(calls('ledger_list')).toHaveLength(2)
    expect(store.error).toBe(UI.ledger.alreadySaved)
    await store.addEntry('A', INPUT)
    expect(ids('ledger_add')[1]).not.toBe(ids('ledger_add')[0])
  })

  it('성공한 뒤의 기록은 새 id', async () => {
    const store = useLedger()
    await store.loadDetail('A')
    await store.addEntry('A', INPUT)
    await store.addEntry('A', INPUT)
    expect(ids('ledger_add')[1]).not.toBe(ids('ledger_add')[0])
    expect(store.detail?.entries).toHaveLength(2)
  })

  it('대기 id는 거래처마다 따로이고 다른 화면에 갔다 와도 남는다', async () => {
    const store = useLedger()
    await store.loadDetail('A')
    onAdd = () => offline()
    await store.addEntry('A', INPUT)
    onAdd = (a) => (commit(a), ok(a.p_id))
    await store.loadDetail('B')
    await store.addEntry('B', INPUT)
    await store.loadDetail('A')
    await store.addEntry('A', INPUT)
    const [first, other, retry] = ids('ledger_add')
    expect(other).not.toBe(first)
    expect(retry).toBe(first)
  })

  it('응답을 잃었지만 다시 읽은 원장에 그 줄이 있으면 성공', async () => {
    const store = useLedger()
    await store.loadDetail('A')
    // 서버는 메모를 다듬어 저장한다
    onAdd = (a) => (commit({ ...a, p_memo: String(a.p_memo).trim() }), offline())
    expect(await store.addEntry('A', { ...INPUT, memo: '  유리 ' })).toBe(true)
    expect(store.error).toBe('')
    await store.addEntry('A', INPUT)
    expect(ids('ledger_add')[1]).not.toBe(ids('ledger_add')[0])
  })

  it('다시 읽은 줄의 내용이 다르면 실패로 알린다', async () => {
    const store = useLedger()
    await store.loadDetail('A')
    onAdd = (a) => (commit({ ...a, p_amount: 1 }), offline())
    expect(await store.addEntry('A', INPUT)).toBe(false)
    expect(store.error).toBe(UI.ledger.alreadySaved)
  })

  it('다시 읽기도 실패하고 나중에 그 줄이 보이면 대기 id를 버린다', async () => {
    const store = useLedger()
    await store.loadDetail('A')
    onAdd = (a) => (commit(a), offline())
    const reread = ledgerResult
    ledgerResult = () => offline()
    expect(await store.addEntry('A', INPUT)).toBe(false)
    ledgerResult = reread
    await store.loadDetail('A')
    onAdd = (a) => (commit(a), ok(a.p_id))
    await store.addEntry('A', INPUT)
    expect(ids('ledger_add')[1]).not.toBe(ids('ledger_add')[0])
  })
})

describe('원장 스토어: 뒤늦게 보인 기록', () => {
  async function lostAdd() {
    const store = useLedger()
    await store.loadDetail('A')
    onAdd = (a) => (commit(a), offline())
    const reread = ledgerResult
    ledgerResult = () => offline()
    await store.addEntry('A', INPUT)
    ledgerResult = reread
    return store
  }

  it('양식이 떠 있는 동안 다른 읽기가 대기 id를 버리면 그 줄을 알린다', async () => {
    const store = await lostAdd()
    expect(store.landed).toBeNull()
    await store.loadDetail('A')
    expect(store.landed).toMatchObject({ id: ids('ledger_add')[0], amount: 1000 })
  })

  it('취소 뒤의 다시 읽기에서 보여도 알린다', async () => {
    const store = await lostAdd()
    await store.voidEntry('A', 'other')
    expect(store.landed?.id).toBe(ids('ledger_add')[0])
  })

  it('추가 자신의 다시 읽기는 알리지 않는다', async () => {
    const store = useLedger()
    await store.loadDetail('A')
    onAdd = (a) => (commit(a), offline())
    expect(await store.addEntry('A', INPUT)).toBe(true)
    expect(store.landed).toBeNull()
  })

  it('다른 거래처를 열거나 계정이 바뀌면 비운다', async () => {
    const store = await lostAdd()
    await store.loadDetail('A')
    await store.loadDetail('B')
    expect(store.landed).toBeNull()
    const again = await lostAdd()
    await again.loadDetail('A')
    signIn('u2')
    expect(again.landed).toBeNull()
  })
})

describe('원장 스토어: 거래처 저장', () => {
  it('수정 충돌은 닫고 다시 열라고 알린다', async () => {
    const store = useLedger()
    await store.loadDetail('A')
    onSave = () => fail('conflict')
    expect(await store.saveVendor(VENDOR, vendor('A'))).toBeNull()
    expect(store.error).toBe(UI.ledger.vendorConflict)
  })

  it('만들기 재시도는 같은 id, 수정은 받은 id와 version', async () => {
    const store = useLedger()
    await store.loadVendors()
    onSave = () => offline()
    expect(await store.saveVendor(VENDOR, null)).toBeNull()
    onSave = (a) => ok(a.p_id)
    const id = await store.saveVendor(VENDOR, null)
    expect(id).toBe(ids('vendor_save')[0])
    expect(calls('vendor_save')[0]?.p_version).toBeNull()

    await store.loadDetail('A')
    await store.saveVendor(VENDOR, vendor('A', { version: 3 }))
    expect(calls('vendor_save')[2]).toMatchObject({ p_id: 'A', p_version: 3, p_name: '가자재', p_active: true })
  })

  it('만들기 응답을 잃었지만 목록에 있으면 성공하고 대기 id를 버린다', async () => {
    const store = useLedger()
    await store.loadVendors()
    onSave = (a) => {
      list = [vendor(String(a.p_id), { name: '가자재' })]
      return offline()
    }
    expect(await store.saveVendor(VENDOR, null)).toBe(ids('vendor_save')[0])
    onSave = (a) => ok(a.p_id)
    await store.saveVendor({ ...VENDOR, name: '둘째' }, null)
    expect(ids('vendor_save')[1]).not.toBe(ids('vendor_save')[0])
  })

  it('만들기 conflict는 앞서 저장된 거래처를 알리고 새 id를 쓴다', async () => {
    const store = useLedger()
    await store.loadVendors()
    onSave = () => fail('conflict')
    await store.saveVendor(VENDOR, null)
    expect(store.error).toBe(UI.ledger.vendorAlreadySaved)
    await store.saveVendor(VENDOR, null)
    expect(ids('vendor_save')[1]).not.toBe(ids('vendor_save')[0])
  })
})

describe('원장 스토어: 상태', () => {
  it('취소는 그 기록 id를 보내고 다시 읽는다', async () => {
    const store = useLedger()
    await store.loadDetail('A')
    expect(await store.voidEntry('A', 'e1')).toBe(true)
    expect(calls('ledger_void')).toEqual([{ p_id: 'e1' }])
    expect(calls('ledger_list')).toHaveLength(2)
  })

  it('저장 중에는 다시 보내지 않는다', async () => {
    const store = useLedger()
    await store.loadDetail('A')
    const first = store.addEntry('A', INPUT)
    expect(await store.addEntry('A', INPUT)).toBe(false)
    await first
    expect(calls('ledger_add')).toHaveLength(1)
  })

  it('읽기 실패는 loadError에만, 쓰기 실패는 error에만', async () => {
    const store = useLedger()
    listResult = () => fail('forbidden')
    await store.loadVendors()
    expect([store.loadError, store.error]).toEqual([ERROR_MESSAGES.forbidden, ''])
    listResult = () => ok(list)
    await store.loadVendors()
    await store.loadDetail('A')
    onAdd = () => fail('vendor_inactive')
    await store.addEntry('A', INPUT)
    expect([store.loadError, store.error]).toEqual(['', ERROR_MESSAGES.vendor_inactive])
  })

  it('다른 거래처를 열면 앞 원장을 먼저 비운다', async () => {
    const store = useLedger()
    await store.loadDetail('A')
    const pending = store.loadDetail('B')
    expect(store.detail).toBeNull()
    await pending
    expect(store.detail?.vendor.id).toBe('B')
  })

  it('사용자가 바뀌면 비우고 늦게 온 응답을 버리며 대기 id도 지운다', async () => {
    const store = useLedger()
    await store.loadVendors()
    await store.loadDetail('A')
    onAdd = () => offline()
    await store.addEntry('A', INPUT)
    let answer: (value: Result) => void = () => {}
    h.rpc.mockImplementationOnce(() => new Promise<Result>((resolve) => { answer = resolve }))
    const pending = store.loadVendors()
    signIn('u2')
    answer(ok([vendor('A')]))
    await pending
    expect([store.vendors, store.detail, store.error, store.loading]).toEqual([null, null, '', false])
    await store.loadDetail('A')
    await store.addEntry('A', INPUT)
    expect(ids('ledger_add')[1]).not.toBe(ids('ledger_add')[0])
  })
})
