import type { PriceList, QuoteInput } from '@munora/pricing'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { consultAbility } from '../lib/consultAbility'
import { changedDoors, emptyInput, fitDoor, quoteView, stripCost, toInput, type Costs } from '../lib/quote'
import { supabase } from '../lib/supabase'
import { ERROR_MESSAGES, messageFor } from '../messages'
import { CONSULT_COLS, toConsult, type Consult, type ConsultRow } from './consults'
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

interface QuoteDbRow {
  id: string
  quote_no: string
  consult_id: string
  status: string
  version: number
  price_list_version_id: string
  input: unknown
}

interface VersionRpc {
  id: string
  seq: number
  doc: PriceList
}

// 편집 중인 견적 한 건. 다른 견적을 열면 새로 만들고, 이전 것은 대기열에 남은 저장만 끝낸다.
// 저장 작업은 이 객체와 그 안의 id·version을 붙잡고 가므로, 견적을 바꿔도 다른 견적에 쓰지 않는다.
interface Rec {
  head: QuoteHead
  doc: PriceList
  input: QuoteInput
  costs: Costs
  // 마지막으로 저장된(또는 읽은) 입력과 직접 입력 항목, 원가. 바뀐 것만 보낸다.
  savedJson: string
  savedCustom: string
  savedCosts: Costs
  conflict: boolean
}

// 편집 뒤 이 시간 동안 추가 편집이 없으면 저장한다.
const SAVE_DELAY_MS = 1000
const QUOTE_COLS = 'id, quote_no, consult_id, status, version, price_list_version_id, input'

// 원가 배열을 직접 입력 줄 수에 맞춘다. 짝이 어긋나 다른 줄에 원가가 붙지 않게 하고, 빈 칸은 null.
function fitCosts(c: Costs, n: number): Costs {
  return Array.from({ length: n }, (_, i) => c[i] ?? null)
}

function nulls(n: number): Costs {
  return Array.from({ length: n }, () => null)
}

function sameCosts(a: Costs, b: Costs): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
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

// 서버에 지금 저장된 버전과 입력(원가 제외, 같은 모양으로 맞춤)
async function readStored(
  quoteId: string,
): Promise<{ version: number; input: QuoteInput; priceListVersionId: string } | null> {
  const res = await supabase.from('quotes').select('version, input, price_list_version_id').eq('id', quoteId).maybeSingle()
  if (res.error) throw res.error
  const row = res.data as { version: number; input: unknown; price_list_version_id: string } | null
  return row === null
    ? null
    : { version: row.version, input: stripCost(toInput(row.input)), priceListVersionId: row.price_list_version_id }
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

// 원가 행을 쓴다. 행이 없으면(갱신 0행) 새로 넣는다. upsert는 권한이 없어 쓰지 않는다.
// 갱신과 넣기 사이에 alive()가 거짓이면(사용자·업체가 바뀌었으면) 넣지 않는다. 넣었으면 true.
async function writeCosts(quoteId: string, custom: Costs, alive: () => boolean): Promise<boolean> {
  const res = await supabase.from('quote_costs').update({ custom }).eq('quote_id', quoteId).select('quote_id')
  if (res.error) throw res.error
  if (((res.data ?? []) as unknown[]).length > 0) return true
  if (!alive()) return false
  const ins = await supabase.from('quote_costs').insert({ quote_id: quoteId, custom })
  if (ins.error) throw ins.error
  return true
}

export const useQuoteEditor = defineStore('quoteEditor', () => {
  const session = useSession()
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
  }

  function reset(): void {
    epoch += 1
    loadSeq += 1
    clearTimer()
    clearView()
    loading.value = false
    repricing.value = false
    error.value = ''
  }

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
  function patchHead(rec: Rec, p: Partial<QuoteHead>): void {
    rec.head = { ...rec.head, ...p }
    if (active === rec) quote.value = rec.head
  }

  // 원가를 바꾸고, 지금 화면의 견적이면 화면의 배열도 맞춘다
  function setCosts(rec: Rec, next: Costs): void {
    rec.costs = next
    if (active === rec) costs.value = next
  }

  function markConflict(rec: Rec): void {
    rec.conflict = true
    if (active === rec) {
      state.value = 'conflict'
      error.value = ERROR_MESSAGES.conflict
    }
  }

  // 견적 한 건을 저장한다. 대기열 안에서만 부른다. 실패·충돌은 상태에 남기고 false를 돌려주며, 던지지 않는다.
  // 저장 중 바뀐 값이 있으면 이어서 다시 저장한다.
  async function saveRec(rec: Rec, mine: number): Promise<boolean> {
    let wrote = false
    try {
      for (;;) {
        if (mine !== epoch || rec.conflict) return false
        const snap = stripCost(rec.input)
        const json = JSON.stringify(snap)
        const custom = JSON.stringify(snap.custom)
        setCosts(rec, fitCosts(rec.costs, snap.custom.length))
        const inputDirty = json !== rec.savedJson
        const customDirty = custom !== rec.savedCustom
        // 직접 입력이 바뀌면 DB가 그 견적안의 원가 행을 지운다. 그래서 마지막 저장 원가를 전부 null로 본다.
        const base = customDirty ? nulls(snap.custom.length) : rec.savedCosts
        const costsNow = rec.costs.slice()
        const costsDirty = canCost() && !sameCosts(costsNow, base)
        if (!inputDirty && !costsDirty) {
          if (active === rec) {
            state.value = 'saved'
            if (wrote) savedAt.value = new Date()
            error.value = ''
          }
          return true
        }
        if (active === rec) state.value = 'saving'

        if (inputDirty) {
          if (mine !== epoch) return false
          const res = await supabase
            .from('quotes')
            .update({ input: snap })
            .eq('id', rec.head.id)
            .eq('version', rec.head.version)
            .select('version')
          if (res.error) throw res.error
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
            if (matched === null) {
              markConflict(rec)
              return false
            }
            version = matched
          }
          rec.savedJson = json
          rec.savedCustom = custom
          rec.savedCosts = base
          patchHead(rec, { version })
          wrote = true
        }

        if (costsDirty) {
          if (mine !== epoch) return false
          if (!(await writeCosts(rec.head.id, costsNow, () => mine === epoch))) return false
          rec.savedCosts = costsNow
          wrote = true
        }
      }
    } catch (e) {
      if (active === rec) {
        state.value = 'error'
        error.value = messageFor(e)
      }
      return false
    }
  }

  // 저장 한 건을 대기열 끝에 넣는다. 예약 때의 견적과 epoch를 붙잡는다.
  function enqueueSave(rec: Rec): Promise<boolean> {
    const mine = epoch
    return enqueue(() => saveRec(rec, mine))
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
    edit(input.value, costs.value)
    setCosts(rec, fitCosts(costs.value, input.value.custom.length))
    if (state.value !== 'saving') state.value = 'dirty'
    clearTimer()
    timer = setTimeout(() => {
      timer = null
      void enqueueSave(rec)
    }, SAVE_DELAY_MS)
  }

  // 다른 견적을 열기 전에 지금 견적을 보낸다(실패해도 연다. 남은 편집은 화면이 먼저 묻는다).
  // 열고 나서는 이전 견적의 상태를 지우고, 새 견적의 충돌·오류 상태를 처음부터 시작한다.
  async function load(quoteId: string): Promise<void> {
    const mine = epoch
    const seq = ++loadSeq
    // 읽기 시작 순간부터 편집을 막는다. 이미 받은 편집은 아래 flush가 보낸다.
    loading.value = true
    error.value = ''
    await flush()
    if (mine !== epoch || seq !== loadSeq) return
    // 다른 견적이면 지금 화면의 이전 견적을 먼저 비운다. 새 견적을 읽는 동안 이전 머리 정보·상태가 보이지 않게 한다.
    if (active !== null && active.head.id !== quoteId) clearView()
    try {
      const q = await supabase.from('quotes').select(QUOTE_COLS).eq('id', quoteId).maybeSingle()
      if (q.error) throw q.error
      const row = q.data as QuoteDbRow | null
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
      const current = latest.data as VersionRpc | null
      let saved: Costs = []
      if (canCost()) {
        const cs = await supabase.from('quote_costs').select('custom').eq('quote_id', quoteId).maybeSingle()
        if (cs.error) throw cs.error
        saved = ((cs.data as { custom: Costs } | null)?.custom ?? []) as Costs
      }
      if (mine !== epoch || seq !== loadSeq) return

      const inp = toInput(row.input)
      const cur = fitCosts(saved, inp.custom.length)
      const snap = stripCost(inp)
      const rec: Rec = {
        head: {
          id: row.id,
          quoteNo: row.quote_no,
          consultId: row.consult_id,
          status: row.status,
          version: row.version,
          priceListVersionId: row.price_list_version_id,
        },
        doc: version.doc,
        input: inp,
        costs: cur,
        savedJson: JSON.stringify(snap),
        savedCustom: JSON.stringify(snap.custom),
        savedCosts: [...cur],
        conflict: false,
      }
      active = rec
      quote.value = rec.head
      consult.value = toConsult(c.data as ConsultRow)
      doc.value = version.doc
      input.value = inp
      costs.value = cur
      latestVersionId.value = current?.id ?? null
      state.value = 'saved'
      savedAt.value = null
    } catch (e) {
      if (mine === epoch && seq === loadSeq) {
        clearView()
        error.value = messageFor(e)
      }
    } finally {
      if (seq === loadSeq) loading.value = false
    }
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
        const res = await supabase.rpc('price_list_current')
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
        const up = await supabase
          .from('quotes')
          .update({ input: snap, price_list_version_id: next.id })
          .eq('id', rec.head.id)
          .eq('version', rec.head.version)
          .select('version')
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
        rec.savedJson = json
        rec.savedCustom = custom
        rec.doc = latest
        patchHead(rec, { version, priceListVersionId: next.id })
        doc.value = latest
        savedAt.value = new Date()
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
  }
})
