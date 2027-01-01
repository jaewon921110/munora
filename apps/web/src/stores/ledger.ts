// 거래처 원장 읽기·쓰기. 모두 서버 함수로 하고, 권한과 상태 검사는 서버가 한다.
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { reportNetwork } from '../lib/connection'
import { VENDOR_INFO, type EntryInput, type LedgerEntry, type Vendor, type VendorInput, type VendorLedger } from '../lib/ledger'
import { supabase } from '../lib/supabase'
import { messageFor, UI } from '../messages'
import { useSession } from './session'

const sameEntry = (e: LedgerEntry, v: EntryInput): boolean =>
  e.voidedAt === null && e.date === v.date && e.kind === v.kind && e.amount === v.amount && e.memo === v.memo.trim()
const sameVendor = (a: Vendor, v: VendorInput): boolean =>
  a.name === v.name.trim() && a.kind === v.kind && a.memo === v.memo.trim() && VENDOR_INFO.every((k) => a[k] === v[k].trim())

export const useLedger = defineStore('ledger', () => {
  const session = useSession()
  const vendors = ref<Vendor[] | null>(null)
  const detail = ref<VendorLedger | null>(null)
  const loading = ref(false)
  const saving = ref(false)
  // error는 마지막 쓰기의 오류, loadError는 읽기의 오류(쓰기 실패를 읽기 실패로 보이지 않게)
  const error = ref('')
  const loadError = ref('')
  // 추가에 실패한 뒤 다른 읽기(다시 시도·취소·수정)에서 뒤늦게 보인 줄. 채워 둔 양식이 다시 보내지 않게 알린다.
  const landed = ref<LedgerEntry | null>(null)

  // 새 기록·새 거래처의 id. 응답을 잃어도 다시 보낼 때 같은 id를 써서 두 번 쓰이지 않게 한다.
  // 서버에서 읽은 내용에 그 id가 보이면 버린다(남아 있으면 다음 기록을 삼킨다).
  const pendingEntry = new Map<string, string>()
  let pendingVendor: string | null = null
  // 읽기 순번과 계정 순번. 늦게 온 이전 응답과, 사용자·업체가 바뀌기 전의 응답을 버린다.
  let seq = 0
  let epoch = 0
  // 지금 화면: 거래처 id, 목록이면 null
  let shown: string | null = null

  function reset(): void {
    seq += 1
    epoch += 1
    shown = null
    pendingEntry.clear()
    pendingVendor = null
    vendors.value = null
    detail.value = null
    loading.value = false
    saving.value = false
    error.value = ''
    loadError.value = ''
    landed.value = null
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

  async function readVendors(): Promise<void> {
    const mine = ++seq
    loading.value = true
    const res = await supabase.rpc('vendor_list')
    if (mine !== seq) return
    loading.value = false
    reportNetwork(res.error)
    loadError.value = res.error ? messageFor(res.error) : ''
    if (res.error) return
    vendors.value = (res.data ?? []) as Vendor[]
    if (vendors.value.some((v) => v.id === pendingVendor)) pendingVendor = null
  }

  // own은 addEntry 자신의 다시 읽기: 결과를 addEntry가 돌려주므로 따로 알리지 않는다
  async function readDetail(vendorId: string, own = false): Promise<void> {
    const mine = ++seq
    loading.value = true
    const res = await supabase.rpc('ledger_list', { p_vendor: vendorId })
    if (mine !== seq) return
    loading.value = false
    reportNetwork(res.error)
    loadError.value = res.error ? messageFor(res.error) : ''
    if (res.error) return
    const data = res.data as VendorLedger
    detail.value = data
    const row = data.entries.find((e) => e.id === pendingEntry.get(vendorId))
    if (!row) return
    pendingEntry.delete(vendorId)
    if (!own) landed.value = row
  }

  async function loadVendors(): Promise<void> {
    shown = null
    landed.value = null
    error.value = ''
    await readVendors()
  }

  async function loadDetail(vendorId: string): Promise<void> {
    if (detail.value?.vendor.id !== vendorId) {
      detail.value = null
      landed.value = null
    }
    shown = vendorId
    error.value = ''
    await readDetail(vendorId)
  }

  // 쓰고 나서 성공·실패와 상관없이 다시 읽는다. 그사이 화면이 바뀌었으면 읽지 않고 오류도 남기지 않는다.
  // 돌려주는 값이 null이면 계정이 바뀌어 결과를 버려야 한다.
  async function write(name: string, args: Record<string, unknown>, reread: () => Promise<void>, done: () => void) {
    const mine = epoch
    const screen = shown
    saving.value = true
    error.value = ''
    const res = await supabase.rpc(name, args)
    if (mine !== epoch) return null
    reportNetwork(res.error)
    if (!res.error) done()
    if (screen === shown) await reread()
    if (mine !== epoch) return null
    saving.value = false
    return { error: res.error, here: screen === shown }
  }

  async function saveVendor(input: VendorInput, current: Vendor | null): Promise<string | null> {
    if (saving.value) return null
    const id = current?.id ?? (pendingVendor ??= crypto.randomUUID())
    const res = await write(
      'vendor_save',
      {
        p_id: id,
        p_version: current?.version ?? null,
        p_name: input.name,
        p_kind: input.kind,
        p_memo: input.memo,
        p_active: input.active,
        p_info: Object.fromEntries(VENDOR_INFO.map((k) => [k, input[k]])),
      },
      () => (current ? readDetail(current.id) : readVendors()),
      () => {
        if (!current) pendingVendor = null
      },
    )
    if (res === null) return null
    if (!res.error) return id
    let message = messageFor(res.error)
    if (!current) {
      // 응답만 잃었을 수 있다
      const row = vendors.value?.find((v) => v.id === id)
      if (row && sameVendor(row, input)) return id
      if (row || res.error.message === 'conflict') {
        pendingVendor = null
        message = UI.ledger.vendorAlreadySaved
      }
    } else if (res.error.message === 'conflict') {
      message = UI.ledger.vendorConflict
    }
    if (res.here) error.value = message
    return null
  }

  async function addEntry(vendorId: string, input: EntryInput): Promise<boolean> {
    if (saving.value) return false
    const id = pendingEntry.get(vendorId) ?? crypto.randomUUID()
    pendingEntry.set(vendorId, id)
    const res = await write(
      'ledger_add',
      {
        p_id: id,
        p_vendor: vendorId,
        p_date: input.date,
        p_kind: input.kind,
        p_amount: input.amount,
        p_memo: input.memo,
      },
      () => readDetail(vendorId, true),
      () => pendingEntry.delete(vendorId),
    )
    if (res === null) return false
    if (!res.error) return true
    // 응답만 잃었을 수 있다
    const row = detail.value?.entries.find((e) => e.id === id)
    if (row && sameEntry(row, input)) return true
    let message = messageFor(res.error)
    if (row || res.error.message === 'conflict') {
      pendingEntry.delete(vendorId)
      message = UI.ledger.alreadySaved
    }
    if (res.here) error.value = message
    return false
  }

  async function voidEntry(vendorId: string, entryId: string): Promise<boolean> {
    if (saving.value) return false
    const res = await write('ledger_void', { p_id: entryId }, () => readDetail(vendorId), () => {})
    if (res === null) return false
    if (res.error && res.here) error.value = messageFor(res.error)
    return !res.error
  }

  return { vendors, detail, loading, saving, error, loadError, landed, loadVendors, loadDetail, saveVendor, addEntry, voidEntry }
})
