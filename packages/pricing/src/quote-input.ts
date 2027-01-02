import { z } from 'zod'
import { PricingError } from './errors.ts'
import type { Context } from './price.ts'
import { QTY_BASIS } from './schema.ts'

export interface DoorInput {
  label: string
  productId: string
  options: Record<string, string[]>
  context: Context
  // 개수 입력 옵션(per_count)의 개수. 옵션 id → 개수, 없으면 1
  counts?: Record<string, number>
  // 열림 방향(보는 쪽 기준). 고르지 않았으면 없다
  openSide?: 'left' | 'right'
  // 여닫이 방식: 90° 집안쪽·90° 현관쪽·180° 양방향. 고르지 않았으면 없다
  swing?: 'house' | 'hall' | 'both'
}

export interface CustomItem {
  name: string
  qty: number
  price: number
  cost?: number
  // 일반 줄의 번호. 원가가 이 번호(청구 줄은 item)로 저장된다
  id?: string
  // 작업 항목(0050)에서 넣은 청구 줄. 시공 완료 때 이 표시로 작업비를 잡는다
  item?: string
  // 문당 항목: 수량이 문 수를 따라간다
  perDoor?: boolean
}

export interface QuoteInput {
  doors: DoorInput[]
  areaId: string | null
  custom: CustomItem[]
  discountPct: number
  // 결제 수단. 현금이면 부가세를 더하지 않는다. 고르지 않았으면 카드와 같다
  pay?: 'cash' | 'card'
}

export const QUOTE_LIMITS = {
  maxDoors: 30,
  labelMax: 40,
  customNameMax: 60,
  maxCustom: 30,
  maxFlags: 20,
  maxMm: 100_000,
  maxCount: 999,
} as const

const id = z.string().min(1)
const mm = z.int().min(0).max(QUOTE_LIMITS.maxMm)
const won = z.int().min(0)
// 앞뒤 공백을 잘라낸 뒤 길이를 검사한다.
const text = (max: number) => z.string().trim().min(1).max(max)

const door = z.strictObject({
  label: text(QUOTE_LIMITS.labelMax),
  productId: id,
  options: z.record(z.string(), z.array(id)),
  context: z.strictObject({
    widthMm: mm,
    heightMm: mm,
    qty: z.partialRecord(z.enum(QTY_BASIS), z.int().min(0)),
    flags: z.array(id).max(QUOTE_LIMITS.maxFlags),
  }),
  counts: z.record(z.string(), z.int().min(1).max(QUOTE_LIMITS.maxCount)).optional(),
  openSide: z.enum(['left', 'right']).optional(),
  swing: z.enum(['house', 'hall', 'both']).optional(),
})

const custom = z.strictObject({
  name: text(QUOTE_LIMITS.customNameMax),
  qty: z.int().min(1),
  price: won,
  cost: won.optional(),
  id: id.max(64).optional(),
  item: id.optional(),
  perDoor: z.boolean().optional(),
})

const quoteInput = z.strictObject({
  doors: z.array(door).min(1).max(QUOTE_LIMITS.maxDoors),
  areaId: id.nullable(),
  custom: z.array(custom).max(QUOTE_LIMITS.maxCustom),
  discountPct: z.int().min(0).max(100),
  pay: z.enum(['cash', 'card']).optional(),
})

// 견적안 입력 모양을 검사한다. 첫 문제를 PricingError('invalid_input')로 던진다.
export function parseQuoteInput(input: unknown): QuoteInput {
  const parsed = quoteInput.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw new PricingError('invalid_input', `${issue.path.join('.')}: ${issue.message}`)
  }
  return parsed.data
}
