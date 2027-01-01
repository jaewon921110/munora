import type { PriceList, QuoteInput } from '@munora/pricing'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { ask } from '../lib/ask'
import { isNavigatorOffline, isNetworkError, offline, reportNetwork, within } from '../lib/connection'
import { consultAbility } from '../lib/consultAbility'
import type { Draft, DraftData } from '../lib/draftBackend'
import { changedDoors, emptyInput, followDoors, fitDoor, quoteView, stripCost, toInput, type Costs, type ItemCosts } from '../lib/quote'
import { COST_EMBED, QUOTE_COLS, type CostRow, type QuoteDbRow, type VersionRpc } from '../lib/quoteRows'
import { supabase } from '../lib/supabase'
import { ERROR_MESSAGES, messageFor, UI } from '../messages'
import { CONSULT_COLS, toConsult, type Consult, type ConsultRow } from './consults'
import { useDrafts, type DraftMark } from './drafts'
import { useOfflineCache, type QuoteSource } from './offlineCache'
import { usePhotoUploads } from './photoUploads'
import { useSession } from './session'

export type SaveState = 'saved' | 'dirty' | 'saving' | 'error' | 'conflict'

// 견적안 머리 정보. quote ref가 이 모양을 그대로 보인다(version은 저장할 때마다 바뀐다).
export interface QuoteHead {
  id: string
  quoteNo: string
  consultId: string
  status: string
  version: number
  priceListVersionId: string
}

// 편집 중인 견적 한 건. 다른 견적을 열면 새로 만들고, 이전 것은 대기열에 남은 저장만 끝낸다.
// 저장 작업은 이 객체와 그 안의 id·version을 붙잡고 가므로, 견적을 바꿔도 다른 견적에 쓰지 않는다.
interface Rec {
  head: QuoteHead
  // 예전 화면이 남긴 초안에서 온 값이면 그 화면의 번호. 저장이 한 번 되거나 사용자가 덮어쓰기를 고를 때까지 유지한다(0043, 0050)
  legacy?: 1 | 2
  doc: PriceList
  input: QuoteInput
  costs: Costs
  // 마지막으로 저장된(또는 읽은) 입력과 직접 입력 항목, 원가. 바뀐 것만 보낸다.
  savedJson: string
  savedCustom: string
  savedCosts: Costs
  // 청구 줄의 원가(항목별)와 마지막으로 저장한(또는 읽은) 값. costs·savedCosts의 청구 줄 칸은 화면용 값이다.
  items: ItemCosts
  savedItems: ItemCosts
  conflict: boolean
  // 이 기록이 기기에 초안을 남겼거나 초안에서 왔다. 그런 기록만 초안을 지운다(다른 탭의 초안을 지우지 않게).
  drafted: boolean
  // 이 기록이 마지막으로 남긴(또는 이어받은) 초안의 번호
  mark: DraftMark
  // 상담이 완료·종료돼 서버가 거부했다. 초안에 막힘으로 남긴다.
  locked?: boolean
}
// 저장에는 가격표 문서가 필요 없다(초안만으로도 올린다)
type SaveRec = Omit<Rec, 'doc'>

// 편집 뒤 이 시간 동안 추가 편집이 없으면 저장한다.
const SAVE_DELAY_MS = 1000

// 원가 배열을 직접 입력 줄 수에 맞춘다. 짝이 어긋나 다른 줄에 원가가 붙지 않게 하고, 빈 칸은 null.
function fitCosts(c: Costs, n: number): Costs {
  return Array.from({ length: n }, (_, i) => c[i] ?? null)
}

function nulls(n: number): Costs {
  return Array.from({ length: n }, () => null)
}

// 견적 입력을 쓸 때 보내는 표시. 2는 열림 방향을 아는 값이라는 뜻이고, 아니면 DB가 방향이 있는 견적의 저장을 거절한다(0043)
const writerHeader = (rec: { legacy?: 1 | 2 }) => ['x-munora-quote', String(rec.legacy ?? 3)] as const

const legacyOf = (d: { writer?: 2 | 3 }) => (d.writer === 3 ? undefined : (d.writer ?? 1))

function isConsultShut(e: unknown): boolean {
  const message = (e as { message?: unknown } | null)?.message
  return message === 'consult_done' || message === 'consult_closed'
}

function sameCosts(a: Costs, b: Costs): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

// 키 순서와 상관없이 같은 값이면 같은 문자열이 되는 모양(jsonb는 키 순서를 보존하지 않는다)
// 원가 배열(화면)과 저장 모양 사이. 청구 줄의 원가는 항목별 칸에 있고 줄 배열의 그 자리는 null이다(0050).
function plainCosts(custom: QuoteInput['custom'], costs: Costs): Costs {
  return custom.map((l, i) => (l.item === undefined ? (costs[i] ?? null) : null))
}

function showCosts(custom: QuoteInput['custom'], costs: Costs, items: ItemCosts): Costs {
  return custom.map((l, i) => (l.item === undefined ? (costs[i] ?? null) : (items[l.item] ?? null)))
}

// 마지막으로 읽은 값에서 달라진 항목
function changedItems(items: ItemCosts, saved: ItemCosts): ItemCosts {
  return Object.fromEntries(Object.keys(items).filter((k) => (items[k] ?? null) !== (saved[k] ?? null)).map((k) => [k, items[k]]))
}

// 일반 줄이 바뀌면 DB가 그 원가를 지운다(0016). 청구 줄만 바뀌면 일반 줄 원가는 줄을 따라간다(0050). 지워지면 null.
function carryCosts(prev: QuoteInput['custom'], costs: Costs, next: QuoteInput['custom']): Costs | null {
  const plain = (c: QuoteInput['custom']) => canon(c.filter((l) => l.item === undefined))
  if (plain(prev) !== plain(next)) return null
  const rest = fitCosts(costs, prev.length).filter((_, i) => prev[i].item === undefined)
  let n = 0
  return next.map((l) => (l.item === undefined ? rest[n++] : null))
}

function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>
    const keys = Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canon(o[k])}`).join(',')}}`
  }
  return JSON.stringify(v) ?? 'null'
}

// 대기열 안의 요청은 8초에 끊긴 것으로 보고 요청도 취소한다. 매달린 요청이 뒤의 저장을 막거나,
// 늦게 도착해 새 값을 덮지 않게(서버가 이미 받은 요청까지 되돌리지는 못한다).
function bounded<T>(run: (signal: AbortSignal) => PromiseLike<T>): Promise<T> {
  const c = new AbortController()
  return within(run(c.signal)).catch((e: unknown) => {
    c.abort()
    throw e
  })
}

// 서버에 지금 저장된 버전과 입력(원가 제외, 같은 모양으로 맞춤)
async function readStored(
  quoteId: string,
): Promise<{ version: number; status: string; input: QuoteInput; priceListVersionId: string } | null> {
  const res = await bounded((s) =>
    supabase.from('quotes').select('version, status, input, price_list_version_id').eq('id', quoteId).abortSignal(s).maybeSingle(),
  )
  if (res.error) throw res.error
  const row = res.data as { version: number; status: string; input: unknown; price_list_version_id: string } | null
  return row === null
    ? null
    : {
        version: row.version,
        status: row.status,
        input: stripCost(toInput(row.input)),
        priceListVersionId: row.price_list_version_id,
      }
}

async function readCosts(quoteId: string): Promise<{ custom: Costs; items: ItemCosts }> {
  const res = await bounded((s) => supabase.from('quote_costs').select('custom, items').eq('quote_id', quoteId).abortSignal(s).maybeSingle())
  if (res.error) throw res.error
  const row = res.data as { custom: Costs; items?: ItemCosts } | null
  return { custom: row?.custom ?? [], items: row?.items ?? {} }
}

// 0행 뒤 확인: 서버의 입력과 가격표가 우리가 보내려던 것과 같으면 우리 쓰기가 먼저 된 것이므로 그 버전을 돌려준다. 아니면 null(충돌).
async function matchStored(quoteId: string, snap: QuoteInput, priceListVersionId: string): Promise<number | null> {
  const stored = await readStored(quoteId)
  if (stored === null || stored.priceListVersionId !== priceListVersionId) return null
  return canon(stored.input) === canon(snap) ? stored.version : null
}

function notFound(): Error {
  return Object.assign(new Error('not_found'), { code: 'not_found' })
}

// 원가를 쓴다. 견적안 버전과 원가가 읽은 값 그대로일 때만 서버가 한 번에 쓴다. 아니면 'changed'.
async function writeCosts(
  quoteId: string,
  version: number,
  expected: Costs,
  custom: Costs,
  expectedItems: ItemCosts,
  items: ItemCosts,
): Promise<'written' | 'changed'> {
  const args = { p_quote: quoteId, p_version: version, p_expected: expected, p_custom: custom, p_expected_items: expectedItems, p_items: items }
  const res = await bounded((s) => supabase.rpc('quote_costs_save', args).abortSignal(s))
  if (res.error?.message === 'conflict') return 'changed'
  if (res.error) throw res.error
  return 'written'
}

export const useQuoteEditor = defineStore('quoteEditor', () => {
  const session = useSession()
  const drafts = useDrafts()
  const cache = useOfflineCache()
  // 저장이 아직 끝나지 않은 기록. 같은 견적을 다시 열면 새로 만들지 않고 이것을 이어 쓴다
  // (앞 저장을 기다리지 않고 열 때, 늦게 끝난 옛 기록이 새 초안을 덮지 않게).
  const saving = new Map<string, { rec: Rec; n: number }>()
  // 화면 견적의 마지막 편집이 기기에 남았다(또는 남길 것이 없다)
  const draftSafe = ref(true)
  // 화면 견적의 초안을 읽지 못했다: 올리지 못한 수정이 화면에 빠졌을 수 있다
  const draftUnread = ref(false)
  // 화면 견적이 충돌일 때 그 종류. 'locked'는 서명·승인 중이라 올릴 수 없다.
  const conflictKind = ref<null | 'conflict' | 'locked'>(null)
  // 서버 가격표가 바뀌어 '내 것으로 덮어쓰기'를 낼 수 없다
  const priceMoved = ref(false)
  const canKeepMine = computed(() => conflictKind.value === 'conflict' && !priceMoved.value)
  // 화면 견적의 편집 순번. 늦게 끝난 초안 쓰기가 draftSafe를 켜지 않게 한다.
  let edits = 0
  // 올리기와 겹치지 않게 지금 읽는 중인 견적을 기억한다
  let loadingId: string | null = null
  let syncing: Promise<void> | null = null
  // 열어 둔 견적의 Web Lock을 푼다
  let release: (() => void) | null = null
  const quote = ref<QuoteHead | null>(null)
  const consult = ref<Consult | null>(null)
  const doc = ref<PriceList | null>(null)
  const input = ref<QuoteInput>(emptyInput())
  const costs = ref<Costs>([])
  const state = ref<SaveState>('saved')
  const savedAt = ref<Date | null>(null)
  const loading = ref(false)
  // 가격표를 바꾸는 중이면 참이다. 이때는 편집을 받지 않는다(화면은 입력을 잠근다).
  const repricing = ref(false)
  const error = ref('')
  // 지금 가격표의 버전 번호. 견적안이 쓰는 버전과 다르면 더 새 가격표가 있다.
  const latestVersionId = ref<string | null>(null)

  // 지금 화면에 보이는 견적. null이면 열린 견적이 없다.
  let active: Rec | null = null
  // 사용자나 업체가 바뀔 때마다 올라간다. 바뀌기 전에 예약된 저장과 읽기는 쓰거나 상태를 건드리지 못한다.
  let epoch = 0
  // 가장 최근에 시작한 load만 화면을 바꾼다.
  let loadSeq = 0
  let timer: ReturnType<typeof setTimeout> | null = null
  // 저장·재가격·재견적과 같은 한 줄 대기열(쓰기 순서와 버전을 지킨다)
  let queue: Promise<void> = Promise.resolve()
  // 마지막으로 본 업체. 일시적인 undefined는 업체 변경이 아니므로 무시한다.
  let tenantSeen: string | null = session.membership?.tenantId ?? null

  // 고정 견적안이 초안이고, 상담 쓰기 범위 안이고, 열린 상담일 때만 고칠 수 있다. 진짜 차단은 서버다.
  const readonly = computed(() => {
    const q = quote.value
    const c = consult.value
    const me = session.membership
    const u = session.user
    if (q === null || c === null || me === null || u === null) return true
    if (q.status !== 'draft') return true
    return !consultAbility(c, { userId: u.id, can: me.can, suspended: me.suspended }).newQuote
  })

  const view = computed(() => (doc.value === null ? null : quoteView(doc.value, input.value, costs.value)))

  const newerPriceList = computed(
    () => latestVersionId.value !== null && quote.value !== null && latestVersionId.value !== quote.value.priceListVersionId,
  )

  function canCost(): boolean {
    return session.membership?.can.cost === true
  }

  function clearTimer(): void {
    if (timer !== null) clearTimeout(timer)
    timer = null
  }

  // 화면에 보이는 견적을 비운다(대기 중인 저장은 그대로 대기열에서 끝난다)
  function clearView(): void {
    active = null
    quote.value = null
    consult.value = null
    doc.value = null
    input.value = emptyInput()
    costs.value = []
    state.value = 'saved'
    savedAt.value = null
    latestVersionId.value = null
    draftSafe.value = true
    draftUnread.value = false
    conflictKind.value = null
    priceMoved.value = false
  }

  function reset(): void {
    epoch += 1
    loadSeq += 1
    saving.clear()
    drafts.forget()
    loadingId = null
    syncing = null
    hold(null)
    clearTimer()
    clearView()
    loading.value = false
    repricing.value = false
    error.value = ''
  }

  // 원가 권한이 없어지면 메모리와 기기에 남은 원가를 버린다(계정·업체는 그대로라 reset이 돌지 않는다)
  watch(
    () => session.membership?.can.cost,
    (can) => {
      if (can !== false) return
      for (const rec of [active, ...[...saving.values()].map((s) => s.rec)]) {
        if (rec === null) continue
        rec.costs = nulls(rec.input.custom.length)
        rec.savedCosts = nulls((JSON.parse(rec.savedCustom) as unknown[]).length)
        rec.items = {}
        rec.savedItems = {}
      }
      // 기기의 초안은 끊긴 상태에서도 바로 지운다
      void scrubDrafts()
      if (active === null) return
      costs.value = active.costs
      if (active.drafted) void persist(active)
    },
    // immediate: 앱이 저장소를 기다리는 동안 이미 읽은 권한 회수도 처리한다
    { flush: 'sync', immediate: true },
  )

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

  // 견적안 머리 정보를 바꾸고, 지금 화면의 견적이면 화면에도 보인다
  function patchHead(rec: SaveRec, p: Partial<QuoteHead>): void {
    rec.head = { ...rec.head, ...p }
    if (active === rec) quote.value = rec.head
  }

  // 원가를 바꾸고, 지금 화면의 견적이면 화면의 배열도 맞춘다
  function setCosts(rec: SaveRec, next: Costs): void {
    rec.costs = next
    if (active === rec) costs.value = next
  }

  function markConflict(rec: SaveRec): void {
    if (rec.conflict) return
    rec.conflict = true
    if (active === rec) {
      state.value = 'conflict'
      error.value = ERROR_MESSAGES.conflict
      conflictKind.value = 'conflict'
    }
    if (rec.drafted) void persist(rec)
  }

  function draftOf(rec: SaveRec): DraftData | null {
    const userId = session.user?.id
    const tenantId = session.membership?.tenantId
    if (userId === undefined || tenantId === undefined) return null
    const cost = canCost()
    return {
      userId,
      tenantId,
      head: rec.head,
      input: rec.input,
      costs: cost ? rec.costs : [],
      savedJson: rec.savedJson,
      savedCustom: rec.savedCustom,
      savedCosts: cost ? rec.savedCosts : [],
      ...(cost ? { items: rec.items, savedItems: rec.savedItems } : {}),
      blocked: rec.locked ? 'locked' : rec.conflict ? 'conflict' : null,
      ...(rec.legacy === 1 ? {} : { writer: rec.legacy ?? (3 as const) }),
    }
  }

  // 지금 값을 기기에 남긴다. 다른 탭이 먼저 쓴 줄이면 덮지 않고 충돌로 본다.
  async function persist(rec: SaveRec): Promise<void> {
    const data = draftOf(rec)
    if (data === null) return
    rec.drafted = true
    const mark = active === rec ? ++edits : 0
    if (active === rec) draftSafe.value = false
    const res = await drafts.put(data, rec.mark)
    if (res === 'stale') markConflict(rec)
    else if (res === 'ok' && active === rec && mark === edits) draftSafe.value = true
  }

  // 올릴 것이 없어졌다. 검사와 이 호출 사이에 await를 두지 않는다(그 사이 편집의 초안을 지우지 않게).
  function drop(rec: SaveRec): void {
    const userId = session.user?.id
    if (!rec.drafted || userId === undefined) return
    rec.drafted = false
    if (active === rec) {
      edits += 1
      draftSafe.value = true
    }
    void drafts.removeIfUnchanged(userId, rec.head.id, rec.mark)
  }

  function remember(rec: SaveRec): void {
    cache.putQuote(rec.head, JSON.parse(rec.savedJson) as QuoteInput, rec.savedCosts, rec.savedItems)
  }

  // 견적 한 건을 저장한다. 대기열 안에서만 부른다. 실패·충돌은 상태에 남기고 false를 돌려주며, 던지지 않는다.
  // 저장 중 바뀐 값이 있으면 이어서 다시 저장한다.
  async function saveRec(rec: SaveRec, mine: number): Promise<boolean> {
    let wrote = false
    try {
      for (;;) {
        if (mine !== epoch || rec.conflict) return false
        const snap = stripCost(rec.input)
        const json = JSON.stringify(snap)
        const custom = JSON.stringify(snap.custom)
        setCosts(rec, fitCosts(rec.costs, snap.custom.length))
        const inputDirty = json !== rec.savedJson
        // 서버(jsonb)는 키 순서를 바꿔 돌려주므로 문자열이 아니라 내용으로 비교한다
        const carried = carryCosts(JSON.parse(rec.savedCustom), rec.savedCosts, snap.custom)
        // 일반 직접 입력이 바뀌면 DB가 일반 줄의 원가를 지운다. 그래서 마지막 저장 원가를 전부 null로 본다.
        const customDirty = carried === null
        const base = carried ?? nulls(snap.custom.length)
        const costsNow = plainCosts(snap.custom, rec.costs)
        const itemsNow = changedItems(rec.items, rec.savedItems)
        const costsDirty = canCost() && (!sameCosts(costsNow, base) || Object.keys(itemsNow).length > 0)
        if (!inputDirty && !costsDirty) {
          drop(rec)
          if (active === rec) {
            state.value = 'saved'
            if (wrote) savedAt.value = new Date()
            error.value = ''
          }
          return true
        }
        if (active === rec) state.value = 'saving'

        if (inputDirty) {
          // 읽은 원가. 있으면 서버가 저장하는 순간에도 그대로인지 확인한다
          let seen: Costs | null = null
          // 직접 입력이 바뀐 저장은 DB가 원가 행을 지운다. 지우기 전에 다른 기기가 원가를 바꿨는지 본다.
          // 전부 null인 것은 응답을 잃은 내 저장이 지운 것일 수 있어 넘어간다.
          if (customDirty && canCost()) {
            const was = JSON.parse(rec.savedCustom) as QuoteInput['custom']
            seen = (await readCosts(rec.head.id)).custom
            const stored = fitCosts(seen, was.length)
            if (mine !== epoch) return false
            if (!sameCosts(stored, nulls(was.length)) && !sameCosts(stored, plainCosts(was, rec.savedCosts)) && !sameCosts(stored, costsNow)) {
              markConflict(rec)
              return false
            }
          }
          if (mine !== epoch) return false
          const expected = seen
          const res = await bounded((s) =>
            expected === null
              ? supabase.from('quotes').update({ input: snap }).eq('id', rec.head.id).eq('version', rec.head.version).select('version').setHeader(...writerHeader(rec)).abortSignal(s)
              : supabase
                  .rpc('quote_input_update', { p_quote: rec.head.id, p_version: rec.head.version, p_input: snap, p_expected_costs: expected })
                  .setHeader(...writerHeader(rec))
                  .abortSignal(s),
          )
          if (res.error?.message === 'conflict') {
            if (mine === epoch) markConflict(rec)
            return false
          }
          if (res.error) throw res.error
          // 쓰는 동안 사용자나 업체가 바뀌었으면 여기서 끝낸다(아래 초안 쓰기가 새 사용자 이름으로 남지 않게)
          if (mine !== epoch) return false
          const rows = (res.data ?? []) as { version: number }[]
          let version: number
          if (rows.length > 0) {
            version = rows[0].version
          } else {
            // 0행: 다른 사람이 고쳤거나, 우리 저장이 서버에는 됐는데 응답이 유실됐을 수 있다.
            // 지금 저장된 내용이 보내려던 내용과 같으면 우리 저장으로 보고 그 버전을 이어 쓴다.
            if (mine !== epoch) return false
            const matched = await matchStored(rec.head.id, snap, rec.head.priceListVersionId)
            if (mine !== epoch) return false
            reportNetwork(null)
            if (matched === null) {
              markConflict(rec)
              return false
            }
            version = matched
          }
          const moved = !customDirty && custom !== rec.savedCustom
          rec.legacy = undefined
          rec.savedJson = json
          rec.savedCustom = custom
          rec.savedCosts = canCost() ? base : nulls(base.length)
          // 줄이 옮겨진 저장: 원가는 버전을 올리지 않으므로 다른 기기의 값을 다시 읽어, 내가 안 고친 줄은 그것을 따른다
          if (moved && canCost()) {
            const read = await readCosts(rec.head.id).catch(() => null)
            if (mine !== epoch) return false
            if (read !== null && canCost() && JSON.stringify(stripCost(rec.input).custom) === custom) {
              const server = fitCosts(read.custom, base.length)
              const now = plainCosts(snap.custom, rec.costs)
              const kept = base.map((v, i) => (now[i] === v ? server[i] : v))
              setCosts(rec, rec.costs.map((v, i) => (snap.custom[i].item === undefined && now[i] === base[i] ? server[i] : v)))
              rec.savedCosts = kept
            }
          }
          patchHead(rec, { version })
          wrote = true
          reportNetwork(null)
          remember(rec)
          void persist(rec)
        }

        if (costsDirty) {
          if (mine !== epoch) return false
          // 원가는 version을 올리지 않으므로, 쓰기 전에 다른 기기가 바꾸지 않았는지 본다.
          // 직접 입력을 방금 바꿨으면 DB가 행을 지웠으니 비어 있어야 한다(base). 내 값과 같으면 응답만 잃은 내 쓰기다.
          const read = await readCosts(rec.head.id)
          const stored = fitCosts(read.custom, snap.custom.length)
          if (mine !== epoch) return false
          if (!sameCosts(stored, base) && !sameCosts(stored, costsNow)) {
            markConflict(rec)
            return false
          }
          // 고친 항목만 보낸다. 서버 값이 이미 내 값이면 응답만 잃은 내 쓰기이므로 그것을 읽은 값으로 친다.
          const expectedItems = Object.fromEntries(
            Object.keys(itemsNow).map((k) => [k, (read.items[k] ?? null) === itemsNow[k] ? itemsNow[k] : (rec.savedItems[k] ?? null)]),
          )
          if (mine !== epoch) return false
          if ((await writeCosts(rec.head.id, rec.head.version, read.custom, costsNow, expectedItems, itemsNow)) === 'changed') {
            if (mine === epoch) markConflict(rec)
            return false
          }
          // 쓰는 동안 권한이 없어졌으면 보낸 원가를 기준값으로 되살리지 않는다
          if (canCost()) {
            rec.savedCosts = costsNow
            rec.savedItems = { ...rec.savedItems, ...itemsNow }
          }
          wrote = true
          reportNetwork(null)
          remember(rec)
        }
      }
    } catch (e) {
      reportNetwork(e)
      // 완료·종료된 상담은 다시 보내도 받지 않는다. 초안은 막힘으로 남기고, 상담이 다시 열리면 견적 화면에서 고른다.
      if (mine === epoch && rec.drafted && isConsultShut(e)) {
        rec.locked = true
        await persist(rec)
      }
      if (active === rec) {
        state.value = 'error'
        error.value = messageFor(e)
      }
      return false
    }
  }

  // 저장 한 건을 대기열 끝에 넣는다. 예약 때의 견적과 epoch를 붙잡는다.
  function enqueueSave(rec: SaveRec): Promise<boolean> {
    const mine = epoch
    if (!('doc' in rec)) return enqueue(() => saveRec(rec, mine))
    const id = rec.head.id
    const held = saving.get(id) ?? { rec: rec as Rec, n: 0 }
    held.n += 1
    saving.set(id, held)
    return enqueue(() => saveRec(rec, mine)).finally(() => {
      held.n -= 1
      if (held.n === 0 && saving.get(id) === held) saving.delete(id)
    })
  }

  function flush(): Promise<boolean> {
    clearTimer()
    const rec = active
    if (rec === null) return Promise.resolve(true)
    return enqueueSave(rec)
  }

  // 편집을 적용하고 잠시 뒤 저장을 예약한다. 읽기 전용·충돌·읽는 중이면 무시한다.
  function change(edit: (input: QuoteInput, costs: Costs) => void): void {
    const rec = active
    if (rec === null || loading.value || repricing.value || readonly.value || rec.conflict) return
    const prev = input.value.custom.map((l) => l.item)
    edit(input.value, costs.value)
    followDoors(input.value)
    const next = fitCosts(costs.value, input.value.custom.length)
    if (canCost()) {
      input.value.custom.forEach(({ item }, i) => {
        if (item === undefined) return
        // 방금 넣은 줄은 항목에 남아 있던 원가를 보이고, 있던 줄은 사용자가 적은 값을 항목에 남긴다
        if (!prev.includes(item) && next[i] === null) next[i] = rec.items[item] ?? null
        else rec.items = { ...rec.items, [item]: next[i] }
      })
    }
    setCosts(rec, next)
    if (state.value !== 'saving') state.value = 'dirty'
    void persist(rec)
    schedule(rec)
  }

  function schedule(rec: SaveRec): void {
    clearTimer()
    timer = setTimeout(() => {
      timer = null
      void enqueueSave(rec)
    }, SAVE_DELAY_MS)
  }

  async function readServer(quoteId: string): Promise<QuoteSource> {
    // 원가는 견적과 한 번에 읽는다. 따로 읽으면 그 사이 줄이 바뀌어 원가가 다른 줄에 붙는다.
    const q = await supabase.from('quotes').select(canCost() ? `${QUOTE_COLS}, ${COST_EMBED}` : QUOTE_COLS).eq('id', quoteId).maybeSingle()
    if (q.error) throw q.error
    const row = q.data as (QuoteDbRow & { quote_costs?: CostRow }) | null
    if (row === null) throw notFound()
    const c = await supabase.from('consults').select(CONSULT_COLS).eq('id', row.consult_id).maybeSingle()
    if (c.error) throw c.error
    if (c.data === null) throw notFound()
    const ver = await supabase.rpc('price_list_version_for_quote', { p_quote_id: quoteId })
    if (ver.error) throw ver.error
    const version = ver.data as VersionRpc | null
    if (version === null) throw notFound()
    const latest = await supabase.rpc('price_list_current')
    if (latest.error) throw latest.error
    const { quote_costs, ...quote } = row
    return { row: quote, consult: c.data as ConsultRow, doc: version.doc, current: latest.data as VersionRpc | null, costs: quote_costs?.custom ?? [], items: quote_costs?.items ?? {} }
  }

  // 서버에서 읽는다. 끊긴 것을 알거나 네트워크 오류면 상담을 열 때 받아 둔 사본을 쓴다.
  async function source(quoteId: string): Promise<{ src: QuoteSource; fresh: boolean }> {
    const copy = cache.quote(quoteId)
    if (copy !== null && (offline.value || isNavigatorOffline())) return { src: copy, fresh: false }
    try {
      const read = readServer(quoteId)
      // 사본이 있으면 매달린 요청을 기다리지 않는다
      const src = await (copy === null ? read : within(read))
      reportNetwork(null)
      return { src, fresh: true }
    } catch (e) {
      reportNetwork(e)
      const again = cache.quote(quoteId)
      if (again === null || !isNetworkError(e)) throw e
      return { src: again, fresh: false }
    }
  }

  // 다른 견적을 열기 전에 지금 견적을 보낸다(실패해도 연다. 남은 편집은 화면이 먼저 묻는다).
  // 열고 나서는 이전 견적의 상태를 지우고, 새 견적의 충돌·오류 상태를 처음부터 시작한다.
  async function load(quoteId: string): Promise<void> {
    const mine = epoch
    const seq = ++loadSeq
    // 읽기 시작 순간부터 편집을 막는다. 이미 받은 편집은 아래 flush가 보낸다.
    loading.value = true
    error.value = ''
    const local = (offline.value || isNavigatorOffline()) && cache.quote(quoteId) !== null
    const sent = flush()
    // 끊긴 것을 알고 사본이 있으면 앞 저장을 기다리지 않는다. 그 밖에도 매달린 저장은 8초까지만 기다린다.
    if (!local) await within(sent).catch(reportNetwork)
    if (mine !== epoch || seq !== loadSeq) return
    loadingId = quoteId
    hold(quoteId)
    // 올리는 중이면 끝난 뒤에 읽는다(올리기 전 값을 읽어 가짜 충돌이 나지 않게)
    if (syncing !== null) await within(syncing).catch(reportNetwork)
    if (mine !== epoch || seq !== loadSeq) return
    // 다른 견적이면 지금 화면의 이전 견적을 먼저 비운다. 새 견적을 읽는 동안 이전 머리 정보·상태가 보이지 않게 한다.
    if (active !== null && active.head.id !== quoteId) clearView()
    try {
      const { src, fresh } = await source(quoteId)
      if (mine !== epoch || seq !== loadSeq) return
      const userId = session.user?.id
      const found = userId === undefined ? null : await drafts.get(userId, quoteId)
      if (mine !== epoch || seq !== loadSeq) return

      const row = src.row
      let rec = saving.get(quoteId)?.rec
      let applied: ReturnType<typeof applyDraft> | null = null
      const reused = rec !== undefined
      if (rec === undefined) {
        const inp = toInput(row.input)
        const items = canCost() ? { ...src.items } : {}
        const cur = showCosts(inp.custom, fitCosts(canCost() ? src.costs : [], inp.custom.length), items)
        const snap = stripCost(inp)
        rec = {
          head: {
            id: row.id,
            quoteNo: row.quote_no,
            consultId: row.consult_id,
            status: row.status,
            version: row.version,
            priceListVersionId: row.price_list_version_id,
          },
          doc: src.doc,
          input: inp,
          costs: cur,
          savedJson: JSON.stringify(snap),
          savedCustom: JSON.stringify(snap.custom),
          savedCosts: [...cur],
          items,
          savedItems: { ...items },
          conflict: false,
          drafted: false,
          mark: { rev: found?.rev },
        }
        if (found && found.tenantId === session.membership?.tenantId) applied = applyDraft(rec, found, src.consult.status !== 'done' && src.consult.status !== 'closed')
      }
      active = rec
      quote.value = rec.head
      consult.value = toConsult(src.consult)
      doc.value = rec.doc
      input.value = rec.input
      costs.value = rec.costs
      latestVersionId.value = src.current?.id ?? null
      conflictKind.value = rec.conflict ? (applied?.conflict ?? 'conflict') : null
      priceMoved.value = applied?.priceMoved ?? false
      draftSafe.value = reused ? drafts.available : true
      draftUnread.value = found === undefined
      // 앞 저장이 아직 도는 기록은 한 번 더 저장해 상태를 맞춘다
      const pending = reused || applied?.dirty === true
      state.value = rec.conflict ? 'conflict' : pending ? 'dirty' : 'saved'
      error.value = rec.conflict ? ERROR_MESSAGES.conflict : ''
      savedAt.value = null
      if (pending && !rec.conflict) schedule(rec)
      if (fresh) void cache.prefetch(row.consult_id)
    } catch (e) {
      if (mine === epoch && seq === loadSeq) {
        clearView()
        error.value = messageFor(e)
      }
    } finally {
      if (seq === loadSeq) {
        loading.value = false
        loadingId = null
      }
    }
  }

  function hasLocks(): boolean {
    return typeof navigator !== 'undefined' && 'locks' in navigator
  }

  // 이 탭이 열어 둔 견적을 알린다. 여러 탭이 같은 견적을 열 수 있으므로 shared다.
  function hold(quoteId: string | null): void {
    release?.()
    release = null
    if (quoteId === null || !hasLocks()) return
    let done!: () => void
    const until = new Promise<void>((resolve) => (done = resolve))
    release = done
    void navigator.locks.request(`quote:${quoteId}`, { mode: 'shared' }, () => until)
  }

  // 다른 탭이 열고 있는 견적이면 건너뛴다(true = 다음 초안으로).
  async function unlessOpen(quoteId: string, task: () => Promise<boolean>): Promise<boolean> {
    if (!hasLocks()) return task()
    return (await navigator.locks.request(`quote:${quoteId}`, { ifAvailable: true }, (lock) =>
      lock === null ? true : task(),
    )) as boolean
  }

  // 초안 한 건을 서버에 올린다. 대기열 안에서만 부른다. 연결이 끊기면 false.
  async function pushDraft(userId: string, quoteId: string, mine: number): Promise<boolean> {
    if (mine !== epoch) return false
    if (quoteId === active?.head.id || quoteId === loadingId || saving.has(quoteId)) return true
    const d = await drafts.get(userId, quoteId)
    if (!d || d.blocked !== null) return true
    try {
      const stored = await readStored(quoteId)
      if (mine !== epoch) return false
      reportNetwork(null)
      if (stored === null || stored.status !== 'draft') {
        await drafts.block(userId, quoteId, d.rev, stored === null ? 'deleted' : 'locked')
        return true
      }
      const rec: SaveRec = {
        head: { ...d.head },
        input: toInput(d.input),
        costs: canCost() ? d.costs : [],
        savedJson: d.savedJson,
        savedCustom: d.savedCustom,
        savedCosts: canCost() ? d.savedCosts : [],
        items: canCost() ? (d.items ?? {}) : {},
        savedItems: canCost() ? (d.savedItems ?? {}) : {},
        conflict: false,
        drafted: true,
        legacy: legacyOf(d),
        mark: { rev: d.rev },
      }
      if (stored.version !== d.head.version) {
        // 그 사이 version이 올랐어도 내용이 내 것과 같으면 내 쓰기다(응답 유실)
        const same =
          stored.priceListVersionId === d.head.priceListVersionId &&
          canon(stored.input) === canon(stripCost(toInput(d.input)))
        if (!same) {
          await drafts.block(userId, quoteId, d.rev, 'conflict')
          return true
        }
        rec.head.version = stored.version
        // 직접 입력이 이미 올라갔으면 DB가 원가 행을 지웠거나 줄에 맞춰 옮겼다. 기준선도 같게 한다.
        rec.savedCosts = carryCosts(JSON.parse(d.savedCustom), rec.savedCosts, stored.input.custom) ?? nulls(stored.input.custom.length)
        rec.savedJson = JSON.stringify(stored.input)
        rec.savedCustom = JSON.stringify(stored.input.custom)
      }
      await saveRec(rec, mine)
      return true
    } catch (e) {
      reportNetwork(e)
      return !isNetworkError(e)
    }
  }

  // 원가 권한이 없으면 기기에 남은 초안의 원가를 지운다(열려 있거나 여는 중인 것도)
  async function scrubDrafts(): Promise<void> {
    const userId = session.user?.id
    const tenantId = session.membership?.tenantId
    if (userId === undefined || tenantId === undefined) return
    for (const d of await drafts.refresh(userId, tenantId)) await drafts.stripCosts(userId, d.head.id)
  }

  async function pushAll(): Promise<void> {
    const mine = epoch
    const userId = session.user?.id
    const tenantId = session.membership?.tenantId
    if (userId === undefined || tenantId === undefined || isNavigatorOffline()) return
    // 화면 견적의 남은 편집은 편집기가 보낸다
    if (state.value === 'dirty' || state.value === 'error') await flush()
    if (mine !== epoch) return
    for (const d of await drafts.refresh(userId, tenantId)) {
      if (mine !== epoch) return
      if (!canCost()) await drafts.stripCosts(userId, d.head.id)
      if (d.head.id === active?.head.id || d.head.id === loadingId) continue
      if (d.blocked !== null) continue
      if (!(await unlessOpen(d.head.id, () => enqueue(() => pushDraft(userId, d.head.id, mine))))) return
    }
  }

  // 올리지 못한 초안을 올린다. 겹쳐 부르면 진행 중인 것을 함께 기다린다.
  function syncDrafts(): Promise<void> {
    if (syncing !== null) return syncing
    const job: Promise<void> = pushAll().finally(() => {
      if (syncing === job) syncing = null
    })
    syncing = job
    return job
  }

  async function discardDraft(quoteId: string): Promise<void> {
    const userId = session.user?.id
    if (userId === undefined) return
    if (active?.head.id === quoteId) active.drafted = false
    await drafts.remove(userId, quoteId)
  }

  // 로그아웃 앞: 올려 보고, 남는 초안이 있으면 확인받은 뒤에만 지운다. false면 로그아웃하지 않는다.
  // leftover: 초안을 읽거나 지우지 못했을 때, 기기에 남긴 채 로그아웃할지 묻는다.
  async function prepareSignOut(
    confirm: (count: number) => boolean | Promise<boolean>,
    leftover: () => boolean | Promise<boolean> = () => false,
  ): Promise<boolean> {
    const userId = session.user?.id
    if (userId === undefined) return true
    await within(flush()).catch(reportNetwork)
    await within(syncDrafts()).catch(reportNetwork)
    // 동의받은 그대로일 때만 한꺼번에 지운다. 그사이 바뀌었으면 다시 읽어 묻는다.
    for (;;) {
      const left = await drafts.revs(userId)
      if (left === null) return leftover()
      if (left.size === 0) return true
      if (!(await confirm(left.size))) return false
      const result = await drafts.removeAll(userId, left)
      // 지운 뒤에도 다시 읽는다. 그 직후 다른 탭이 남긴 초안이 있으면 묻는다.
      if (result === 'failed') return leftover()
    }
  }
  // 화면의 로그아웃은 모두 이것을 쓴다. 기기에만 있는 것(대기 중 사진, 못 올린 견적)은 확인받고 버린다.
  async function signOutSafely(): Promise<void> {
    const photos = usePhotoUploads().items.length
    if (photos > 0 && !(await ask(UI.photos.confirmLogout(photos)))) return
    if (!(await prepareSignOut((n) => ask(UI.offline.confirmLogout(n)), () => ask(UI.offline.confirmLeftover)))) return
    await session.signOut()
  }

  // 서버에서 읽은 기록(rec) 위에 기기의 초안을 얹는다. rec을 고치고, 화면이 알아야 할 것을 돌려준다.
  function applyDraft(rec: Rec, draft: Draft, open: boolean): { dirty: boolean; conflict: null | 'conflict' | 'locked'; priceMoved: boolean } {
    // 원가 권한이 없어졌으면 기기에 남은 원가는 읽지 않는다
    const d = canCost() ? draft : { ...draft, costs: [], savedCosts: [], items: {}, savedItems: {} }
    const server = rec.input
    const length = server.custom.length
    const same = canon(stripCost(server)) === canon(stripCost(toInput(d.input)))
    const samePrice = d.head.priceListVersionId === rec.head.priceListVersionId
    const editable = rec.head.status === 'draft' && open
    // 초안에서 고친 항목만 초안 것을 쓰고, 손대지 않은 항목은 서버의 지금 값을 쓴다
    const edited = canCost() ? changedItems(d.items ?? {}, d.savedItems ?? {}) : {}
    const server0 = rec.items
    const mine = () => {
      rec.input = toInput(d.input)
      rec.items = { ...server0, ...edited }
      // 고친 항목의 기준선은 초안이 본 값이다. 그 사이 서버 값이 달라졌으면 저장할 때 충돌이 된다.
      rec.savedItems = { ...server0, ...Object.fromEntries(Object.keys(edited).map((k) => [k, d.savedItems?.[k] ?? null])) }
      rec.costs = showCosts(rec.input.custom, fitCosts(d.costs, rec.input.custom.length), rec.items)
      rec.savedJson = d.savedJson
      rec.savedCustom = d.savedCustom
      rec.savedCosts = d.savedCosts
      rec.drafted = true
      rec.legacy = legacyOf(d)
    }
    const done = { dirty: false, conflict: null, priceMoved: false }
    if (d.blocked === null && editable && samePrice && d.head.version === rec.head.version) {
      mine()
      return { ...done, dirty: true }
    }
    if (same && samePrice) {
      // 입력은 이미 올라갔다(또는 다른 곳에서 같은 값이 됐다). 남은 것은 원가뿐이다.
      rec.drafted = true
      const want = plainCosts(server.custom, fitCosts(d.costs, length))
      const stored = plainCosts(server.custom, rec.costs)
      // 서버 값이 이미 내 값인 항목은 끝난 것이다
      const pending = Object.keys(edited).filter((k) => (server0[k] ?? null) !== edited[k])
      const plainDone = !canCost() || d.costs.length === 0 || sameCosts(want, stored)
      if (plainDone && pending.length === 0) {
        drop(rec)
        return done
      }
      const before = carryCosts(JSON.parse(d.savedCustom), d.savedCosts, server.custom) ?? plainCosts(server.custom, d.savedCosts)
      const untouched = plainDone || sameCosts(stored, before) || sameCosts(stored, nulls(length))
      if (editable && untouched && pending.every((k) => (server0[k] ?? null) === (d.savedItems?.[k] ?? null))) {
        rec.items = { ...server0, ...edited }
        rec.costs = showCosts(server.custom, plainDone ? rec.costs : want, rec.items)
        return { ...done, dirty: true }
      }
    }
    rec.conflict = true
    const conflict = editable ? ('conflict' as const) : ('locked' as const)
    // 가격표가 다르면 초안 값을 지금 문서로 그릴 수 없다. 서버 값을 보이고 초안은 남긴다.
    if (!samePrice) {
      rec.drafted = false
      return { ...done, conflict, priceMoved: true }
    }
    mine()
    return { ...done, conflict }
  }

  // 충돌: 서버의 지금 version 위에 내 값을 쓴다.
  async function resolveMine(): Promise<boolean> {
    const rec = active
    if (rec === null || !rec.conflict || !canKeepMine.value || loading.value) return false
    const mine = epoch
    try {
      const stored = await readStored(rec.head.id)
      if (mine !== epoch || rec !== active) return false
      if (stored === null || stored.status !== 'draft') {
        conflictKind.value = 'locked'
        return false
      }
      if (stored.priceListVersionId !== rec.head.priceListVersionId) {
        priceMoved.value = true
        return false
      }
      const length = stored.input.custom.length
      const got = canCost() ? await readCosts(rec.head.id) : null
      if (mine !== epoch || rec !== active) return false
      // 읽는 동안 권한이 없어졌으면 응답의 원가를 넣지 않는다
      const read = canCost() && got !== null ? got : { custom: [], items: {} }
      const storedCosts = fitCosts(read.custom, length)
      // 내가 고친 항목만 내 값으로 덮는다
      rec.items = { ...read.items, ...changedItems(rec.items, rec.savedItems) }
      rec.savedItems = read.items
      setCosts(rec, showCosts(rec.input.custom, rec.costs, rec.items))
      rec.savedJson = JSON.stringify(stored.input)
      rec.savedCustom = JSON.stringify(stored.input.custom)
      rec.savedCosts = storedCosts
      patchHead(rec, { version: stored.version })
      // 사용자가 내 값으로 덮기를 골랐다. 예전 화면의 초안은 2까지만(청구 줄은 서버가 지킨다, 0050)
      // 청구 줄이 남아 있지 않으면 새 화면의 쓰기(3)로 올린다. 2로는 직접 입력을 못 바꾼다(0050).
      rec.legacy = stored.input.custom.some((l) => l.item !== undefined) ? rec.legacy && 2 : undefined
      rec.conflict = false
      conflictKind.value = null
      error.value = ''
      state.value = 'dirty'
      void persist(rec)
      return await flush()
    } catch (e) {
      reportNetwork(e)
      if (rec === active) error.value = messageFor(e)
      return false
    }
  }

  // 충돌: 기기의 초안을 버리고 서버 값을 다시 읽는다.
  async function resolveTheirs(): Promise<void> {
    const rec = active
    const userId = session.user?.id
    if (rec === null || userId === undefined) return
    rec.drafted = false
    await drafts.remove(userId, rec.head.id)
    await load(rec.head.id)
  }

  // 최신 가격표로 바꾼다. 없는 옵션은 빼고, 없는 지역은 비우고, 새 버전으로 저장한다. 금액이 달라진 문 번호를 돌려준다.
  async function reprice(): Promise<number[]> {
    const rec = active
    if (rec === null || loading.value || repricing.value || readonly.value || rec.conflict) return []
    const mine = epoch
    repricing.value = true
    try {
      if (!(await flush())) return []
      return await enqueue(async () => {
        if (mine !== epoch || rec !== active || rec.conflict) return []
        try {
          const res = await bounded((s) => supabase.rpc('price_list_current').abortSignal(s))
          if (res.error) throw res.error
          const next = res.data as VersionRpc | null
          if (next === null) throw notFound()
          if (mine !== epoch || rec !== active) return []
          latestVersionId.value = next.id
          if (next.id === rec.head.priceListVersionId) return []

          const latest = next.doc
          const before = quoteView(rec.doc, rec.input, rec.costs)
          const doors = rec.input.doors.map((d) =>
            latest.products.some((p) => p.id === d.productId) ? fitDoor(latest, d, d.productId) : d,
          )
          const areaId =
            rec.input.areaId !== null && !latest.areas.some((a) => a.id === rec.input.areaId) ? null : rec.input.areaId
          const nextInput: QuoteInput = { ...rec.input, doors, areaId }
          const changed = changedDoors(before, quoteView(latest, nextInput, rec.costs))

          // 쓰는 동안 편집은 막혀 있다(repricing). 서버 쓰기가 성공한 뒤에만 화면과 기록을 바꾼다.
          const snap = stripCost(nextInput)
          const json = JSON.stringify(snap)
          const custom = JSON.stringify(snap.custom)
          const up = await bounded((s) =>
            supabase
              .from('quotes')
              .update({ input: snap, price_list_version_id: next.id })
              .eq('id', rec.head.id)
              .eq('version', rec.head.version)
              .select('version')
              .setHeader(...writerHeader(rec))
              .abortSignal(s),
          )
          if (up.error) throw up.error
          if (mine !== epoch || rec !== active) return []
          const rows = (up.data ?? []) as { version: number }[]
          let version: number
          if (rows.length > 0) {
            version = rows[0].version
          } else {
            // 0행: 응답이 유실됐을 수 있다. 서버의 입력과 가격표가 이 쓰기와 같으면 우리 쓰기로 보고 이어 간다.
            const matched = await matchStored(rec.head.id, snap, next.id)
            if (mine !== epoch || rec !== active) return []
            if (matched === null) {
              markConflict(rec)
              return []
            }
            version = matched
          }
          rec.input = nextInput
          input.value = nextInput
          rec.legacy = undefined
          rec.savedJson = json
          rec.savedCustom = custom
          rec.doc = latest
          patchHead(rec, { version, priceListVersionId: next.id })
          doc.value = latest
          savedAt.value = new Date()
          remember(rec)
          await saveRec(rec, mine)
          return changed
        } catch (e) {
          if (rec === active) {
            state.value = 'error'
            error.value = messageFor(e)
          }
          return []
        }
      })
    } finally {
      if (mine === epoch) repricing.value = false
    }
  }

  // 작업 한 건을 대기열 끝에 넣는다. 앞선 작업이 실패해도 뒤 작업은 돈다.
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task)
    queue = next.then(
      () => undefined,
      () => undefined,
    )
    return next
  }

  return {
    quote,
    consult,
    doc,
    input,
    costs,
    state,
    savedAt,
    loading,
    repricing,
    error,
    readonly,
    view,
    newerPriceList,
    load,
    change,
    flush,
    reprice,
    draftSafe,
    draftUnread,
    conflictKind,
    canKeepMine,
    resolveMine,
    resolveTheirs,
    syncDrafts,
    discardDraft,
    prepareSignOut, signOutSafely,
  }
})
