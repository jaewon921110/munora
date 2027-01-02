import { parsePriceList, priceQuote, type DoorInput, type PriceList, type QuoteInput } from '@munora/pricing'
import { describe, expect, it } from 'vitest'
import {
  changedDoors, doorChoices, emptyInput, firstProblem, fitDoor, newDoor, parseCostDraft, parseCount, parseQtyDraft,
  parseRange, parseSizeDraft, quoteView, removeDoor, restoreDoor, shiftDrafts, signBlocker, followDoors, stripCost, toInput, lineKey, hasOldLines,
} from './quote'
import { UI } from '../messages'

// 시험용 가격표: 상품 2(3연동·여닫이), 그룹 2(필수 단일 색상, 선택 다중 부가), 수량당 그룹 1, 현장 표시 자동 항목 1, 지역 1
function fixture(): PriceList {
  return parsePriceList({
    version: 1,
    settings: { vatRatePct: 10, vatDisplay: 'exclusive', maxDiscountPct: 50, discountWarnPct: 20, costEstimatePct: 60 },
    products: [
      { id: 'p1', name: '3연동', price: 1_000_000, cost: 600_000, leaves: 3, auto: false, groupIds: ['color', 'extra', 'qty'], disabledOptionIds: [] },
      { id: 'p2', name: '여닫이', price: 500_000, leaves: 1, auto: false, groupIds: ['color'], disabledOptionIds: ['c3'] },
    ],
    groups: [
      { id: 'color', name: '색상', select: 'single', required: true, unit: 'fixed' },
      { id: 'extra', name: '부가', select: 'multi', required: false, unit: 'fixed' },
      { id: 'qty', name: '잠금', select: 'multi', required: false, unit: 'per_qty', qtyBasis: 'leaves' },
    ],
    options: [
      { id: 'c1', groupId: 'color', name: '화이트', price: 0 },
      { id: 'c2', groupId: 'color', name: '블랙', price: 60_000, cost: 30_000 },
      { id: 'c3', groupId: 'color', name: '그레이', price: 20_000 },
      { id: 'x1', groupId: 'extra', name: '도어스톱', price: 15_000 },
      { id: 'q1', groupId: 'qty', name: '잠금장치', price: 10_000, cost: 5_000 },
    ],
    autoItems: [
      { id: 'kick', name: '하부 몰딩', price: 15_000, unit: 'fixed', when: { match: 'all', conds: [{ type: 'context_flag', flag: 'kick' }] } },
    ],
    promos: [],
    areas: [{ id: 'r1', name: '서울', fee: 50_000 }],
  })
}

const fx = fixture()

function makeDoor(
  productId = 'p1',
  options: Record<string, string[]> = { color: ['c1'] },
  widthMm = 1200,
  heightMm = 2300,
  label = '현관',
): DoorInput {
  return { label, productId, options, context: { widthMm, heightMm, qty: {}, flags: [] } }
}

const base: QuoteInput = {
  doors: [makeDoor(), makeDoor('p2', { color: ['c1'] }, 900, 2100, '거실')],
  areaId: 'r1',
  custom: [{ name: '보강', qty: 2, price: 15_000 }],
  discountPct: 5,
}

describe('quoteView', () => {
  it('빈 입력은 예외 없이 빈 결과', () => {
    expect(quoteView(fx, emptyInput(), [])).toEqual({ doors: [], issues: [], total: null })
  })

  it('필수 그룹을 고르지 않은 문은 required 문제이고 합계가 없다', () => {
    const view = quoteView(fx, { ...base, doors: [makeDoor('p1', { color: [] })] }, [])
    expect(view.doors[0].issues).toEqual([expect.objectContaining({ code: 'required', groupId: 'color' })])
    expect(view.total).toBeNull()
  })

  it.each([
    [0, true],
    [299, true],
    [3001, true],
    [1200.5, true],
    [300, false],
    [3000, false],
  ])('폭 %s mm → 폭 문제 %s', (widthMm, bad) => {
    const view = quoteView(fx, { ...base, doors: [makeDoor('p1', { color: ['c1'] }, widthMm, 2300)] }, [])
    expect(view.doors[0].issues.some((i) => i.code === 'width')).toBe(bad)
  })

  it.each([
    [0, true],
    [299, true],
    [3001, true],
    [300, false],
    [3000, false],
  ])('높이 %s mm → 높이 문제 %s', (heightMm, bad) => {
    const view = quoteView(fx, { ...base, doors: [makeDoor('p1', { color: ['c1'] }, 1200, heightMm)] }, [])
    expect(view.doors[0].issues.some((i) => i.code === 'height')).toBe(bad)
  })

  it('문 2개 중 하나만 문제여도 다른 문의 result.net은 계산된다', () => {
    const view = quoteView(fx, { ...base, doors: [makeDoor(), makeDoor('p1', { color: [] }, 1200, 2300, '안방')] }, [])
    const expected = priceQuote(fx, { doors: [makeDoor()], areaId: null, custom: [], discountPct: 0 }).doors[0].net
    expect(view.doors[0].result?.net).toBe(expected)
    expect(view.total).toBeNull()
  })

  it('문제없는 입력은 priceQuote의 total과 같고, costs가 있으면 원가에 반영된다', () => {
    const view = quoteView(fx, base, [])
    expect(view.total?.total).toBe(priceQuote(fx, base).total)

    const withCost = { ...base, custom: [{ ...base.custom[0], cost: 5000 }] }
    const costed = quoteView(fx, base, [5000])
    expect(costed.total?.cost).toBe(priceQuote(fx, withCost).cost)
    expect(costed.total?.cost).not.toBe(view.total?.cost)
  })

  it('가격표에 없는 productId는 product 문제이고 예외가 없다', () => {
    const view = quoteView(fx, { ...base, doors: [makeDoor('zz')] }, [])
    expect(view.doors[0]).toMatchObject({ result: null, issues: [expect.objectContaining({ code: 'product' })] })
    expect(view.total).toBeNull()
  })

  it('가격표에 없는 areaId는 area 문제이고 합계가 없다', () => {
    const view = quoteView(fx, { ...base, areaId: 'nope' }, [])
    expect(view.issues).toEqual([expect.objectContaining({ code: 'area' })])
    expect(view.total).toBeNull()
  })

  it.each([
    ['이름이 빈 칸', { name: ' ', qty: 1, price: 1000 }],
    ['수량이 0', { name: '보강', qty: 0, price: 1000 }],
  ])('직접 입력 %s → custom 문제이고 합계가 없다', (_label, custom) => {
    const view = quoteView(fx, { ...base, custom: [custom] }, [])
    expect(view.issues).toEqual([expect.objectContaining({ code: 'custom' })])
    expect(view.total).toBeNull()
  })

  it('단일 선택 그룹에서 두 개를 고르면 옵션 문제(한 개만 고를 수 있다는 문구)이다', () => {
    const view = quoteView(fx, { ...base, doors: [makeDoor('p1', { color: ['c1', 'c2'] })] }, [])
    expect(view.doors[0].issues).toEqual([
      { code: 'option', groupId: 'color', message: '색상 옵션은 한 개만 고를 수 있습니다.' },
    ])
    expect(view.total).toBeNull()
  })

  it('문이 31개면 상한 문제이고 계산 오류가 아니며 합계가 없다', () => {
    const doors = Array.from({ length: 31 }, () => makeDoor())
    const view = quoteView(fx, { ...base, doors }, [])
    expect(view.issues).toEqual([{ code: 'limit', message: '문은 30개까지 넣을 수 있습니다.' }])
    expect(view.total).toBeNull()
  })

  it('직접 입력이 31개면 상한 문제이고 합계가 없다', () => {
    const custom = Array.from({ length: 31 }, () => ({ name: '보강', qty: 1, price: 1000 }))
    const view = quoteView(fx, { ...base, custom }, [])
    expect(view.issues).toEqual([{ code: 'limit', message: '직접 입력 항목은 30개까지 넣을 수 있습니다.' }])
    expect(view.total).toBeNull()
  })
})

describe('stripCost', () => {
  it('복사본에서만 cost를 지운다', () => {
    const input: QuoteInput = { ...base, custom: [{ name: '보강', qty: 1, price: 1000, cost: 500 }] }
    expect(JSON.stringify(stripCost(input))).not.toContain('"cost"')
    expect(input.custom[0].cost).toBe(500)
  })

  it('작업 항목 표시는 원가를 지우거나 DB 값을 되살려도 남는다', () => {
    const custom = [{ name: '철거비', qty: 2, price: 50_000, item: 'w1', perDoor: true }]
    expect(stripCost({ ...base, custom }).custom).toEqual(custom)
    expect(toInput({ ...base, custom }).custom).toEqual(custom)
  })
})

describe('followDoors', () => {
  it('문당 줄의 수량은 문 수를 따라가고, 다른 줄은 둔다', () => {
    const doors = [makeDoor('p1'), makeDoor('p1'), makeDoor('p1')]
    const input: QuoteInput = { ...base, doors, custom: [
      { name: '철거비', qty: 2, price: 1, perDoor: true },
      { name: '어긋난 줄', qty: 5, price: 1, perDoor: true },
      { name: '현장당', qty: 2, price: 1 },
    ] }
    followDoors(input)
    expect(input.custom.map((c) => c.qty)).toEqual([3, 3, 2])
  })
})

describe('fitDoor', () => {
  it('다른 상품으로 바꾸면 연결 안 된 그룹·비활성 옵션을 빼고 단일 그룹은 하나만 남긴다', () => {
    const door = makeDoor('p1', { color: ['c3', 'c1'], extra: ['x1'], qty: ['q1'] }, 1000, 2000, '현관')
    const out = fitDoor(fx, door, 'p2')
    expect(out).toMatchObject({ label: '현관', productId: 'p2', context: door.context })
    expect(out.options).toEqual({ color: ['c1'] })
  })

  it('단일 그룹의 여러 선택 중 첫 번째만 남긴다', () => {
    expect(fitDoor(fx, makeDoor('p1', { color: ['c2', 'c1'] }), 'p2').options).toEqual({ color: ['c2'] })
  })

  it('가격표에서 여닫이가 아니게 된 문은 여닫이 방식을 뺀다', () => {
    const door: DoorInput = { ...makeDoor('p2'), swing: 'both' }
    const doc = (template?: string) => parsePriceList({ ...fx, looks: true, products: fx.products.map((p) => ({ ...p, template })) })
    expect(fitDoor(doc('swing_pair'), door, 'p2').swing).toBe('both')
    expect(fitDoor(doc('triple'), door, 'p2')).not.toHaveProperty('swing')
    expect(fitDoor(doc(), door, 'p2')).not.toHaveProperty('swing')
    // 문 모양이 없는 옛 가격표로는 알 수 없으므로 그대로 둔다
    expect(fitDoor(fx, door, 'p2').swing).toBe('both')
    expect(door.swing).toBe('both')
  })
})

describe('toInput', () => {
  it.each([[{}], [null], ['문자열'], [[1, 2]], [{ doors: 'x' }]])('모양이 아니면 빈 입력(%j)', (raw) => {
    expect(() => toInput(raw)).not.toThrow()
  })

  it('빈 객체와 null은 빈 입력과 같다', () => {
    expect(toInput({})).toEqual(emptyInput())
    expect(toInput(null)).toEqual(emptyInput())
  })
})

describe('newDoor', () => {
  it('문 번호로 이름을 만들고 치수는 0으로 시작한다', () => {
    expect(newDoor('p1', 2)).toEqual({ label: '문 2', productId: 'p1', options: {}, context: { widthMm: 0, heightMm: 0, qty: {}, flags: [] } })
  })
})

describe('doorChoices', () => {
  it('상품에 연결된 그룹과 비활성 제외 옵션, 수량 기준, 현장 표시를 돌려준다', () => {
    const p2 = doorChoices(fx, 'p2')
    expect(p2.groups.map((g) => g.group.name)).toEqual(['색상'])
    expect(p2.groups[0].options.map((o) => o.id)).toEqual(['c1', 'c2'])
    expect(p2.qtyBases).toEqual([])
    expect(p2.flags).toEqual(['kick'])
    expect(doorChoices(fx, 'p1').qtyBases).toEqual(['leaves'])
  })

  it('가격표에 없는 상품이면 빈 값', () => {
    expect(doorChoices(fx, 'zz')).toEqual({ groups: [], qtyBases: [], flags: [] })
  })
})

describe('changedDoors', () => {
  it('단가가 바뀐 상품의 문 번호만 돌려준다', () => {
    const changed = parsePriceList({ ...fx, products: fx.products.map((p) => (p.id === 'p2' ? { ...p, price: 600_000 } : p)) })
    expect(changedDoors(quoteView(fx, base, []), quoteView(changed, base, []))).toEqual([1])
  })
})

describe('removeDoor', () => {
  const doors = [makeDoor('p1', {}, 1000, 2000, '현관'), makeDoor('p2', {}, 900, 2100, '거실'), makeDoor('p1', {}, 800, 2000, '안방')]

  it('가운데 문을 지우면 focus는 같은 번호(다음 문)다', () => {
    const out = removeDoor(doors, 1)
    expect(out.focus).toBe(1)
    expect(out.doors.map((d) => d.label)).toEqual(['현관', '안방'])
    expect(out.removed).toEqual({ door: doors[1], index: 1 })
  })

  it('마지막 문을 지우면 focus는 이전 문이다', () => {
    expect(removeDoor(doors, 2).focus).toBe(1)
  })

  it('문이 하나뿐이면 focus는 null(문 추가로 간다)', () => {
    expect(removeDoor([doors[0]], 0)).toEqual({ doors: [], removed: { door: doors[0], index: 0 }, focus: null })
  })

  it('입력 배열을 바꾸지 않는다', () => {
    const before = doors.length
    removeDoor(doors, 0)
    expect(doors).toHaveLength(before)
  })
})

describe('restoreDoor', () => {
  it('지운 문을 원래 자리에 넣는다', () => {
    const doors = [makeDoor('p1', {}, 1000, 2000, '현관'), makeDoor('p2', {}, 900, 2100, '거실'), makeDoor('p1', {}, 800, 2000, '안방')]
    const removed = removeDoor(doors, 1)
    expect(restoreDoor(removed.doors, removed.removed)).toEqual(doors)
  })

  it('입력 배열을 바꾸지 않는다', () => {
    const doors = [makeDoor('p1', {}, 1000, 2000, '현관')]
    const out = restoreDoor(doors, { door: makeDoor('p2', {}, 900, 2100, '거실'), index: 1 })
    expect(out.map((d) => d.label)).toEqual(['현관', '거실'])
    expect(doors).toHaveLength(1)
  })
})

describe('parseCount', () => {
  it('숫자만 있으면 그 값을 돌려준다', () => {
    expect(parseCount('1200', 100000)).toBe(1200)
    expect(parseCount(' 7 ', 100000)).toBe(7)
    expect(parseCount('0', 100000)).toBe(0)
  })

  it('상한은 그대로 받고 넘으면 null', () => {
    expect(parseCount('100000', 100000)).toBe(100000)
    expect(parseCount('100001', 100000)).toBeNull()
  })

  it.each([[''], ['   '], ['12a'], ['-1'], ['1.5'], ['1,200'], ['+3']])('숫자가 아닌 입력 %j는 null', (text) => {
    expect(parseCount(text, 100000)).toBeNull()
  })
})
describe('parseSizeDraft', () => {
  it('빈 칸(공백 포함)은 0 = 미입력으로 본다', () => {
    expect(parseSizeDraft('')).toBe(0)
    expect(parseSizeDraft('   ')).toBe(0)
  })

  it('숫자는 그 값, 숫자가 아니거나 상한을 넘으면 null', () => {
    expect(parseSizeDraft('1200')).toBe(1200)
    expect(parseSizeDraft('12a')).toBeNull()
    expect(parseSizeDraft('-1')).toBeNull()
    expect(parseSizeDraft('100001')).toBeNull()
  })
})

describe('parseQtyDraft', () => {
  it('빈 칸은 키를 지우는 값(clear)이다', () => {
    expect(parseQtyDraft('')).toBe('clear')
    expect(parseQtyDraft(' ')).toBe('clear')
  })

  it('숫자는 그 값(0 포함), 숫자가 아니면 null', () => {
    expect(parseQtyDraft('3')).toBe(3)
    expect(parseQtyDraft('0')).toBe(0)
    expect(parseQtyDraft('3개')).toBeNull()
  })
})

describe('parseRange', () => {
  it('최솟값 이상 상한 이하의 정수만 받는다', () => {
    expect(parseRange('1', 1, 10)).toBe(1)
    expect(parseRange('0', 1, 10)).toBeNull()
    expect(parseRange('11', 1, 10)).toBeNull()
    expect(parseRange('2.5', 1, 10)).toBeNull()
  })
})

describe('parseCostDraft', () => {
  it('빈 칸은 원가 없음(clear), 0~상한 정수는 그 값, 나머지는 null', () => {
    expect(parseCostDraft(' ')).toBe('clear')
    expect(parseCostDraft('0')).toBe(0)
    expect(parseCostDraft('1000000000000')).toBe(1_000_000_000_000)
    expect(parseCostDraft('1000000000001')).toBeNull()
    expect(parseCostDraft('-1')).toBeNull()
  })
})

describe('signBlocker', () => {
  const view = quoteView(fx, base, [])
  const ok = { dirty: false, conflict: false, view, canSign: true, readonly: false }

  it('모두 통과하면 빈 문구', () => {
    expect(signBlocker(ok)).toBe('')
  })

  it('이유마다 서로 다른 비어 있지 않은 문구', () => {
    const reasons = [
      signBlocker({ ...ok, dirty: true }),
      signBlocker({ ...ok, conflict: true }),
      signBlocker({ ...ok, view: quoteView(fx, emptyInput(), []) }),
      signBlocker({ ...ok, canSign: false }),
      signBlocker({ ...ok, readonly: true }),
    ]
    for (const r of reasons) expect(r).not.toBe('')
    expect(new Set(reasons).size).toBe(reasons.length)
  })
})

describe('firstProblem', () => {
  it('문제가 없으면 null', () => {
    expect(firstProblem(quoteView(fx, base, []), base.doors)).toBeNull()
  })

  it('문 문제는 그 문의 번호(0부터)와 위치 이름을 붙인 문장을 돌려준다', () => {
    const doors = [makeDoor(), makeDoor('p2', {}, 900, 2100, '거실')]
    const input = { ...base, doors }
    expect(firstProblem(quoteView(fx, input, []), doors)).toEqual({
      door: 1,
      message: UI.quote.problem(2, '거실', UI.quote.issues.required('색상')),
    })
  })

  it('위치 이름이 기본값(문 n)이면 번호를 두 번 쓰지 않는다', () => {
    expect(UI.quote.problem(3, '문 3', '폭')).toBe('문 3: 폭')
    expect(UI.quote.removed(3, '문 3')).toBe('문 3 삭제됨')
    expect(UI.quote.problem(3, '거실', '폭')).toBe('문 3(거실): 폭')
  })

  it('문과 상관없는 계약 항목 문제는 door를 null로 준다', () => {
    const input = { ...base, doors: [makeDoor()], custom: [{ name: '', qty: 1, price: 0 }] }
    expect(firstProblem(quoteView(fx, input, []), input.doors)).toEqual({ door: null, message: UI.quote.issues.custom })
  })
})

describe('shiftDrafts', () => {
  it('지운 줄의 칸 글자는 버리고, 뒤 줄 번호는 한 칸 당기고, 할인 칸은 그대로 둔다', () => {
    const drafts = { discount: 'x', '0:qty': 'a', '1:price': 'b', '2:cost': 'c' }
    expect(shiftDrafts(drafts, 1)).toEqual({ discount: 'x', '0:qty': 'a', '1:cost': 'c' })
  })
})

describe('줄 번호', () => {
  const custom = (lines: Record<string, unknown>[]) => toInput({ custom: lines })

  it('toInput은 줄 번호를 남기고, 원가 키는 청구 줄이면 항목 id다', () => {
    const input = custom([{ name: 'a', qty: 1, price: 1, id: 'x' }, { name: 'b', qty: 1, price: 1, item: 'w1' }])
    expect(input.custom.map(lineKey)).toEqual(['x', 'w1'])
  })

  it('번호 없는 일반 줄이 있으면 예전 초안이다(청구 줄과 번호 있는 줄은 아니다)', () => {
    const custom = (lines: object[]) => ({ doors: [], areaId: null, discountPct: 0, custom: lines }) as unknown as QuoteInput
    expect(hasOldLines(custom([{ name: 'a', qty: 1, price: 1 }]))).toBe(true)
    expect(hasOldLines(custom([{ name: 'a', qty: 1, price: 1, id: 'l1' }, { name: '철거비', qty: 1, price: 1, item: 'w1' }]))).toBe(false)
    expect(hasOldLines(custom([]))).toBe(false)
  })
})

describe('toInput의 열림 방향', () => {
  it('좌·우는 남기고 다른 값은 버린다', () => {
    const raw = { doors: [{ openSide: 'right' }, { openSide: 'up' }, {}] }
    expect(toInput(raw).doors.map((d) => d.openSide)).toEqual(['right', undefined, undefined])
    expect('openSide' in toInput(raw).doors[1]).toBe(false)
    expect(toInput({ doors: [{ swing: 'both' }, { swing: 'up' }] }).doors.map((d) => d.swing)).toEqual(['both', undefined])
  })
})

describe('개수 입력 옵션', () => {
  const door = (extra: Record<string, unknown>) => ({ label: '문', productId: 'p1', options: { extra: ['x1'] }, context: { widthMm: 0, heightMm: 0, qty: {}, flags: [] }, ...extra })

  it('toInput은 개수를 지키고 쓸 수 없는 값은 버린다', () => {
    const raw = { doors: [door({ counts: { x1: 3, a: 0, b: 1.5, c: '2', d: 1000 } })] }
    expect(toInput(raw).doors[0].counts).toEqual({ x1: 3 })
    expect(toInput({ doors: [door({})] }).doors[0]).not.toHaveProperty('counts')
  })

  it('상품을 바꿔 빠진 옵션의 개수는 함께 뺀다', () => {
    const d = door({ counts: { x1: 3 } }) as DoorInput
    expect(fitDoor(fixture(), d, 'p1').counts).toEqual({ x1: 3 })
    expect(fitDoor(fixture(), d, 'p2')).not.toHaveProperty('counts')
  })
})
