import type { PriceList } from '@munora/pricing'
import type { Costs, ItemCosts } from './quote'

// 견적안 표 행(snake_case). 편집 스토어·상담 스토어·오프라인 사본이 함께 쓴다.
export const QUOTE_COLS = 'id, quote_no, consult_id, status, version, price_list_version_id, input'

// 견적에 끼워 읽는 원가 행(일대일). 권한이 없거나 행이 없으면 null.
export const COST_EMBED = 'quote_costs(custom, items)'
export type CostRow = { custom: Costs; items: ItemCosts } | null

export interface QuoteDbRow {
  id: string
  quote_no: string
  consult_id: string
  status: string
  version: number
  price_list_version_id: string
  input: unknown
}

export interface ApprovalDbRow {
  status: string
  expires_at: string
  created_at: string
  note: string | null
}

// 상담 화면의 견적안 목록 한 줄
export interface ListRow {
  id: string
  quote_no: string
  status: string
  input: unknown
  price_list_version_id: string
  created_at: string
  quote_approvals?: ApprovalDbRow[] | null
}

export const APPROVAL_COLS = 'quote_approvals(status, expires_at, created_at, note)'

export type CachedQuoteRow = QuoteDbRow & ListRow

export interface VersionRpc {
  id: string
  seq: number
  doc: PriceList
}
