import { describe, expect, it } from 'vitest'
import type { DoorInput } from '@munora/pricing'
import type { Composite, CompositeQuote } from './composites'
import type { CompositeCatalog, Look } from './doorLook'
import type { Quad } from './perspective'
import {
  alreadyPlaced,
  doorLabelOf,
  doorRowsOf,
  draftOf,
  fitBox,
  handleFromScreen,
  handleOnScreen,
  lookFor,
  moveCorner,
  newPlacement,
  pendingWrites,
  placementsOf,
  previewGroups,
  previewLook,
  previewLookFor,
  refreshVersions,
  savedOf,
  stageMatrix,
  toPixels,
  tween,
  type Placement,
} from './compositeEdit'
import { defaultHandle } from './doorShape'

const Q: Quad = [
  [0.2, 0.2],
  [0.8, 0.2],
  [0.8, 0.8],
  [0.2, 0.8],
]

const LOOK: Look = { template: 'triple', frame: '#ffffff', glass: 'clear', bars: 'none', handle: 'bar' }

const CATALOG: CompositeCatalog = {
  products: [
    { id: 'p-triple', name: '3연동', template: 'triple', hidden: false, groupIds: ['g-frame'], disabledOptionIds: [] },
    { id: 'p-none', name: '그림 없는 상품', template: null, hidden: false, groupIds: [], disabledOptionIds: [] },
  ],
  groups: [{ id: 'g-frame', name: '색', select: 'single', sort: 0, hidden: false }],
  options: [
    { id: 'o-dark', groupId: 'g-frame', name: '검정', look: { frame: '#111111' }, sort: 0, hidden: false },
    { id: 'o-none', groupId: 'g-frame', name: '없음', look: null, sort: 1, hidden: false },
  ],
}

function door(label: string, productId: string, options: Record<string, string[]> = {}): DoorInput {
  return { label, productId, options, context: { widthMm: 1000, heightMm: 2000, qty: {}, flags: [] } }
}

const QUOTE: CompositeQuote = {
  id: 'q1',
  quoteNo: 'Q-1',
  updatedAt: '2026-12-14T00:00:00Z',
  doors: [door('거실', 'p-triple', { 'g-frame': ['o-dark'] }), door('안방', 'p-triple'), door('현관', 'p-none')],
}

function comp(over: Partial<Composite> & { id: string }): Composite {
  return {
    photoId: 'ph1',
    quoteId: 'q1',
    doorNo: 0,
    doorLabel: '거실',
    productId: 'p-triple',
    corners: Q,
    handleAt: null,
    look: LOOK,
    version: 1,
    updatedAt: '2026-12-14T01:00:00Z',
    ...over,
  }
}

function placement(over: Partial<Placement> & { key: string }): Placement {
  return { saved: null, doorNo: 0, corners: Q, handleAt: [0.5, 0.5], dirty: false, orphan: false, ...over }
}

describe('moveCorner', () => {
  it('0~1 밖의 값은 0~1로 자른다', () => {
    expect(moveCorner(Q, 0, [-0.5, 0.5])[0]).toEqual([0, 0.5])
    expect(moveCorner(Q, 2, [1.5, 1.2])[2]).toEqual([1, 1])
  })
  it('꼬이는 이동은 원래 사각형을 그대로 돌려준다', () => {
    expect(moveCorner(Q, 0, [0.9, 0.9])).toEqual(Q)
  })
  it('입력 사각형을 바꾸지 않는다', () => {
    const copy = JSON.parse(JSON.stringify(Q)) as Quad
    moveCorner(Q, 1, [0.7, 0.3])
    expect(Q).toEqual(copy)
  })
})

describe('toPixels', () => {
  it('표시 크기에 맞춰 픽셀 값을 만들고 원래 0~1 값은 그대로 둔다', () => {
    expect(toPixels(Q, 500, 1000)).toEqual([
      [100, 200],
      [400, 200],
      [400, 800],
      [100, 800],
    ])
    expect(Q[0]).toEqual([0.2, 0.2])
  })
})

describe('placementsOf', () => {
  it('다른 견적의 배치는 빼고, 못 찾은 문은 orphan으로 둔다', () => {
    const rows = [
      comp({ id: 'a', doorNo: 0, doorLabel: '거실' }),
      comp({ id: 'b', quoteId: 'other' }),
      comp({ id: 'c', doorNo: 1, doorLabel: '없던 문', productId: 'p-gone' }),
    ]
    const ps = placementsOf(QUOTE, rows, CATALOG)
    expect(ps.map((p) => p.key)).toEqual(['a', 'c'])
    expect(ps[0]).toMatchObject({ doorNo: 0, orphan: false, dirty: false })
    expect(ps[1]).toMatchObject({ doorNo: 1, orphan: true })
  })
  it('저장된 자리가 바뀌어도 이름이 하나뿐이면 지금 자리에 붙는다', () => {
    const ps = placementsOf(QUOTE, [comp({ id: 'd', doorNo: 2, doorLabel: '거실' })], CATALOG)
    expect(ps[0]).toMatchObject({ doorNo: 0, orphan: false })
  })
  it('손잡이 위치가 없으면 모양의 기본 위치를 쓴다', () => {
    const ps = placementsOf(QUOTE, [comp({ id: 'a', handleAt: null })], CATALOG)
    expect(ps[0].handleAt).toEqual(defaultHandle('triple'))
  })
})

describe('draftOf', () => {
  it('look은 견적 문의 옵션으로 만들고, 고치기 초안은 id와 version을 유지한다', () => {
    const ps = placementsOf(QUOTE, [comp({ id: 'a', version: 7 })], CATALOG)
    const d = draftOf(ps[0], 'ph9', QUOTE, CATALOG)
    expect(d.look.frame).toBe('#111111')
    expect(d).toMatchObject({ id: 'a', version: 7, photoId: 'ph9', quoteId: 'q1', doorNo: 0, doorLabel: '거실', productId: 'p-triple' })
  })
  it('orphan은 저장된 문 값과 저장된 look을 쓴다', () => {
    const ps = placementsOf(QUOTE, [comp({ id: 'c', doorNo: 1, doorLabel: '없던 문', productId: 'p-gone' })], CATALOG)
    const d = draftOf(ps[0], 'ph1', QUOTE, CATALOG)
    expect(d).toMatchObject({ doorNo: 1, doorLabel: '없던 문', productId: 'p-gone', look: LOOK, id: 'c' })
  })
  it('새 배치 초안은 id와 version이 null이다', () => {
    const p = newPlacement(QUOTE, 1, CATALOG, { width: 1000, height: 1000 })
    if (p === null) throw new Error('새 배치가 없습니다')
    const d = draftOf(p, 'ph1', QUOTE, CATALOG)
    expect(d).toMatchObject({ id: null, version: null, doorNo: 1, doorLabel: '안방', productId: 'p-triple' })
    expect(d.look.frame).toBe('#C8C8C8')
  })
})

describe('lookFor와 newPlacement', () => {
  it('모양을 정할 수 없는 문은 새 배치를 만들 수 없다', () => {
    expect(newPlacement(QUOTE, 2, CATALOG, { width: 1000, height: 1000 })).toBeNull()
  })
  it('문 모양이 사라진 저장 배치는 저장된 look으로 그린다', () => {
    const ps = placementsOf(QUOTE, [comp({ id: 'e', doorNo: 2, doorLabel: '현관', productId: 'p-none' })], CATALOG)
    expect(lookFor(ps[0], QUOTE, CATALOG)).toEqual(LOOK)
  })
})

describe('doorLabelOf 문 이름 정리', () => {
  it('앞뒤 공백을 떼고, 빈 이름(공백만 포함)은 문 번호로 대신한다', () => {
    expect(doorLabelOf('  거실 ', 0)).toBe('거실')
    expect(doorLabelOf('', 0)).toBe('문 1')
    expect(doorLabelOf('   ', 2)).toBe('문 3')
  })
  it('40자를 넘는 이름은 40자로 자른다', () => {
    const long = 'ㄱ'.repeat(50)
    expect(doorLabelOf(long, 0)).toBe('ㄱ'.repeat(40))
    expect(Array.from(doorLabelOf(long, 0))).toHaveLength(40)
  })
})

describe('빈 이름 문과 저장 행 맞추기', () => {
  it('빈 이름 문은 문 번호 이름으로 저장되고, 저장된 행이 같은 문에 붙는다', () => {
    const quote: CompositeQuote = { ...QUOTE, doors: [QUOTE.doors[0], door('   ', 'p-triple'), QUOTE.doors[2]] }
    const saved = comp({ id: 'b', doorNo: 1, doorLabel: '문 2', productId: 'p-triple' })
    const ps = placementsOf(quote, [saved], CATALOG)
    expect(ps[0]).toMatchObject({ orphan: false, doorNo: 1 })
    const d = draftOf(ps[0], 'ph1', quote, CATALOG)
    expect(d.doorLabel).toBe('문 2')
  })
  it('40자 넘는 이름도 저장 이름으로 자른 값끼리 맞는다', () => {
    const long = 'ㄱ'.repeat(50)
    const quote: CompositeQuote = { ...QUOTE, doors: [door(long, 'p-triple'), QUOTE.doors[1], QUOTE.doors[2]] }
    const saved = comp({ id: 'c', doorNo: 0, doorLabel: 'ㄱ'.repeat(40), productId: 'p-triple' })
    expect(placementsOf(quote, [saved], CATALOG)[0].orphan).toBe(false)
  })
})

describe('fitBox', () => {
  it('사진 비율을 지키며 상자 안에 맞춘다', () => {
    expect(fitBox(1000, 2000, 500, 500)).toEqual({ width: 250, height: 500 })
    expect(fitBox(2000, 1000, 500, 500)).toEqual({ width: 500, height: 250 })
    expect(fitBox(10, 10, 0, 0)).toEqual({ width: 0, height: 0 })
  })
})

describe('손잡이 좌표', () => {
  it('문 안 가운데는 화면 가운데로 가고, 되돌리면 같은 값이다', () => {
    const m = stageMatrix(Q, 'triple', 500, 1000)
    const screen = handleOnScreen(m, 'triple', [0.5, 0.5])
    expect(screen[0]).toBeCloseTo(250, 6)
    expect(screen[1]).toBeCloseTo(500, 6)
    const back = handleFromScreen(m, 'triple', screen)
    expect(back[0]).toBeCloseTo(0.5, 6)
    expect(back[1]).toBeCloseTo(0.5, 6)
  })
  it('문 밖으로 끌면 0~1로 자른다', () => {
    const m = stageMatrix(Q, 'triple', 500, 1000)
    expect(handleFromScreen(m, 'triple', [-9999, 9999])).toEqual([0, 1])
  })
})

describe('손잡이 좌표: 기울어진 사각형', () => {
  it('기울어진 네 점에서도 문 안 점이 화면을 거쳐 같은 값으로 돌아온다', () => {
    const skew: Quad = [
      [0.1, 0.2],
      [0.9, 0.1],
      [0.8, 0.9],
      [0.25, 0.75],
    ]
    const m = stageMatrix(skew, 'triple', 500, 1000)
    for (const at of [
      [0.3, 0.6],
      [0.05, 0.95],
      [0.9, 0.1],
    ] as const) {
      const screen = handleOnScreen(m, 'triple', [at[0], at[1]])
      const back = handleFromScreen(m, 'triple', screen)
      expect(back[0]).toBeCloseTo(at[0], 6)
      expect(back[1]).toBeCloseTo(at[1], 6)
    }
  })
})

describe('previewLook', () => {
  it('원래 모양 객체를 바꾸지 않고, 뒤의 선택이 이기며, 모양 종류(template)는 그대로다', () => {
    const before = JSON.parse(JSON.stringify(LOOK)) as Look
    const out = previewLook(LOOK, [{ frame: '#123456' }, { glass: 'bronze' }, { frame: '#abcdef' }])
    expect(LOOK).toEqual(before)
    expect(out).toEqual({ ...LOOK, frame: '#abcdef', glass: 'bronze' })
    expect(out.template).toBe('triple')
  })
})

describe('tween 열림·닫힘 값', () => {
  it('0ms는 출발값, 600ms와 그 뒤는 도착값이다', () => {
    expect(tween(0, 0, 1, false)).toBe(0)
    expect(tween(600, 0, 1, false)).toBe(1)
    expect(tween(900, 0, 1, false)).toBe(1)
  })
  it('음수 경과는 출발값이다', () => {
    expect(tween(-50, 0, 1, false)).toBe(0)
  })
  it('ease-out cubic: 300ms는 출발값과 도착값 사이의 0.875 지점', () => {
    expect(tween(300, 0, 1, false)).toBeCloseTo(0.875, 9)
    expect(tween(300, 0.2, 0.6, false)).toBeCloseTo(0.2 + 0.4 * 0.875, 9)
  })
  it('거꾸로(1→0)도 같은 곡선을 따른다', () => {
    expect(tween(300, 1, 0, false)).toBeCloseTo(0.125, 9)
    expect(tween(600, 1, 0, false)).toBe(0)
  })
  it('움직임을 줄이면 바로 도착값이다', () => {
    expect(tween(0, 0, 1, true)).toBe(1)
    expect(tween(300, 0, 1, true)).toBe(1)
  })
})

describe('미리 보기 모양', () => {
  it('고른 값은 미리 보기에만 들어가고, 저장할 초안의 look은 그대로다', () => {
    const ps = placementsOf(QUOTE, [comp({ id: 'a' })], CATALOG)
    const before = draftOf(ps[0], 'ph1', QUOTE, CATALOG).look
    const shown = previewLookFor(ps[0], QUOTE, CATALOG, { 'g-frame': ['o-dark'] })
    expect(shown?.frame).toBe('#111111')
    const after = draftOf(ps[0], 'ph1', QUOTE, CATALOG).look
    expect(after).toEqual(before)
    expect(after.frame).toBe('#111111')
  })
  it('미리 고른 것을 모두 빼면 견적 옵션이 없는 기본 모양이 된다', () => {
    const ps = placementsOf(QUOTE, [comp({ id: 'a' })], CATALOG)
    expect(lookFor(ps[0], QUOTE, CATALOG)?.frame).toBe('#111111')
    expect(previewLookFor(ps[0], QUOTE, CATALOG, { 'g-frame': [] })?.frame).toBe('#C8C8C8')
  })
  it('지워진 옵션이 있는 문은 미리 고르기를 빼도 저장된 값 대신 기본값을 쓰지 않는다', () => {
    const gone = { ...QUOTE, doors: [door('거실', 'p-triple', { 'g-frame': ['o-dark', 'o-gone'] }), QUOTE.doors[1], QUOTE.doors[2]] }
    const ps = placementsOf(gone, [comp({ id: 'g', look: { ...LOOK, glass: 'bronze' } })], CATALOG)
    const base = lookFor(ps[0], gone, CATALOG)
    expect(base?.glass).toBe('bronze')
    expect(previewLookFor(ps[0], gone, CATALOG, { 'g-frame': [] })?.glass).toBe('bronze')
  })
  it('미리 고른 것이 없으면 견적 모양 그대로다', () => {
    const ps = placementsOf(QUOTE, [comp({ id: 'a' })], CATALOG)
    expect(previewLookFor(ps[0], QUOTE, CATALOG, {})).toEqual(lookFor(ps[0], QUOTE, CATALOG))
  })
})

describe('previewGroups 옵션 미리 보기 목록', () => {
  const C: CompositeCatalog = {
    products: [
      {
        id: 'p-x',
        name: '상품',
        template: 'triple',
        hidden: false,
        groupIds: ['g-a', 'g-b', 'g-hidden', 'g-empty', 'g-off'],
        disabledOptionIds: ['o-off'],
      },
    ],
    groups: [
      { id: 'g-a', name: '색', select: 'single', sort: 2, hidden: false },
      { id: 'g-b', name: '유리', select: 'multi', sort: 1, hidden: false },
      { id: 'g-hidden', name: '숨김 그룹', select: 'single', sort: 3, hidden: true },
      { id: 'g-empty', name: '그림 없는 그룹', select: 'single', sort: 4, hidden: false },
      { id: 'g-off', name: '끈 옵션만 있는 그룹', select: 'single', sort: 5, hidden: false },
      { id: 'g-other', name: '상품에 없는 그룹', select: 'single', sort: 0, hidden: false },
    ],
    options: [
      { id: 'o-a1', groupId: 'g-a', name: '검정', look: { frame: '#111111' }, sort: 0, hidden: false },
      { id: 'o-a-hidden', groupId: 'g-a', name: '숨김', look: { frame: '#222222' }, sort: 1, hidden: true },
      { id: 'o-a-nolook', groupId: 'g-a', name: '없음', look: null, sort: 2, hidden: false },
      { id: 'o-b1', groupId: 'g-b', name: '브론즈', look: { glass: 'bronze' }, sort: 0, hidden: false },
      { id: 'o-hidden-grp', groupId: 'g-hidden', name: '숨김 그룹 옵션', look: { glass: 'gray' }, sort: 0, hidden: false },
      { id: 'o-empty', groupId: 'g-empty', name: '그림 없음', look: null, sort: 0, hidden: false },
      { id: 'o-off', groupId: 'g-off', name: '끈 옵션', look: { bars: 'grid' }, sort: 0, hidden: false },
      { id: 'o-other', groupId: 'g-other', name: '다른 그룹', look: { bars: 'vertical' }, sort: 0, hidden: false },
    ],
  }
  it('상품 그룹 중 보일 옵션이 있는 것만 정렬해 준다', () => {
    const groups = previewGroups(C, 'p-x')
    expect(groups.map((g) => g.group.id)).toEqual(['g-b', 'g-a'])
    expect(groups[0].options.map((o) => o.id)).toEqual(['o-b1'])
    expect(groups[1].options.map((o) => o.id)).toEqual(['o-a1'])
  })
  it('모르는 상품이면 빈 목록이다', () => {
    expect(previewGroups(C, 'p-none')).toEqual([])
  })
})

describe('doorRowsOf', () => {
  it('배치함·배치 안 함·그림 없음·견적에서 바뀐 문을 구분하고, 짝 없는 배치를 뒤에 붙인다', () => {
    const ps = placementsOf(
      QUOTE,
      [comp({ id: 'a', doorNo: 0 }), comp({ id: 'c', doorNo: 1, doorLabel: '없던 문', productId: 'p-gone' })],
      CATALOG,
    )
    const rows = doorRowsOf(QUOTE, ps, CATALOG)
    expect(rows.map((r) => r.status)).toEqual(['placed', 'unplaced', 'nolook', 'stale'])
    expect(rows[3].placement?.key).toBe('c')
  })
})

describe('alreadyPlaced 같은 문 중복 확인', () => {
  it('다른 사람이 같은 견적의 같은 문에 먼저 넣었으면 참', () => {
    const newP = newPlacement(QUOTE, 0, CATALOG, { width: 1000, height: 1000 })
    if (newP === null) throw new Error('새 배치가 없습니다')
    expect(alreadyPlaced([comp({ id: 'other', doorNo: 0 })], QUOTE, CATALOG, newP)).toBe(true)
  })
  it('다른 문이나 다른 견적의 배치는 무시한다', () => {
    const newP = newPlacement(QUOTE, 0, CATALOG, { width: 1000, height: 1000 })
    if (newP === null) throw new Error('새 배치가 없습니다')
    expect(alreadyPlaced([comp({ id: 'x', doorNo: 1, doorLabel: '안방' })], QUOTE, CATALOG, newP)).toBe(false)
    expect(alreadyPlaced([comp({ id: 'y', quoteId: 'other' })], QUOTE, CATALOG, newP)).toBe(false)
  })
  it('짝 없는(orphan) 배치는 같은 문으로 치지 않는다', () => {
    const newP = newPlacement(QUOTE, 1, CATALOG, { width: 1000, height: 1000 })
    if (newP === null) throw new Error('새 배치가 없습니다')
    expect(alreadyPlaced([comp({ id: 'z', doorNo: 1, doorLabel: '없던 문', productId: 'p-gone' })], QUOTE, CATALOG, newP)).toBe(false)
  })
})

describe('doorRowsOf 상품 모양이 없어도 저장 모양이 있으면 배치함', () => {
  it('짝 있는 배치는 lookFor가 모양을 주면 견적에서 바뀐 문이 아니다', () => {
    const ps = placementsOf(QUOTE, [comp({ id: 'e', doorNo: 2, doorLabel: '현관', productId: 'p-none' })], CATALOG)
    expect(doorRowsOf(QUOTE, ps, CATALOG)[2].status).toBe('placed')
  })
})

describe('저장 순서와 버전', () => {
  it('고칠 것과 새로 넣을 것을 나눈다', () => {
    const saved = placement({ key: 'x', saved: comp({ id: 'x' }), dirty: true })
    const fresh = placement({ key: 'n', saved: null, dirty: true })
    const clean = placement({ key: 'y', saved: comp({ id: 'y' }), dirty: false })
    const w = pendingWrites([saved, fresh, clean])
    expect(w.updates.map((p) => p.key)).toEqual(['x'])
    expect(w.inserts.map((p) => p.key)).toEqual(['n'])
  })
  it('저장 결과로 화면 배치를 만든다(다시 읽지 않는다)', () => {
    const p = newPlacement(QUOTE, 1, CATALOG, { width: 1000, height: 1000 })
    if (p === null) throw new Error('새 배치가 없습니다')
    const d = draftOf(p, 'ph1', QUOTE, CATALOG)
    const s = savedOf(d, { id: 'n1', version: 1, updatedAt: '2026-12-15T02:00:00Z' })
    expect(s).toMatchObject({ id: 'n1', version: 1, photoId: 'ph1', quoteId: 'q1', doorNo: 1, doorLabel: '안방', productId: 'p-triple', updatedAt: '2026-12-15T02:00:00Z' })
    expect(s.corners).toEqual(p.corners)
    expect(s.look).toEqual(d.look)
  })
  it('깨끗한 배치의 버전은 다시 읽은 값으로 바꾸고, 고칠 것이 남은 배치는 그대로 둔다', () => {
    const ps = [
      placement({ key: 'a', saved: comp({ id: 'a', version: 1 }), dirty: false }),
      placement({ key: 'b', saved: comp({ id: 'b', version: 1 }), dirty: true }),
    ]
    const out = refreshVersions(ps, [comp({ id: 'a', version: 2 }), comp({ id: 'b', version: 2 })])
    expect(out[0].saved?.version).toBe(2)
    expect(out[1].saved?.version).toBe(1)
  })
})
