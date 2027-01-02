import {
  PricingError, priceQuote, QUOTE_LIMITS,
  type DoorInput, type DoorResult, type PriceList, type QtyBasis, type QuoteInput, type QuoteResult,
} from '@munora/pricing'
import { UI } from '../messages'

// 치수 허용 범위(mm). 임시값이며 이 상수 한 곳에서만 바꾼다.
export const SIZE_RANGE = { min: 300, max: 3000 } as const

// 계약 항목 원가(직접 입력 줄과 같은 길이). null이면 원가를 넣지 않고 추정한다.
export type Costs = (number | null)[]
// 줄 키(lineKey) → 원가
export type ItemCosts = Record<string, number | null>

type Line = QuoteInput['custom'][number]
// 원가가 붙는 키. 청구 줄은 작업 항목 id라 뺐다 넣어도 남고, 일반 줄은 줄 번호다(0054)
export const lineKey = (line: Line): string => line.item ?? line.id ?? ''
// 견적 안에서만 겹치지 않으면 된다(randomUUID는 보안 연결에서만 있다)
export const newLineId = (): string => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)

// 번호 없는 일반 줄이 있는 입력은 0054 전에 남긴 초안이다(서버의 줄에는 모두 번호가 있다).
// 어느 줄이 어느 줄인지 알 수 없어, 올리면 원가가 지워지거나 다른 줄에 붙는다. 올리지 않는다.
export const hasOldLines = (input: QuoteInput): boolean => input.custom.some((l) => l.item === undefined && l.id === undefined)

const QTY_KEYS: QtyBasis[] = ['leaves', 'handle_leaves', 'panes']

export interface Issue {
  code: 'label' | 'product' | 'width' | 'height' | 'required' | 'option' | 'custom' | 'area' | 'limit' | 'engine'
  message: string
  groupId?: string
}

export interface DoorView {
  result: DoorResult | null
  issues: Issue[]
}

export interface QuoteView {
  doors: DoorView[]
  issues: Issue[]
  total: QuoteResult | null
}

export function emptyInput(): QuoteInput {
  return { doors: [], areaId: null, custom: [], discountPct: 0 }
}

const obj = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)

// 개수 입력 옵션의 개수. 1~999의 정수만 남기고, 남는 것이 없으면 undefined.
function countsOf(raw: unknown, keep?: Set<string>): Record<string, number> | undefined {
  const kept = Object.entries(obj(raw)).filter(
    ([id, n]) => Number.isInteger(n) && (n as number) >= 1 && (n as number) <= QUOTE_LIMITS.maxCount && (keep?.has(id) ?? true),
  )
  return kept.length === 0 ? undefined : (Object.fromEntries(kept) as Record<string, number>)
}

// DB jsonb를 입력 모양에 맞춘다. 맞지 않는 값은 빈 값으로 바꾸고 예외를 던지지 않는다.
export function toInput(raw: unknown): QuoteInput {
  const o = obj(raw)
  return {
    doors: arr(o.doors).map((d) => {
      const x = obj(d)
      const ctx = obj(x.context)
      const qtyRaw = obj(ctx.qty)
      const qty: Partial<Record<QtyBasis, number>> = {}
      for (const k of QTY_KEYS) if (typeof qtyRaw[k] === 'number') qty[k] = qtyRaw[k] as number
      const options: Record<string, string[]> = {}
      for (const [groupId, ids] of Object.entries(obj(x.options))) options[groupId] = arr(ids).map(str)
      const counts = countsOf(x.counts)
      return {
        label: str(x.label),
        productId: str(x.productId),
        options,
        context: {
          widthMm: num(ctx.widthMm),
          heightMm: num(ctx.heightMm),
          qty,
          flags: arr(ctx.flags).map(str),
        },
        ...(counts ? { counts } : {}),
        ...(x.openSide === 'left' || x.openSide === 'right' ? { openSide: x.openSide } : {}),
        ...(x.swing === 'house' || x.swing === 'hall' || x.swing === 'both' ? { swing: x.swing } : {}),
      }
    }),
    areaId: typeof o.areaId === 'string' ? o.areaId : null,
    custom: arr(o.custom).map((c) => {
      const x = obj(c)
      return { name: str(x.name), qty: num(x.qty), price: num(x.price), ...(typeof x.id === 'string' ? { id: x.id } : {}), ...(typeof x.item === 'string' ? { item: x.item } : {}), ...(x.perDoor === true ? { perDoor: true } : {}) }
    }),
    discountPct: num(o.discountPct),
    ...(o.pay === 'cash' || o.pay === 'card' ? { pay: o.pay } : {}),
  }
}

export function newDoor(productId: string, n: number): DoorInput {
  return { label: `문 ${n}`, productId, options: {}, context: { widthMm: 0, heightMm: 0, qty: {}, flags: [] } }
}

// 문당 청구 줄의 수량은 문 수다(서명 때 서버도 확인한다)
export function followDoors(input: QuoteInput): void {
  for (const line of input.custom) if (line.perDoor) line.qty = Math.max(1, input.doors.length)
}

// 기기에 두는 가격표에서 원가를 뺀다(DB의 strip_doc_cost와 같은 자리)
export function stripDocCost(doc: PriceList): PriceList {
  const copy = JSON.parse(JSON.stringify(doc)) as PriceList
  type Row = { cost?: number; widthExtra?: { cost?: number }; heightExtra?: { cost?: number } }
  for (const row of [...copy.products, ...copy.options, ...copy.autoItems] as Row[]) {
    delete row.cost
    delete row.widthExtra?.cost
    delete row.heightExtra?.cost
  }
  copy.settings.costEstimatePct = 0
  return copy
}

// 복사본을 만들고 직접 입력 항목의 cost를 뺀다. 원본은 바꾸지 않는다.
export function stripCost(input: QuoteInput): QuoteInput {
  const copy = JSON.parse(JSON.stringify(input)) as QuoteInput
  for (const line of copy.custom) delete line.cost
  return copy
}

// 문의 상품을 바꾼다. 연결 안 된 그룹·비활성 옵션·없는 옵션을 빼고, 단일 그룹은 하나만 남긴다. 치수·label은 그대로.
export function fitDoor(doc: PriceList, door: DoorInput, productId: string): DoorInput {
  const { counts: before, ...rest } = door
  const product = doc.products.find((p) => p.id === productId)
  if (!product) return { ...rest, productId, options: {} }
  const options: Record<string, string[]> = {}
  for (const groupId of product.groupIds) {
    const group = doc.groups.find((g) => g.id === groupId)
    if (!group) continue
    const allowed = new Set(
      doc.options.filter((o) => o.groupId === groupId && !product.disabledOptionIds.includes(o.id)).map((o) => o.id),
    )
    const kept = [...new Set(door.options[groupId] ?? [])].filter((id) => allowed.has(id))
    if (kept.length > 0) options[groupId] = group.select === 'single' ? kept.slice(0, 1) : kept
  }
  const counts = countsOf(before, new Set(Object.values(options).flat()))
  // 새 가격표에서 여닫이가 아니게 된 문에 여닫이 방식이 남으면 계약서에 잘못 적힌다
  if (doc.looks && !product.template?.startsWith('swing')) delete rest.swing
  return { ...rest, productId, options, ...(counts ? { counts } : {}) }
}

// 상품 화면용 선택지: 연결된 그룹(비활성 옵션 제외), 수량 기준, 현장 표시 조건 값.
export function doorChoices(doc: PriceList, productId: string): {
  groups: { group: PriceList['groups'][number]; options: PriceList['options'] }[]
  qtyBases: QtyBasis[]
  flags: string[]
} {
  const product = doc.products.find((p) => p.id === productId)
  if (!product) return { groups: [], qtyBases: [], flags: [] }
  const groups = product.groupIds.flatMap((groupId) => {
    const group = doc.groups.find((g) => g.id === groupId)
    if (!group) return []
    const options = doc.options.filter((o) => o.groupId === groupId && !product.disabledOptionIds.includes(o.id))
    return [{ group, options }]
  })
  const bases: QtyBasis[] = [
    ...groups.flatMap(({ group }) => (group.unit === 'per_qty' && group.qtyBasis ? [group.qtyBasis] : [])),
    ...doc.autoItems.flatMap((a) => (a.unit === 'per_qty' && a.qtyBasis ? [a.qtyBasis] : [])),
  ]
  const flags = [...doc.autoItems, ...doc.promos].flatMap((x) =>
    x.when.conds.flatMap((c) => (c.type === 'context_flag' ? [c.flag] : [])),
  )
  return { groups, qtyBases: [...new Set(bases)], flags: [...new Set(flags)] }
}

// 엔진 오류 → 화면 문제. 엔진은 첫 오류만 던지므로 하나만 만든다.
function engineIssue(doc: PriceList, error: unknown): Issue {
  if (error instanceof PricingError) {
    switch (error.code) {
      case 'unknown_product':
        return { code: 'product', message: UI.quote.issues.product }
      case 'required_missing': {
        const name = doc.groups.find((g) => g.id === error.detail)?.name ?? ''
        return { code: 'required', groupId: error.detail ?? '', message: UI.quote.issues.required(name) }
      }
      case 'too_many_options': {
        const name = doc.groups.find((g) => g.id === error.detail)?.name ?? ''
        return { code: 'option', groupId: error.detail ?? '', message: UI.quote.issues.tooMany(name) }
      }
      case 'unknown_option':
      case 'option_not_allowed':
        return { code: 'option', message: UI.quote.issues.option }
    }
  }
  return { code: 'engine', message: UI.quote.issues.engine }
}

// 문 하나: 검사 문제를 먼저 모으고, 상품을 알 수 있고 치수가 맞을 때만 엔진으로 계산한다. label이 빈 문은 '-'로 계산한다.
function doorView(doc: PriceList, d: DoorInput): DoorView {
  const issues: Issue[] = []
  const label = d.label.trim()
  const labelOk = label.length > 0 && label.length <= QUOTE_LIMITS.labelMax
  if (!labelOk) issues.push({ code: 'label', message: UI.quote.issues.label })
  const { min, max } = SIZE_RANGE
  if (!Number.isInteger(d.context.widthMm) || d.context.widthMm < min || d.context.widthMm > max) {
    issues.push({ code: 'width', message: UI.quote.issues.width(min, max) })
  }
  if (!Number.isInteger(d.context.heightMm) || d.context.heightMm < min || d.context.heightMm > max) {
    issues.push({ code: 'height', message: UI.quote.issues.height(min, max) })
  }
  const sizeBad = issues.some((i) => i.code === 'width' || i.code === 'height')
  if (!doc.products.some((p) => p.id === d.productId)) {
    issues.push({ code: 'product', message: UI.quote.issues.product })
    return { result: null, issues }
  }
  if (sizeBad) return { result: null, issues }
  try {
    const door = { ...d, label: labelOk ? d.label : '-' }
    const result = priceQuote(doc, { doors: [door], areaId: null, custom: [], discountPct: 0 }).doors[0]
    return { result, issues }
  } catch (error) {
    return { result: null, issues: [...issues, engineIssue(doc, error)] }
  }
}

// 견적 전체 검사와 계산. 문 하나라도 문제가 있거나 계약 항목에 문제가 있으면 합계는 없다.
export function quoteView(doc: PriceList, input: QuoteInput, costs: Costs): QuoteView {
  const doors = input.doors.map((d) => doorView(doc, d))
  const issues: Issue[] = []
  if (input.doors.length > QUOTE_LIMITS.maxDoors) {
    issues.push({ code: 'limit', message: UI.quote.issues.limit.doors(QUOTE_LIMITS.maxDoors) })
  }
  if (input.custom.length > QUOTE_LIMITS.maxCustom) {
    issues.push({ code: 'limit', message: UI.quote.issues.limit.custom(QUOTE_LIMITS.maxCustom) })
  }
  const customBad = input.custom.some((c) => {
    const name = c.name.trim()
    return name.length === 0 || name.length > QUOTE_LIMITS.customNameMax || !Number.isInteger(c.qty) || c.qty < 1
  })
  if (customBad) issues.push({ code: 'custom', message: UI.quote.issues.custom })
  if (input.areaId !== null && !doc.areas.some((a) => a.id === input.areaId)) {
    issues.push({ code: 'area', message: UI.quote.issues.area })
  }
  const blocked = input.doors.length === 0 || issues.length > 0 || doors.some((d) => d.issues.length > 0)
  let total: QuoteResult | null = null
  if (!blocked) {
    const custom = input.custom.map((c, i) => {
      const cost = costs[i]
      return cost == null
        ? { name: c.name, qty: c.qty, price: c.price }
        : { name: c.name, qty: c.qty, price: c.price, cost }
    })
    try {
      total = priceQuote(doc, { ...input, custom })
    } catch (error) {
      issues.push(engineIssue(doc, error))
    }
  }
  return { doors, issues, total }
}

// 바뀐 문 번호(0부터): 금액(net)이 달라졌거나 새 문제가 생긴 문.
export function changedDoors(before: QuoteView, after: QuoteView): number[] {
  const key = (i: Issue) => `${i.code}:${i.groupId ?? ''}`
  const changed: number[] = []
  after.doors.forEach((a, i) => {
    const b = before.doors[i]
    const newIssue = a.issues.some((x) => !b?.issues.some((y) => key(y) === key(x)))
    if (b?.result?.net !== a.result?.net || newIssue) changed.push(i)
  })
  return changed
}

// 문 삭제. 지운 문과 원래 자리를 돌려주고, 포커스는 다음 문(없으면 이전 문, 문이 없으면 null)으로 간다. 입력 배열은 바꾸지 않는다.
export function removeDoor(
  doors: DoorInput[],
  index: number,
): { doors: DoorInput[]; removed: { door: DoorInput; index: number }; focus: number | null } {
  const rest = doors.filter((_, i) => i !== index)
  const focus = rest.length === 0 ? null : Math.min(index, rest.length - 1)
  return { doors: rest, removed: { door: doors[index], index }, focus }
}

// 지운 문을 원래 자리에 다시 넣는다. 입력 배열은 바꾸지 않는다.
export function restoreDoor(doors: DoorInput[], removed: { door: DoorInput; index: number }): DoorInput[] {
  const out = doors.slice()
  out.splice(removed.index, 0, removed.door)
  return out
}

// 칸에 쓴 숫자 글자를 정수로 바꾼다. 빈 칸·숫자가 아닌 글자·음수·소수·상한 초과는 null.
export function parseCount(text: string, max: number): number | null {
  const t = text.trim()
  if (!/^[0-9]+$/.test(t)) return null
  const n = Number(t)
  return Number.isSafeInteger(n) && n <= max ? n : null
}

// 폭·높이 칸 글자를 mm로 바꾼다. 빈 칸(공백 포함)은 0 = 미입력(R12). 숫자가 아니거나 상한을 넘으면 null.
export function parseSizeDraft(text: string): number | null {
  return text.trim() === '' ? 0 : parseCount(text, QUOTE_LIMITS.maxMm)
}

// 수량 칸 글자. 빈 칸은 'clear'(키를 지워 상품 문짝 수를 쓴다), 숫자가 아니면 null.
export function parseQtyDraft(text: string): number | 'clear' | null {
  return text.trim() === '' ? 'clear' : parseCount(text, QUOTE_LIMITS.maxMm)
}

// 직접 입력 단가·원가 상한(DB 원가 규칙 0~1조). 임시 상수이며 이 한 곳에서만 바꾼다.
export const MONEY_MAX = 1_000_000_000_000

// 최솟값 이상 상한 이하의 정수 글자. 아니면 null.
export function parseRange(text: string, min: number, max: number): number | null {
  const n = parseCount(text, max)
  return n !== null && n >= min ? n : null
}

// 원가 칸 글자. 빈 칸은 'clear'(원가 없음 → 추정), 0~MONEY_MAX 정수는 그 값, 나머지는 null.
export function parseCostDraft(text: string): number | 'clear' | null {
  return text.trim() === '' ? 'clear' : parseCount(text, MONEY_MAX)
}

// 직접 입력 줄을 하나 지운 뒤 칸 글자 키를 맞춘다. 지운 줄의 글자는 버리고, 뒤 줄 번호는 한 칸 당기고, 할인 칸은 그대로 둔다.
export function shiftDrafts(drafts: Record<string, string>, removed: number): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, text] of Object.entries(drafts)) {
    const m = /^(\d+):(.+)$/.exec(key)
    if (m === null) {
      out[key] = text
      continue
    }
    const i = Number(m[1])
    if (i === removed) continue
    out[i > removed ? `${i - 1}:${m[2]}` : key] = text
  }
  return out
}

// 서명 화면으로 넘어가기 전 상태. dirty는 저장 안 된 변경이 있다는 뜻이다.
export interface SignState {
  dirty: boolean
  conflict: boolean
  view: QuoteView | null
  canSign: boolean
  readonly: boolean
}

// 서명을 막는 이유 문구. 모두 통과하면 ''.
export function signBlocker(s: SignState): string {
  if (s.dirty) return UI.quote.sign.dirty
  if (s.conflict) return UI.quote.sign.conflict
  if (s.view === null || s.view.total === null) return UI.quote.sign.noTotal
  if (!s.canSign) return UI.quote.sign.noPermission
  if (s.readonly) return UI.quote.sign.readonly
  return ''
}

export interface Problem {
  // 문제가 있는 문 번호(0부터). 계약 항목 문제면 null.
  door: number | null
  message: string
}

// 첫 문제: 문 문제를 문 순서대로 먼저 보고, 없으면 계약 항목 문제를 본다. 문제가 없으면 null.
export function firstProblem(view: QuoteView, doors: DoorInput[]): Problem | null {
  const i = view.doors.findIndex((d) => d.issues.length > 0)
  if (i >= 0) {
    return { door: i, message: UI.quote.problem(i + 1, doors[i].label.trim(), view.doors[i].issues[0].message) }
  }
  const q = view.issues[0]
  return q === undefined ? null : { door: null, message: q.message }
}
