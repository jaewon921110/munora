import { describe, expect, it } from 'vitest'
import { PricingError } from './errors.ts'
import { parseQuoteInput, QUOTE_LIMITS } from './quote-input.ts'

const okDoor = () => ({
  label: '현관',
  productId: 't1',
  options: { color: ['c1'] },
  context: { widthMm: 1200, heightMm: 2300, qty: {}, flags: [] },
})
const ok = () => ({ doors: [okDoor()], areaId: null, custom: [], discountPct: 0 })
const withDoor = (p: Record<string, unknown>) => ({ doors: [{ ...okDoor(), ...p }] })
const withCtx = (p: Record<string, unknown>) => ({
  doors: [{ ...okDoor(), context: { ...okDoor().context, ...p } }],
})

function codeOf(fn: () => unknown): string | null {
  try {
    fn()
    return null
  } catch (e) {
    return e instanceof PricingError ? e.code : 'not-pricing-error'
  }
}

describe('parseQuoteInput', () => {
  it('직접 입력 줄의 작업 항목 표시를 받는다', () => {
    const custom = [{ name: '철거비', qty: 2, price: 50_000, item: 'w1', perDoor: true }]
    expect(parseQuoteInput({ ...ok(), custom }).custom).toEqual(custom)
  })

  it('올바른 입력은 그대로 돌려준다', () => expect(parseQuoteInput(ok())).toEqual(ok()))

  it('위치 이름 앞뒤 공백은 잘라 저장한다', () =>
    expect(parseQuoteInput({ ...ok(), ...withDoor({ label: '  현관 ' }) }).doors[0].label).toBe('현관'))

  it('같은 위치 이름의 문 두 개를 허용한다', () =>
    expect(parseQuoteInput({ ...ok(), doors: [okDoor(), okDoor()] }).doors).toHaveLength(2))

  it('한계값은 통과한다', () => {
    const doors = Array.from({ length: QUOTE_LIMITS.maxDoors }, () => okDoor())
    const flags = Array.from({ length: QUOTE_LIMITS.maxFlags }, (_, i) => `f${i}`)
    expect(() =>
      parseQuoteInput({
        ...ok(),
        doors: doors.map((d) => ({ ...d, label: 'a'.repeat(QUOTE_LIMITS.labelMax), context: { ...d.context, widthMm: QUOTE_LIMITS.maxMm, flags } })),
        custom: Array.from({ length: QUOTE_LIMITS.maxCustom }, () => ({ name: 'b'.repeat(QUOTE_LIMITS.customNameMax), qty: 1, price: 0 })),
        discountPct: 100,
      }),
    ).not.toThrow()
  })

  it.each([
    ['문 0개', { doors: [] }],
    ['문 31개', { doors: Array(31).fill(okDoor()) }],
    ['위치 이름 공백뿐', withDoor({ label: '   ' })],
    ['위치 이름 41자', withDoor({ label: 'a'.repeat(41) })],
    ['폭 음수', withCtx({ widthMm: -1 })],
    ['폭 소수', withCtx({ widthMm: 1.5 })],
    ['폭 100001', withCtx({ widthMm: 100_001 })],
    ['모르는 수량 기준', withCtx({ qty: { doors: 2 } })],
    ['표시 21개', withCtx({ flags: Array.from({ length: 21 }, (_, i) => `f${i}`) })],
    ['직접 입력 이름 빈칸', { custom: [{ name: ' ', qty: 1, price: 1 }] }],
    ['직접 입력 수량 0', { custom: [{ name: 'a', qty: 0, price: 1 }] }],
    ['직접 입력 단가 음수', { custom: [{ name: 'a', qty: 1, price: -1 }] }],
    ['할인율 101', { discountPct: 101 }],
    ['할인율 소수', { discountPct: 1.5 }],
    ['모르는 키', { extra: 1 }],
    ['문에 모르는 키', withDoor({ note: 'x' })],
  ])('%s → invalid_input', (_n, patch) =>
    expect(codeOf(() => parseQuoteInput({ ...ok(), ...patch }))).toBe('invalid_input'))
})

describe('열림 방향', () => {
  it('좌·우는 받고 그대로 돌려준다', () => {
    for (const openSide of ['left', 'right']) {
      expect(parseQuoteInput({ ...ok(), ...withDoor({ openSide }) }).doors[0].openSide).toBe(openSide)
    }
  })

  it('다른 값은 거절한다', () => {
    expect(codeOf(() => parseQuoteInput({ ...ok(), ...withDoor({ openSide: 'up' }) }))).toBe('invalid_input')
  })
})
