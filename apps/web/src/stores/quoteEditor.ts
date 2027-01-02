import type { PriceList, QuoteInput } from '@munora/pricing'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { ask } from '../lib/ask'
import { isNavigatorOffline, isNetworkError, offline, reportNetwork, within } from '../lib/connection'
import { consultAbility } from '../lib/consultAbility'
import type { Draft, DraftData } from '../lib/draftBackend'
import { changedDoors, emptyInput, followDoors, fitDoor, lineKey, quoteView, stripCost, stripDocCost, toInput, hasOldLines } from '../lib/quote'
import { QUOTE_COLS, type QuoteDbRow, type VersionRpc } from '../lib/quoteRows'
import { supabase } from '../lib/supabase'
import { ERROR_MESSAGES, messageFor, UI } from '../messages'
import { CONSULT_COLS, toConsult, type Consult, type ConsultRow } from './consults'
import { useDrafts, type DraftMark } from './drafts'
import { readCurrentList, useOfflineCache, type QuoteSource } from './offlineCache'
import { usePhotoUploads } from './photoUploads'
import { useQuoteCosts } from './quoteCosts'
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
  // 마지막으로 저장된(또는 읽은) 입력. 바뀐 것만 보낸다. 원가는 quoteCosts가 따로 맡는다.
  savedJson: string
  conflict: boolean
  // 이 기록이 기기에 초안을 남겼거나 초안에서 왔다. 그런 기록만 초안을 지운다(다른 탭의 초안을 지우지 않게).
  drafted: boolean
  // 이 기록이 마지막으로 남긴(또는 이어받은) 초안의 번호
  mark: DraftMark
  // 상담이 완료·종료돼 서버가 거부했다. 초안에 막힘으로 남긴다.
  locked?: boolean
  // 끊긴 사본에서 연 가격표라 원가가 빠져 있다
  bare?: boolean
}
// 저장에는 가격표 문서가 필요 없다(초안만으로도 올린다)
type SaveRec = Omit<Rec, 'doc'>

// 편집 뒤 이 시간 동안 추가 편집이 없으면 저장한다.
const SAVE_DELAY_MS = 1000

// 견적 입력을 쓸 때 보내는 표시. 2는 열림 방향을 아는 값이라는 뜻이고, 아니면 DB가 방향이 있는 견적의 저장을 거절한다(0043)
const writerHeader = (rec: { legacy?: 1 | 2 }) => ['x-munora-quote', String(rec.legacy ?? 3)] as const

const legacyOf = (d: { writer?: 2 | 3 }) => (d.writer === 3 ? undefined : (d.writer ?? 1))

function isConsultShut(e: unknown): boolean {
  const message = (e as { message?: unknown } | null)?.message
  return message === 'consult_done' || message === 'consult_closed'
}

// 키 순서와 상관없이 같은 값이면 같은 문자열이 되는 모양(jsonb는 키 순서를 보존하지 않는다)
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

// 0행 뒤 확인: 서버의 입력과 가격표가 우리가 보내려던 것과 같으면 우리 쓰기가 먼저 된 것이므로 그 버전을 돌려준다. 아니면 null(충돌).
async function matchStored(quoteId: string, snap: QuoteInput, priceListVersionId: string): Promise<number | null> {
  const stored = await readStored(quoteId)
  if (stored === null || stored.priceListVersionId !== priceListVersionId) return null
  return canon(stored.input) === canon(snap) ? stored.version : null
}

function notFound(): Error {
  return Object.assign(new Error('not_found'), { code: 'not_found' })
}

export const useQuoteEditor = defineStore('quoteEditor', () => {
  const session = useSession()
  const drafts = useDrafts()
  const cache = useOfflineCache()
  const quoteCosts = useQuoteCosts()
  // 저장이 아직 끝나지 않은 기록. 같은 견적을 다시 열면 새로 만들지 않고 이것을 이어 쓴다
  // (앞 저장을 기다리지 않고 열 때, 늦게 끝난 옛 기록이 새 초안을 덮지 않게).
  const saving = new Map<string, { rec: Rec; n: number }>()
  // 화면 견적의 마지막 편집이 기기에 남았다(또는 남길 것이 없다)
  const draftSafe = ref(true)
  // 화면 견적의 초안을 읽지 못했다: 올리지 못한 수정이 화면에 빠졌을 수 있다
  const draftUnread = ref(false)
  // 화면 견적이 충돌일 때 그 종류. 'locked'는 서명·승인 중이라 올릴 수 없다.
  // 'old': 0054 전에 남긴 초안이라 올릴 수 없다
  const conflictKind = ref<null | 'conflict' | 'locked' | 'old'>(null)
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
  // 화면 견적의 가격표에 원가가 빠져 있다(끊긴 사본)
  const bare = ref(false)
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

  // 원가 칸과 마진을 보일 수 있다
  const costReady = computed(() => quote.value !== null && !bare.value && quoteCosts.ready(quote.value.id))
  // 줄 키 → 원가. 볼 수 없으면 비어 있다.
  const costs = computed(() => (costReady.value && quote.value !== null ? quoteCosts.values(quote.value.id) : {}))
  const view = computed(() =>
    doc.value === null ? null : quoteView(doc.value, input.value, input.value.custom.map((l) => costs.value[lineKey(l)] ?? null)),
  )

  const newerPriceList = computed(
    () => latestVersionId.value !== null && quote.value !== null && latestVersionId.value !== quote.value.priceListVersionId,
  )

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
    bare.value = false
    quoteCosts.open(null)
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

  // 볼 수 없게 되면 가격표에 든 원가도 메모리에서 뺀다. 늦게 온 가격표 응답도 여기서 걸린다
  watch(
    () => (session.seeCost ? null : doc.value),
    (full) => {
      if (full === null) return
      const clean = stripDocCost(full)
      // 이미 뺀 문서면 끝(다시 넣은 값에도 이 watch가 돈다)
      if (JSON.stringify(clean) === JSON.stringify(full)) return
      if (active !== null) {
        active.doc = clean
        active.bare = true
      }
      doc.value = clean
      bare.value = true
    },
  )

  // 원가 없는 가격표(끊긴 사본, 가격표 다시 적용)를 보고 있고 권한이 확인되면 원가가 든 것을 읽는다
  watch(
    () => (session.seeCost && bare.value ? doc.value : null),
    async (need) => {
      const rec = active
      if (need === null || rec === null || isNavigatorOffline()) return
      try {
        const res = await within(supabase.rpc('price_list_version_for_quote', { p_quote_id: rec.head.id }))
        if (res.error) throw res.error
        const got = res.data as VersionRpc | null
        const full = got?.doc
        // 읽는 동안 새 가격표를 적용했으면 옛 가격표로 덮지 않는다
        if (full === undefined || !session.seeCost || rec !== active || got?.id !== rec.head.priceListVersionId) return
        rec.doc = full
        rec.bare = false
        doc.value = full
        bare.value = false
      } catch (e) {
        reportNetwork(e)
      }
    },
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
    return {
      userId,
      tenantId,
      head: rec.head,
      input: rec.input,
      savedJson: rec.savedJson,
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
    cache.putQuote(rec.head, JSON.parse(rec.savedJson) as QuoteInput)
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
        if (json === rec.savedJson) {
          drop(rec)
          // 원가는 입력이 올라간 뒤에 보낸다(새 줄의 원가를 서버가 알 수 있게)
          const sent = await quoteCosts.send(rec.head.id, snap.custom.map(lineKey))
          if (mine !== epoch) return false
          if (sent === 'failed') {
            if (active === rec) {
              state.value = 'error'
              error.value = quoteCosts.notice
            }
            return false
          }
          // 보내는 동안 입력이 또 바뀌었을 수 있다
          if (sent === 'sent') {
            wrote = true
            continue
          }
          if (active === rec) {
            state.value = 'saved'
            if (wrote) savedAt.value = new Date()
            error.value = ''
          }
          return true
        }
        if (active === rec) state.value = 'saving'

        const res = await bounded((s) =>
          supabase.from('quotes').update({ input: snap }).eq('id', rec.head.id).eq('version', rec.head.version).select('version').setHeader(...writerHeader(rec)).abortSignal(s),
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
          const matched = await matchStored(rec.head.id, snap, rec.head.priceListVersionId)
          if (mine !== epoch) return false
          reportNetwork(null)
          if (matched === null) {
            markConflict(rec)
            return false
          }
          version = matched
        }
        rec.legacy = undefined
        rec.savedJson = json
        patchHead(rec, { version })
        wrote = true
        reportNetwork(null)
        remember(rec)
        void persist(rec)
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

  // '다시 시도': 원가 충돌을 확인한 것으로 치고 다시 저장한다
  function retry(): Promise<boolean> {
    if (active !== null) quoteCosts.ack(active.head.id)
    return flush()
  }

  const frozen = (rec: Rec) => loading.value || repricing.value || readonly.value || rec.conflict

  // 편집을 적용하고 잠시 뒤 저장을 예약한다. 읽기 전용·충돌·읽는 중이면 무시한다.
  function change(edit: (input: QuoteInput) => void): void {
    const rec = active
    if (rec === null || frozen(rec)) return
    edit(input.value)
    followDoors(input.value)
    if (state.value !== 'saving') state.value = 'dirty'
    void persist(rec)
    schedule(rec)
  }

  // 원가 한 칸. 기기에는 남기지 않는다.
  function setCost(key: string, value: number | null): void {
    const rec = active
    if (rec === null || frozen(rec)) return
    quoteCosts.set(rec.head.id, key, value)
    if (state.value !== 'saving') state.value = 'dirty'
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
    const q = await supabase.from('quotes').select(QUOTE_COLS).eq('id', quoteId).maybeSingle()
    if (q.error) throw q.error
    const row = q.data as QuoteDbRow | null
    if (row === null) throw notFound()
    const c = await supabase.from('consults').select(CONSULT_COLS).eq('id', row.consult_id).maybeSingle()
    if (c.error) throw c.error
    if (c.data === null) throw notFound()
    const current = await readCurrentList()
    // 원가가 든 응답(고정 버전)은 맨 마지막에 읽는다. 뒤에 기다림이 있으면 그동안 원가를 지닌다
    const ver = await supabase.rpc('price_list_version_for_quote', { p_quote_id: quoteId })
    if (ver.error) throw ver.error
    const version = ver.data as VersionRpc | null
    if (version === null) throw notFound()
    return { row, consult: c.data as ConsultRow, doc: version.doc, current }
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
          savedJson: JSON.stringify(stripCost(inp)),
          bare: !fresh,
          conflict: false,
          drafted: false,
          mark: { rev: found?.rev },
        }
        if (found && found.tenantId === session.membership?.tenantId) applied = applyDraft(rec, found, src.consult.status !== 'done' && src.consult.status !== 'closed')
      }
      // 읽는 동안 볼 수 없게 됐으면 원가가 든 채로 놓지 않는다(다시 확인되면 아래 watch가 받는다)
      if (!session.seeCost) {
        rec.doc = stripDocCost(rec.doc)
        rec.bare = true
      }
      active = rec
      quote.value = rec.head
      consult.value = toConsult(src.consult)
      doc.value = rec.doc
      input.value = rec.input
      bare.value = rec.bare === true
      quoteCosts.open(quoteId)
      latestVersionId.value = src.current?.id ?? null
      conflictKind.value = rec.conflict ? (applied?.conflict ?? 'conflict') : null
      priceMoved.value = applied?.priceMoved ?? false
      draftSafe.value = reused ? drafts.available : true
      draftUnread.value = found === undefined
      // 앞 저장이 아직 도는 기록은 한 번 더 저장해 상태를 맞춘다
      const pending = reused || applied?.dirty === true || quoteCosts.has(quoteId)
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
      const inp = toInput(d.input)
      if (hasOldLines(inp)) {
        await drafts.block(userId, quoteId, d.rev, 'conflict')
        return true
      }
      const rec: SaveRec = {
        head: { ...d.head },
        input: inp,
        savedJson: d.savedJson,
        conflict: false,
        drafted: true,
        legacy: legacyOf(d),
        mark: { rev: d.rev },
      }
      if (stored.version !== d.head.version) {
        // 그 사이 version이 올랐어도 내용이 내 것과 같으면 내 쓰기다(응답 유실)
        const same =
          stored.priceListVersionId === d.head.priceListVersionId &&
          canon(stored.input) === canon(stripCost(inp))
        if (!same) {
          await drafts.block(userId, quoteId, d.rev, 'conflict')
          return true
        }
        rec.head.version = stored.version
        rec.savedJson = JSON.stringify(stored.input)
      }
      await saveRec(rec, mine)
      return true
    } catch (e) {
      reportNetwork(e)
      return !isNetworkError(e)
    }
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
      if (d.head.id === active?.head.id || d.head.id === loadingId) continue
      if (d.blocked !== null) continue
      if (!(await unlessOpen(d.head.id, () => enqueue(() => pushDraft(userId, d.head.id, mine))))) return
    }
    // 입력은 이미 올라갔고 원가만 남은 견적
    for (const id of quoteCosts.pendingIds) {
      if (mine !== epoch) return
      if (id === active?.head.id || id === loadingId || drafts.list.some((d) => d.head.id === id)) continue
      await enqueue(() => quoteCosts.send(id))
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
    // 못 보낸 원가는 기기에 남지 않으므로 로그아웃하면 사라진다
    if (quoteCosts.hasPending && !(await ask(UI.quote.costUnsentLogout))) return false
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
  function applyDraft(rec: Rec, draft: Draft, open: boolean): { dirty: boolean; conflict: null | 'conflict' | 'locked' | 'old'; priceMoved: boolean } {
    const server = rec.input
    const next = toInput(draft.input)
    const old = hasOldLines(next)
    const same = canon(stripCost(server)) === canon(stripCost(next))
    const samePrice = draft.head.priceListVersionId === rec.head.priceListVersionId
    const editable = rec.head.status === 'draft' && open
    const mine = () => {
      rec.input = next
      rec.savedJson = draft.savedJson
      rec.drafted = true
      rec.legacy = legacyOf(draft)
    }
    const done = { dirty: false, conflict: null, priceMoved: false }
    if (!old && draft.blocked === null && editable && samePrice && draft.head.version === rec.head.version) {
      mine()
      return { ...done, dirty: true }
    }
    // 입력은 이미 올라갔다(또는 다른 곳에서 같은 값이 됐다)
    if (same && samePrice) {
      rec.drafted = true
      drop(rec)
      return done
    }
    rec.conflict = true
    const conflict = !editable ? ('locked' as const) : old ? ('old' as const) : ('conflict' as const)
    // 가격표가 다르면 초안 값을 지금 문서로 그릴 수 없고, 예전 줄의 초안은 올릴 수 없다. 서버 값을 보이고 초안은 남긴다.
    if (!samePrice || old) {
      rec.drafted = false
      return { ...done, conflict, priceMoved: !samePrice }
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
      rec.savedJson = JSON.stringify(stored.input)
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
          const next = await bounded((s) => readCurrentList(s))
          if (next === null) throw notFound()
          if (mine !== epoch || rec !== active) return []
          latestVersionId.value = next.id
          if (next.id === rec.head.priceListVersionId) return []

          const latest = next.doc
          // 바뀐 금액만 본다(원가는 합계에 안 들어간다)
          const blank = rec.input.custom.map(() => null)
          const before = quoteView(rec.doc, rec.input, blank)
          const doors = rec.input.doors.map((d) =>
            latest.products.some((p) => p.id === d.productId) ? fitDoor(latest, d, d.productId) : d,
          )
          const areaId =
            rec.input.areaId !== null && !latest.areas.some((a) => a.id === rec.input.areaId) ? null : rec.input.areaId
          const nextInput: QuoteInput = { ...rec.input, doors, areaId }
          const changed = changedDoors(before, quoteView(latest, nextInput, blank))

          // 쓰는 동안 편집은 막혀 있다(repricing). 서버 쓰기가 성공한 뒤에만 화면과 기록을 바꾼다.
          const snap = stripCost(nextInput)
          const json = JSON.stringify(snap)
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
          rec.doc = latest
          // 새 가격표에는 원가가 없다. 권한이 있으면 아래 watch가 원가가 든 것을 받는다
          rec.bare = true
          bare.value = true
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
    costReady,
    setCost,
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
    retry,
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
