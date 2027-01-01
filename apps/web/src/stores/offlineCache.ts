import type { PriceList, QuoteInput } from '@munora/pricing'
import { defineStore } from 'pinia'
import { watch } from 'vue'
import type { Costs, ItemCosts } from '../lib/quote'
import { APPROVAL_COLS, COST_EMBED, QUOTE_COLS, type CachedQuoteRow, type CostRow, type VersionRpc } from '../lib/quoteRows'
import { supabase } from '../lib/supabase'
import type { QuoteHead } from './quoteEditor'
import { CONSULT_COLS, type ConsultRow, type Member } from './consults'
import { useDrafts } from './drafts'
import { useSession } from './session'

export interface QuoteSource {
  row: CachedQuoteRow | Omit<CachedQuoteRow, 'created_at' | 'quote_approvals'>
  consult: ConsultRow
  doc: PriceList
  current: VersionRpc | null
  costs: Costs
  items: ItemCosts
}

// 견적안을 오가는 데 필요한 읽기 결과를 메모리에만 둔다(서비스 워커가 없어 오프라인에서 새로 고칠 수 없다).
// 담는 값은 서버에서 확인된 것뿐이다. 올리지 못한 편집은 초안(drafts)이 갖는다.
export const useOfflineCache = defineStore('offlineCache', () => {
  const session = useSession()
  const consults = new Map<string, ConsultRow>()
  const rows = new Map<string, CachedQuoteRow>()
  const costsById = new Map<string, Costs>()
  const itemsById = new Map<string, ItemCosts>()
  // 가격표 버전 문서는 바뀌지 않는다
  const docs = new Map<string, PriceList>()
  const members = new Map<string, Member[]>()
  let current: VersionRpc | null = null
  let epoch = 0
  let tenantSeen: string | null = session.membership?.tenantId ?? null

  function reset(): void {
    epoch += 1
    consults.clear()
    rows.clear()
    costsById.clear()
    itemsById.clear()
    docs.clear()
    members.clear()
    current = null
  }

  watch(
    () => session.membership?.can.cost,
    (can) => {
      if (can !== false) return
      costsById.clear()
      itemsById.clear()
    },
    { flush: 'sync' },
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

  // 상담 한 건의 견적안을 전부 받아 둔다. 실패해도 온라인 화면에는 영향이 없다.
  async function prefetch(consultId: string): Promise<void> {
    const mine = epoch
    try {
      const c = await supabase.from('consults').select(CONSULT_COLS).eq('id', consultId).maybeSingle()
      if (c.error || c.data === null) return
      // 원가는 견적과 한 번에 읽는다(따로 읽으면 그 사이 줄이 바뀔 수 있다)
      const q = await supabase
        .from('quotes')
        .select([QUOTE_COLS, 'created_at', APPROVAL_COLS, ...(session.membership?.can.cost === true ? [COST_EMBED] : [])].join(', '))
        .eq('consult_id', consultId)
        .order('created_at', { ascending: true })
      if (q.error) return
      const costs = new Map<string, CostRow>()
      const list = ((q.data ?? []) as unknown as (CachedQuoteRow & { quote_costs?: CostRow })[]).map(({ quote_costs, ...r }) => {
        costs.set(r.id, quote_costs ?? null)
        return r
      })
      const found = new Map<string, PriceList>()
      for (const r of list) {
        if (docs.has(r.price_list_version_id) || found.has(r.price_list_version_id)) continue
        const v = await supabase.rpc('price_list_version_for_quote', { p_quote_id: r.id })
        if (v.error) return
        const doc = (v.data as VersionRpc | null)?.doc
        if (doc !== undefined) found.set(r.price_list_version_id, doc)
      }
      // 견적안이 없으면 가격표를 읽지 않는다
      const latest = list.length === 0 ? { data: null, error: null } : await supabase.rpc('price_list_current')
      if (latest.error) return
      if (mine !== epoch) return
      consults.set(consultId, c.data as ConsultRow)
      current = latest.data as VersionRpc | null
      for (const [id, doc] of found) docs.set(id, doc)
      for (const [id, r] of rows) {
        if (r.consult_id === consultId && !list.some((x) => x.id === id)) rows.delete(id)
      }
      for (const r of list) {
        // 읽는 동안 저장이 끝나 사본이 더 새것이면 그대로 둔다
        if ((rows.get(r.id)?.version ?? 0) > r.version) continue
        rows.set(r.id, r)
        // 읽는 동안 원가 권한이 없어졌으면 담지 않는다
        const read = session.membership?.can.cost === true ? costs.get(r.id) : null
        costsById.set(r.id, read?.custom ?? [])
        itemsById.set(r.id, read?.items ?? {})
      }
    } catch {
      // 사본은 덤이다
    }
  }

  function quote(quoteId: string): QuoteSource | null {
    const row = rows.get(quoteId)
    if (row === undefined) return null
    const c = consults.get(row.consult_id)
    const doc = docs.get(row.price_list_version_id) ?? (current?.id === row.price_list_version_id ? current.doc : undefined)
    if (c === undefined || doc === undefined) return null
    // 편집기가 입력을 고치므로 사본은 복사해서 준다
    return { row: structuredClone(row), consult: c, doc, current, costs: [...(costsById.get(quoteId) ?? [])], items: { ...itemsById.get(quoteId) } }
  }

  function consult(consultId: string): {
    consult: ConsultRow
    quotes: CachedQuoteRow[]
    docs: Map<string, PriceList>
    members: Member[]
  } | null {
    const c = consults.get(consultId)
    if (c === undefined) return null
    const unsent = useDrafts().list
    const quotes = [...rows.values()]
      .filter((r) => r.consult_id === consultId)
      .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
      // 올리지 못한 값이 있으면 합계를 그 값으로 낸다
      .map((r) => {
        const d = unsent.find((x) => x.head.id === r.id)
        return d !== undefined && d.head.priceListVersionId === r.price_list_version_id ? { ...r, input: d.input } : r
      })
    return { consult: c, quotes, docs: new Map(docs), members: members.get(consultId) ?? [] }
  }

  // 서버 저장이 끝난 값을 사본에 반영한다
  function putQuote(head: QuoteHead, input: QuoteInput, costs: Costs, items: ItemCosts): void {
    const row = rows.get(head.id)
    if (row === undefined) return
    rows.set(head.id, {
      ...row,
      status: head.status,
      version: head.version,
      price_list_version_id: head.priceListVersionId,
      input: JSON.parse(JSON.stringify(input)) as QuoteInput,
    })
    // 저장이 도는 사이에 원가 권한이 없어졌으면 응답의 원가를 두지 않는다
    const allowed = session.membership?.can.cost === true
    costsById.set(head.id, allowed ? [...costs] : [])
    itemsById.set(head.id, allowed ? { ...items } : {})
  }

  function setMembers(consultId: string, list: Member[]): void {
    members.set(consultId, list)
  }

  return { prefetch, quote, consult, putQuote, setMembers }
})
