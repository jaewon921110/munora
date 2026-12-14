import type { PriceList } from '@munora/pricing'
import type { Role } from '@munora/schema'
import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { approvalPhase, type ApprovalInfo } from '../lib/approval'
import { emptyInput, quoteView, toInput } from '../lib/quote'
import { supabase } from '../lib/supabase'
import { ERROR_MESSAGES, ROLE_LABELS, UI, messageFor } from '../messages'
import { useSession } from './session'

export interface Consult {
  id: string
  customerName: string
  customerPhone: string
  siteAddress: string
  memo: string
  assigneeId: string | null
  createdBy: string
  status: 'open' | 'signed' | 'closed'
  signedQuoteId: string | null
  version: number
  createdAt: string
  updatedAt: string
}

export type ConsultFields = Pick<Consult, 'customerName' | 'customerPhone' | 'siteAddress' | 'memo' | 'assigneeId'>

export interface QuoteRow {
  id: string
  quoteNo: string
  status: string
  total: number | null
  replaced: boolean
  createdAt: string
  // 승인 단계: 승인 대기(sent)·만료(expired)·수정 요청(revision), 해당 없으면 null
  phase: 'sent' | 'expired' | 'revision' | null
  // 고객 수정 요청 메시지(최신 승인 요청이 revision일 때만). 화면에서는 글자로만 보인다.
  note: string | null
}

// 상담 목록 배지 문구(승인 대기·만료·수정 요청)
export type ApprovalBadge = string

interface ApprovalDbRow {
  status: string
  expires_at: string
  created_at: string
  note: string | null
}

export interface Member {
  userId: string
  name: string
}

// 상담 표 행(snake_case). 견적 편집 스토어도 같은 열 목록을 쓴다.
export interface ConsultRow {
  id: string
  customer_name: string
  customer_phone: string
  site_address: string
  memo: string
  assignee_id: string | null
  created_by: string
  status: string
  signed_quote_id: string | null
  version: number
  created_at: string
  updated_at: string
}

export const CONSULT_COLS =
  'id, customer_name, customer_phone, site_address, memo, assignee_id, created_by, status, signed_quote_id, version, created_at, updated_at'

export function toConsult(row: ConsultRow): Consult {
  return {
    id: row.id,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    siteAddress: row.site_address,
    memo: row.memo,
    assigneeId: row.assignee_id,
    createdBy: row.created_by,
    status: row.status as Consult['status'],
    signedQuoteId: row.signed_quote_id,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

interface QuoteDbRow {
  id: string
  quote_no: string
  status: string
  input: unknown
  price_list_version_id: string
  created_at: string
  quote_approvals?: ApprovalDbRow[] | null
}

// 견적안의 가장 최근 승인 요청 한 행(없으면 null)
function latestApproval(rows: ApprovalDbRow[] | null | undefined): ApprovalInfo | null {
  if (!rows || rows.length === 0) return null
  const last = rows.reduce((a, b) => (Date.parse(b.created_at) > Date.parse(a.created_at) ? b : a))
  return { status: last.status as ApprovalInfo['status'], expiresAt: last.expires_at, note: last.note }
}

type ApprovalPhase = 'sent' | 'expired' | 'revision'

// 배지 우선순위: 수정 요청 > 만료 > 승인 대기
const PHASE_RANK: Record<ApprovalPhase, number> = { revision: 3, expired: 2, sent: 1 }

function badgeLabel(phase: ApprovalPhase): ApprovalBadge {
  if (phase === 'revision') return UI.consult.quoteStatus.revision
  if (phase === 'expired') return UI.consult.quoteStatus.expired
  return UI.consult.quoteStatus.sent
}

interface VersionRpc {
  id: string
  seq: number
  doc: PriceList
}

// 입력 칸 값을 표 열 이름으로 바꾼다. 상태·번호·작성자 열은 서버가 정하므로 여기 없다.
function toDbFields(v: ConsultFields) {
  return {
    customer_name: v.customerName,
    customer_phone: v.customerPhone,
    site_address: v.siteAddress,
    memo: v.memo,
    assignee_id: v.assigneeId,
  }
}

// 상담 목록 검색: 이름·주소는 부분 일치(대소문자 무시), 연락처는 하이픈을 빼고 맞춘다. 상태가 ''이면 전부.
export function matchConsult(c: Consult, query: string, status: '' | Consult['status']): boolean {
  if (status !== '' && c.status !== status) return false
  const q = query.trim().toLowerCase()
  if (q === '') return true
  if (c.customerName.toLowerCase().includes(q) || c.siteAddress.toLowerCase().includes(q)) return true
  const digits = q.replace(/-/g, '')
  return digits !== '' && c.customerPhone.replace(/-/g, '').includes(digits)
}

// 상담 이름 칸 검사: 앞뒤 공백을 뺀 1~60자(DB 상한)
export function isConsultNameValid(name: string): boolean {
  const n = name.trim().length
  return n >= 1 && n <= 60
}

// 저장 전에 글자 칸의 앞뒤 공백을 뺀다
export function trimFields(v: ConsultFields): ConsultFields {
  return {
    customerName: v.customerName.trim(),
    customerPhone: v.customerPhone.trim(),
    siteAddress: v.siteAddress.trim(),
    memo: v.memo.trim(),
    assigneeId: v.assigneeId,
  }
}

// 합계 문구: 1,234,567원. 합계가 없으면 '—'
export function totalLabel(total: number | null): string {
  return total === null ? UI.consult.noTotal : `${total.toLocaleString('ko-KR')}${UI.consult.won}`
}

// 견적안 상태 문구: 초안 / 서명 / 서명 · 대체됨(서명본이 지금 상담의 서명본이 아닐 때)
// 승인 요청 중인 견적안은 승인 대기 / 만료 / 수정 요청으로 보인다.
export function quoteStatusLabel(q: Pick<QuoteRow, 'status' | 'replaced' | 'phase'>): string {
  if (q.status === 'signed') return q.replaced ? UI.consult.quoteStatus.replaced : UI.consult.quoteStatus.signed
  if (q.status === 'revision_requested') return UI.consult.quoteStatus.revision
  if (q.status === 'sent') return q.phase === 'expired' ? UI.consult.quoteStatus.expired : UI.consult.quoteStatus.sent
  return UI.consult.quoteStatus.draft
}

export function consultStatusLabel(status: Consult['status']): string {
  return UI.consults.statuses[status]
}

// 두 입력이 같은지(편집 중인 칸이 저장된 상담과 다른지 확인할 때 쓴다)
export function sameFields(a: ConsultFields, b: ConsultFields): boolean {
  return (
    a.customerName === b.customerName &&
    a.customerPhone === b.customerPhone &&
    a.siteAddress === b.siteAddress &&
    a.memo === b.memo &&
    a.assigneeId === b.assigneeId
  )
}

// 목록의 수정일: 2026.12.05 (로컬 날짜)
export function dayLabel(iso: string): string {
  const d = new Date(iso)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())}`
}

export const useConsults = defineStore('consults', () => {
  const session = useSession()
  const list = ref<Consult[]>([])
  const current = ref<Consult | null>(null)
  const quotes = ref<QuoteRow[]>([])
  const members = ref<Member[]>([])
  // 상담 id → 목록에 붙일 승인 배지(상담의 견적안 중 가장 급한 것 하나)
  const approvalBadges = ref<Map<string, ApprovalBadge>>(new Map())
  const loading = ref(false)
  const error = ref('')
  // 사용자나 업체가 바뀔 때마다 올라간다. 바뀌기 전에 시작한 읽기는 상태를 건드리지 못한다(pricing 스토어와 같은 방식).
  let epoch = 0
  // 마지막으로 본 업체. 일시적인 undefined는 업체 변경이 아니므로 무시한다.
  let tenantSeen: string | null = session.membership?.tenantId ?? null

  function reset(): void {
    epoch += 1
    list.value = []
    current.value = null
    quotes.value = []
    members.value = []
    approvalBadges.value = new Map()
    loading.value = false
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

  // 상담 목록을 끝까지 읽는다. 서버 max_rows가 1000보다 작을 수 있으므로 빈 응답이 올 때까지 받은 행 수만큼 민다.
  async function readAllConsults(): Promise<Consult[]> {
    const rows: ConsultRow[] = []
    let from = 0
    for (;;) {
      const res = await supabase
        .from('consults')
        .select(CONSULT_COLS)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(from, from + 999)
      if (res.error) throw res.error
      const page = (res.data ?? []) as ConsultRow[]
      if (page.length === 0) break
      rows.push(...page)
      from += page.length
    }
    return rows.map(toConsult)
  }

  // 구성원 전원과 이름. 두 표 사이에 외래키가 없어 embed 대신 따로 읽어 합친다.
  async function readMembers(): Promise<Member[]> {
    const m = await supabase.from('memberships').select('user_id, role')
    if (m.error) throw m.error
    const rows = (m.data ?? []) as { user_id: string; role: Role }[]
    if (rows.length === 0) return []
    const p = await supabase.from('profiles').select('id, display_name').in(
      'id',
      rows.map((r) => r.user_id),
    )
    if (p.error) throw p.error
    const names = new Map(((p.data ?? []) as { id: string; display_name: string | null }[]).map((r) => [r.id, r.display_name?.trim() ?? '']))
    return rows.map((r) => {
      const name = names.get(r.user_id) ?? ''
      return { userId: r.user_id, name: name === '' ? UI.consults.unnamed(ROLE_LABELS[r.role]) : name }
    })
  }

  // 견적안 목록과 합계. 서명본은 저장된 합계를, 나머지는 가격표 버전별로 한 번만 읽어 다시 계산한다.
  async function readQuotes(consult: Consult): Promise<QuoteRow[]> {
    const res = await supabase
      .from('quotes')
      .select('id, quote_no, status, input, price_list_version_id, created_at, quote_approvals(status, expires_at, created_at, note)')
      .eq('consult_id', consult.id)
      .order('created_at', { ascending: true })
    if (res.error) throw res.error
    const rows = (res.data ?? []) as QuoteDbRow[]
    if (rows.length === 0) return []
    const now = new Date()

    const signedIds = rows.filter((r) => r.status === 'signed').map((r) => r.id)
    const signedTotal = new Map<string, number | null>()
    if (signedIds.length > 0) {
      const s = await supabase.from('quote_signatures').select('quote_id, total:snapshot->result->total').in('quote_id', signedIds)
      if (s.error) throw s.error
      for (const r of (s.data ?? []) as { quote_id: string; total: unknown }[]) {
        signedTotal.set(r.quote_id, typeof r.total === 'number' ? r.total : null)
      }
    }

    // 초안: 가격표 버전마다 대표 견적안 하나로 읽는다(고정 버전 읽기는 견적안 id를 받는다)
    const docs = new Map<string, PriceList>()
    for (const r of rows) {
      if (r.status === 'signed' || docs.has(r.price_list_version_id)) continue
      const v = await supabase.rpc('price_list_version_for_quote', { p_quote_id: r.id })
      if (v.error) throw v.error
      const doc = (v.data as VersionRpc | null)?.doc
      // 가격표를 못 찾으면 not_found로 알린다(messageFor가 code로 안내 문구를 고른다)
      if (doc === undefined) throw Object.assign(new Error('not_found'), { code: 'not_found' })
      docs.set(r.price_list_version_id, doc)
    }

    return rows.map((r) => {
      const signed = r.status === 'signed'
      const doc = docs.get(r.price_list_version_id)
      const total = signed
        ? (signedTotal.get(r.id) ?? null)
        : doc
          ? (quoteView(doc, toInput(r.input), []).total?.total ?? null)
          : null
      const latest = latestApproval(r.quote_approvals)
      const phase = approvalPhase(r.status, latest, now)
      return {
        id: r.id,
        quoteNo: r.quote_no,
        status: r.status,
        total,
        replaced: signed && r.id !== consult.signedQuoteId,
        createdAt: r.created_at,
        phase,
        note: phase === 'revision' ? (latest?.note ?? null) : null,
      }
    })
  }

  // 승인 배지: 진행 중 견적안(sent·revision_requested)과 최신 승인 요청만 읽어 상담별로 가장 급한 배지를 고른다.
  // ponytail: 첫 1,000행만 읽는다. 진행 중 견적안이 그보다 많아지면 페이지를 넘겨 읽어야 한다.
  async function readBadges(): Promise<Map<string, ApprovalBadge>> {
    const res = await supabase
      .from('quotes')
      .select('consult_id, status, quote_approvals(status, expires_at, created_at, note)')
      .in('status', ['sent', 'revision_requested'])
      .range(0, 999)
    if (res.error) throw res.error
    const now = new Date()
    const best = new Map<string, ApprovalPhase>()
    for (const r of (res.data ?? []) as (QuoteDbRow & { consult_id: string })[]) {
      const phase = approvalPhase(r.status, latestApproval(r.quote_approvals), now)
      if (phase === null) continue
      const prev = best.get(r.consult_id)
      if (prev === undefined || PHASE_RANK[phase] > PHASE_RANK[prev]) best.set(r.consult_id, phase)
    }
    return new Map([...best].map(([id, phase]) => [id, badgeLabel(phase)]))
  }

  // 견적안 목록만 다시 읽는다. 실패하면 오류 문구를 남기고 끝낸다(부른 쪽은 이미 쓰기가 끝났다).
  async function refreshQuotes(consult: Consult, mine: number): Promise<void> {
    try {
      const rows = await readQuotes(consult)
      if (mine === epoch && current.value?.id === consult.id) quotes.value = rows
    } catch (e) {
      if (mine === epoch) error.value = messageFor(e)
    }
  }

  // 같은 종류의 읽기가 겹치면 가장 나중에 시작한 호출만 상태를 쓴다(늦게 온 이전 응답은 버린다).
  let listSeq = 0
  let openSeq = 0

  async function loadList(): Promise<void> {
    const mine = epoch
    const seq = ++listSeq
    const newest = () => mine === epoch && seq === listSeq
    loading.value = true
    error.value = ''
    try {
      // 배지는 덧붙이는 정보라서, 배지 읽기가 실패해도 목록은 보인다(배지만 빈 채로 둔다)
      const [rows, mem, badges] = await Promise.all([
        readAllConsults(),
        readMembers(),
        readBadges().catch(() => new Map<string, ApprovalBadge>()),
      ])
      if (!newest()) return
      list.value = rows
      members.value = mem
      approvalBadges.value = badges
    } catch (e) {
      if (newest()) error.value = messageFor(e)
    } finally {
      if (newest()) loading.value = false
    }
  }

  async function open(id: string): Promise<void> {
    const mine = epoch
    const seq = ++openSeq
    const newest = () => mine === epoch && seq === openSeq
    // 다른 상담을 여는 동안에는 이전 상담을 비워, 새 상담을 읽는 중에 이전 상담을 고치지 못하게 한다
    if (current.value !== null && current.value.id !== id) {
      current.value = null
      quotes.value = []
    }
    loading.value = true
    error.value = ''
    try {
      const res = await supabase.from('consults').select(CONSULT_COLS).eq('id', id).maybeSingle()
      if (res.error) throw res.error
      if (!newest()) return
      if (res.data === null) {
        current.value = null
        quotes.value = []
        error.value = messageFor({ code: 'not_found' })
        return
      }
      const consult = toConsult(res.data as ConsultRow)
      const [qs, mem] = await Promise.all([readQuotes(consult), readMembers()])
      if (!newest()) return
      current.value = consult
      quotes.value = qs
      members.value = mem
    } catch (e) {
      if (newest()) error.value = messageFor(e)
    } finally {
      if (newest()) loading.value = false
    }
  }

  async function create(v: ConsultFields): Promise<string | null> {
    error.value = ''
    try {
      const res = await supabase.from('consults').insert(toDbFields(v)).select('id').single()
      if (res.error) throw res.error
      return (res.data as { id: string }).id
    } catch (e) {
      error.value = messageFor(e)
      return null
    }
  }

  // 상담 수정. version이 맞을 때만 고치고, 0행이면 다른 사람이 먼저 고친 것이다.
  // baseVersion은 편집을 시작할 때 본 version이다. 현재 상담의 version을 쓰면 그 뒤 다른 사람의 수정을 덮어쓴다.
  async function save(v: ConsultFields, baseVersion: number): Promise<boolean> {
    const mine = epoch
    const cur = current.value
    if (cur === null) return false
    error.value = ''
    try {
      const res = await supabase
        .from('consults')
        .update(toDbFields(v))
        .eq('id', cur.id)
        .eq('version', baseVersion)
        .select('version')
      if (res.error) throw res.error
      const rows = (res.data ?? []) as { version: number }[]
      if (rows.length === 0) {
        error.value = ERROR_MESSAGES.conflict
        return false
      }
      if (mine === epoch && current.value?.id === cur.id) {
        current.value = { ...current.value, ...v, version: rows[0].version }
      }
      return true
    } catch (e) {
      if (mine === epoch) error.value = messageFor(e)
      return false
    }
  }

  // 종료·재개·삭제. 종료·재개는 상담을 다시 읽고, 삭제는 지운 상담을 읽을 수 없으므로 비운다.
  async function act(kind: 'close' | 'reopen' | 'delete'): Promise<boolean> {
    const mine = epoch
    const cur = current.value
    if (cur === null) return false
    error.value = ''
    try {
      const res = await supabase.rpc(`consult_${kind}`, { p_id: cur.id, p_version: cur.version })
      if (res.error) throw res.error
      // 서버 호출 중 화면이 다른 상담으로 바뀌었으면 그 상담을 다시 읽거나 비우지 않는다
      if (mine !== epoch || current.value?.id !== cur.id) return true
      if (kind === 'delete') {
        // 진행 중인 열기를 무효로 만든다. 늦게 온 응답이 지운 상담을 되살리지 않고, 그 열기는 로딩도 끄지 못하므로 여기서 끈다.
        openSeq += 1
        loading.value = false
        current.value = null
        quotes.value = []
        return true
      }
      await open(cur.id)
      return true
    } catch (e) {
      if (mine === epoch) error.value = messageFor(e)
      return false
    }
  }

  // 현재 가격표로 빈 견적안을 만든다. 가격표가 없으면 만들지 않는다.
  async function createQuote(): Promise<string | null> {
    const mine = epoch
    const cur = current.value
    if (cur === null) return null
    error.value = ''
    try {
      const pl = await supabase.rpc('price_list_current')
      if (pl.error) throw pl.error
      const version = pl.data as VersionRpc | null
      if (version === null) {
        error.value = UI.consults.noPriceList
        return null
      }
      const res = await supabase
        .from('quotes')
        .insert({ consult_id: cur.id, price_list_version_id: version.id, input: emptyInput() })
        .select('id')
        .single()
      if (res.error) throw res.error
      const id = (res.data as { id: string }).id
      await refreshQuotes(cur, mine)
      return id
    } catch (e) {
      if (mine === epoch) error.value = messageFor(e)
      return null
    }
  }

  // 서명된 견적안으로 새 초안을 만든다(서버가 입력·가격표·원가를 복사한다).
  async function requote(quoteId: string): Promise<string | null> {
    const mine = epoch
    const cur = current.value
    if (cur === null) return null
    error.value = ''
    try {
      const res = await supabase.rpc('quote_requote', { p_quote_id: quoteId })
      if (res.error) throw res.error
      await refreshQuotes(cur, mine)
      return typeof res.data === 'string' ? res.data : null
    } catch (e) {
      if (mine === epoch) error.value = messageFor(e)
      return null
    }
  }

  // 초안 견적안 삭제. 지운 행이 없으면(권한 없음·이미 지움) 실패로 본다.
  async function deleteQuote(quoteId: string): Promise<boolean> {
    const mine = epoch
    const cur = current.value
    if (cur === null) return false
    error.value = ''
    try {
      const res = await supabase.from('quotes').delete().eq('id', quoteId).select('id')
      if (res.error) throw res.error
      if (((res.data ?? []) as unknown[]).length === 0) {
        error.value = messageFor({ code: 'not_found' })
        return false
      }
      await refreshQuotes(cur, mine)
      return true
    } catch (e) {
      if (mine === epoch) error.value = messageFor(e)
      return false
    }
  }

  return {
    list,
    current,
    quotes,
    members,
    approvalBadges,
    loading,
    error,
    loadList,
    open,
    create,
    save,
    act,
    createQuote,
    requote,
    deleteQuote,
  }
})
