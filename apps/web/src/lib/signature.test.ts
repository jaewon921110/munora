import { describe, expect, it } from 'vitest'
import { exportSize, isSigned, MIN_STROKE_PX, strokeLength, toPoint, type Stroke } from './signature'

const BOX = { left: 10, top: 20, width: 300, height: 200 }

describe('toPoint', () => {
  it('패드 밖 좌표는 0~1로 자른다', () => {
    expect(toPoint(-50, 20, BOX)).toEqual({ x: 0, y: 0 })
    expect(toPoint(10 + 300 + 40, 20 + 200 + 9, BOX)).toEqual({ x: 1, y: 1 })
  })

  it('패드 안 좌표는 크기에 대한 비율이다', () => {
    const p = toPoint(10 + 150, 20 + 50, BOX)
    expect(p.x).toBeCloseTo(0.5)
    expect(p.y).toBeCloseTo(0.25)
  })
})

describe('isSigned', () => {
  it('점 하나는 서명이 아니다', () => {
    const p = { x: 0.5, y: 0.5 }
    expect(isSigned([[p]], 300, 200)).toBe(false)
  })

  it('길이 합 80px부터 서명이다', () => {
    // 0.2·300 = 60px 한 획은 모자란다
    const short: Stroke[] = [[{ x: 0, y: 0 }, { x: 0.2, y: 0 }]]
    expect(isSigned(short, 300, 200)).toBe(false)
    // 60px 획 + 30px 획 = 90px
    const two: Stroke[] = [[{ x: 0, y: 0 }, { x: 0.2, y: 0 }], [{ x: 0, y: 0.5 }, { x: 0.1, y: 0.5 }]]
    expect(isSigned(two, 300, 200)).toBe(true)
    expect(MIN_STROKE_PX).toBe(80)
  })

  it('같은 획은 패드 크기가 바뀌어도 같은 모양 비율이다', () => {
    const stroke: Stroke[] = [[{ x: 0, y: 0 }, { x: 0.3, y: 0.4 }, { x: 0.6, y: 0.1 }]]
    const small = strokeLength(stroke, 300, 200)
    const large = strokeLength(stroke, 600, 400)
    expect(large).toBeCloseTo(small * 2)
  })
})

describe('exportSize', () => {
  it('가로 600에 패드 비율을 그대로 쓴다', () => {
    // 1.5:1 패드 → 600×400
    expect(exportSize(300, 200)).toEqual({ w: 600, h: 400 })
    // 1.7:1 패드 → 600×353 (352.9 반올림)
    expect(exportSize(340, 200)).toEqual({ w: 600, h: 353 })
  })

  it('회전한 패드(세로가 긴 모양)도 높이를 600까지로 자른다', () => {
    expect(exportSize(200, 300)).toEqual({ w: 600, h: 600 })
    expect(exportSize(100, 500)).toEqual({ w: 600, h: 600 })
  })

  it('높이는 최소 1이다', () => {
    expect(exportSize(6000, 1)).toEqual({ w: 600, h: 1 })
  })

  it('크기가 0이면 기본 600×300을 쓴다', () => {
    expect(exportSize(0, 200)).toEqual({ w: 600, h: 300 })
    expect(exportSize(300, 0)).toEqual({ w: 600, h: 300 })
  })
})
