import { z } from 'zod'
import { PricingError } from './errors.ts'
import type { Context } from './price.ts'
import { QTY_BASIS } from './schema.ts'

export interface DoorInput {
  label: string
  productId: string
  options: Record<string, string[]>
  context: Context
}

export interface CustomItem {
  name: string
  qty: number
  price: number
  cost?: number
}

export interface QuoteInput {
  doors: DoorInput[]
  areaId: string | null
  custom: CustomItem[]
  discountPct: number
}

export const QUOTE_LIMITS = {
  maxDoors: 30,
  labelMax: 40,
  customNameMax: 60,
  maxCustom: 30,
  maxFlags: 20,
  maxMm: 100_000,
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
})

const custom = z.strictObject({
  name: text(QUOTE_LIMITS.customNameMax),
  qty: z.int().min(1),
  price: won,
  cost: won.optional(),
})

const quoteInput = z.strictObject({
  doors: z.array(door).min(1).max(QUOTE_LIMITS.maxDoors),
  areaId: id.nullable(),
  custom: z.array(custom).max(QUOTE_LIMITS.maxCustom),
  discountPct: z.int().min(0).max(100),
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
