import { describe, expect, it } from 'vitest'
import type { DoorInput } from '@munora/pricing'
import type { Composite, CompositeQuote } from './composites'
import type { CompositeCatalog, Look } from './doorLook'
import type { Quad } from './perspective'
import {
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
  refreshVersions,
  savedOf,
  stageMatrix,
  toPixels,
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
