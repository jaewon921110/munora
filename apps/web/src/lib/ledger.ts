// 거래처 원장의 타입과 화면 계산. 잔액은 서버가 더해 주고, 여기서는 합계·검색·문구만 만든다.
import { UI } from '../messages'
import { formatWon, parseWon } from './pricing'

export type VendorKind = 'supplier' | 'customer' | 'both'
export type EntryKind = 'purchase' | 'payment' | 'sale' | 'receipt'

export interface Vendor {
  id: string
  name: string
  kind: VendorKind
  memo: string
  active: boolean
  version: number
  // 사업자 정보(0048). 빈 글이면 입력하지 않은 것
  bizNo: string
  ownerName: string
  phone: string
  email: string
  address: string
  // 매입 − 지급, 매출 − 입금. 취소한 기록은 빠져 있다
  payable: number
  receivable: number
}

export interface LedgerEntry {
  id: string
  date: string
  kind: EntryKind
  amount: number
  memo: string
  createdByName: string
  voidedAt: string | null
}

export interface VendorLedger {
  // 업체 시간대의 오늘
  today: string
  vendor: Vendor
  entries: LedgerEntry[]
  // 마감한 달(YYYY-MM). 그 달의 기록은 바꿀 수 없다
  closedMonths: string[]
}

export const VENDOR_INFO = ['bizNo', 'ownerName', 'phone', 'email', 'address'] as const

export interface VendorInput extends Record<(typeof VENDOR_INFO)[number], string> {
  name: string
  kind: VendorKind
  memo: string
  active: boolean
}

export interface EntryInput {
  date: string
  kind: EntryKind
  amount: number
  memo: string
}

export const MAX_AMOUNT = 100_000_000_000

export function parseAmount(text: string): number | null {
  const n = parseWon(text)
  return n !== null && n >= 1 && n <= MAX_AMOUNT ? n : null
}

export function totals(vendors: Vendor[]): { payable: number; receivable: number } {
  return vendors.reduce(
    (t, v) => ({ payable: t.payable + v.payable, receivable: t.receivable + v.receivable }),
    { payable: 0, receivable: 0 },
  )
}

export function filterVendors(vendors: Vendor[], query: string): Vendor[] {
  const q = query.trim().toLowerCase()
  return q === '' ? vendors : vendors.filter((v) => v.name.toLowerCase().includes(q))
}

export function balanceText(side: 'payable' | 'receivable', amount: number): string {
  const base = `${UI.ledger[side]} ${formatWon(amount)}원`
  if (amount >= 0) return base
  return `${base} ${side === 'payable' ? UI.ledger.overPaid : UI.ledger.overReceived}`
}

export function summaryTexts(vendor: Vendor): string[] {
  const texts = (['payable', 'receivable'] as const)
    .filter((side) => vendor[side] !== 0)
    .map((side) => balanceText(side, vendor[side]))
  return texts.length > 0 ? texts : [UI.ledger.noBalance]
}
