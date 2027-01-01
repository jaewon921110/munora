import { describe, expect, it } from 'vitest'
import { AUTO_HOLD_MS, choose, drives, leaves, moveMs, press, slides, STAGE_HEIGHT, stageSize } from './door3d'

describe('leaves', () => {
  it('3연동은 닫으면 셋이 나란하고, 열면 고른 쪽에 모인다', () => {
    expect(leaves('triple', 'left', false, 300).map((l) => l.x)).toEqual([0, 100, 200])
    expect(leaves('triple', 'left', true, 300).map((l) => l.x)).toEqual([0, 0, 0])
    expect(leaves('triple', 'right', true, 300).map((l) => l.x)).toEqual([200, 200, 200])
    expect(new Set(leaves('triple', 'left', true, 300).map((l) => l.z)).size).toBe(3)
  })

  it('3연동 손잡이는 끌고 가는 짝의 반대편 가장자리에 하나만 있다', () => {
    expect(leaves('triple', 'left', false, 300).map((l) => l.handle)).toEqual([null, null, 'right'])
    expect(leaves('triple', 'right', false, 300).map((l) => l.handle)).toEqual(['left', null, null])
  })

  it('원슬라이딩은 고른 쪽으로 문 폭만큼 민다', () => {
    expect(leaves('single_slide', 'left', false, 100)[0].x).toBe(0)
    expect(leaves('single_slide', 'left', true, 100)[0].x).toBe(-100)
    expect(leaves('single_slide', 'right', true, 100)[0]).toMatchObject({ x: 100, handle: 'left' })
  })

  it('여닫이는 고른 쪽이 경첩이고 보는 쪽으로 열린다(뒤 배경에 가리지 않는다)', () => {
    expect(leaves('swing', 'left', false, 90)[0]).toMatchObject({ rotate: 0, hinge: 'left', handle: 'right' })
    expect(leaves('swing', 'left', true, 90)[0].rotate).toBe(-90)
    expect(leaves('swing', 'right', true, 90)[0]).toMatchObject({ rotate: 90, hinge: 'right', handle: 'left' })
  })
})

describe('문 열기', () => {
  it('일반 문은 열고 닫기를 번갈아 하고, 저절로 닫히지 않는다', () => {
    expect(press(false, false)).toEqual({ open: true, closeAfter: null })
    expect(press(true, false)).toEqual({ open: false, closeAfter: null })
  })

  it('자동문은 누를 때마다 열고, 다 열린 뒤 정한 시간이 지나면 닫는다', () => {
    for (const open of [false, true]) expect(press(open, true)).toEqual({ open: true, closeAfter: moveMs(true, true) + AUTO_HOLD_MS })
  })

  it('자동 구동부와 센서는 자동문 상품이어도 미는 문에만 있다', () => {
    expect((['triple', 'single_slide', 'swing', 'swing_pair', 'swing_unequal'] as const).map((t) => drives(t, true))).toEqual([true, true, false, false, false])
    expect(drives('triple', false)).toBe(false)
  })

  it('자동문은 손으로 여는 문보다 천천히 움직이고, 닫을 때 더 천천히 움직인다', () => {
    expect([moveMs(true, false), moveMs(true, true), moveMs(false, true)]).toEqual([1200, 2000, 2500])
  })

  it('레일은 미는 문에만 있다', () => {
    expect((['triple', 'single_slide', 'swing', 'swing_pair', 'swing_unequal'] as const).map(slides)).toEqual([true, true, false, false, false])
  })
})

describe('양개', () => {
  it('정대칭은 바깥쪽이 경첩이고 손잡이가 가운데에서 만난다', () => {
    const closed = leaves('swing_pair', 'left', false, 200)
    expect(closed.map((l) => [l.x, l.width, l.hinge, l.handle])).toEqual([[0, 100, 'left', 'right'], [100, 100, 'right', 'left']])
    expect(leaves('swing_pair', 'right', true, 200).map((l) => l.rotate)).toEqual([-90, 90])
  })

  it('현관쪽으로 열면 각도가 반대다', () => {
    expect(leaves('swing_pair', 'left', true, 200, false, true).map((l) => l.rotate)).toEqual([90, -90])
  })

  it('비대칭의 작은문은 큰 문과 따로 연다', () => {
    const rot = (open: boolean, small: boolean) => leaves('swing_unequal', 'left', open, 100, small).map((l) => Math.abs(l.rotate))
    expect([rot(false, true), rot(true, true)]).toEqual([[0, 90], [90, 90]])
  })

  it('작은문은 큰 문의 방향이 바뀌어도 연 방향에 남는다', () => {
    const rot = (hall: boolean) => leaves('swing_unequal', 'left', true, 100, true, hall, false).map((l) => l.rotate)
    expect([rot(false), rot(true)]).toEqual([[-90, 90], [90, 90]])
  })

  it('비대칭은 넓은 짝만 열리고, 열림 방향 쪽에 온다', () => {
    const left = leaves('swing_unequal', 'left', true, 100)
    expect(left.map((l) => [l.x, Math.round(l.width), l.rotate, l.handle])).toEqual([[0, 72, -90, 'right'], [72, 28, 0, null]])
    const right = leaves('swing_unequal', 'right', true, 100)
    expect(right.map((l) => [Math.round(l.x), Math.round(l.width), l.rotate, l.handle])).toEqual([[0, 28, 0, null], [28, 72, 90, 'left']])
  })
})

describe('stageSize', () => {
  it('폭·높이를 넣으면 그 비율, 없으면 모양의 기본 비율', () => {
    expect(stageSize('swing', 1000, 2000)).toEqual({ w: STAGE_HEIGHT / 2, h: STAGE_HEIGHT })
    expect(stageSize('swing', 0, 2000)).toEqual({ w: Math.round((STAGE_HEIGHT * 900) / 2100), h: STAGE_HEIGHT })
  })

  it('비율이 지나치면 화면에 들어가게 자른다', () => {
    expect(stageSize('triple', 9000, 100).w).toBe(Math.round(STAGE_HEIGHT * 0.8))
    expect(stageSize('triple', 10, 9000).w).toBe(Math.round(STAGE_HEIGHT * 0.3))
  })
})

describe('choose', () => {
  it('직원에게는 모든 문이 보인다(모양 없는 문은 안내가 뜬다)', () => {
    expect(choose([false, true], 0, false)).toEqual({ list: [0, 1], at: 0 })
  })

  it('고객에게는 그릴 수 있는 문만 보이고, 고른 문을 못 그리면 첫 문으로 간다', () => {
    expect(choose([false, true, true], 0, true)).toEqual({ list: [1, 2], at: 1 })
    expect(choose([false, true, true], 2, true)).toEqual({ list: [1, 2], at: 2 })
    expect(choose([false], 0, true)).toEqual({ list: [], at: -1 })
  })
})
