import type { PriceList } from '@munora/pricing'

// 견적안 표 행(snake_case). 편집 스토어·상담 스토어·오프라인 사본이 함께 쓴다.
export const QUOTE_COLS = 'id, quote_no, consult_id, status, version, price_list_version_id, input'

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
