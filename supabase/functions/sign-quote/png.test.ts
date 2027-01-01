import { describe, expect, it } from 'vitest'
import { hasInk } from './png.ts'
import { makePng } from './png.fixture.ts'

const WHITE: [number, number, number, number] = [255, 255, 255, 255]
const BLACK: [number, number, number, number] = [0, 0, 0, 255]

describe('hasInk', () => {
  it('단색 그림은 빈 서명이다', async () => {
    expect(await hasInk(makePng(600, 300, () => WHITE))).toBe(false)
  })

  it('점이 하나라도 다르면 서명이다', async () => {
    expect(await hasInk(makePng(600, 300, (x, y) => (x === 599 && y === 299 ? BLACK : WHITE)))).toBe(true)
  })

  it('필터를 푼 뒤에 비교한다', async () => {
    const solid = () => WHITE
    expect(await hasInk(makePng(600, 300, solid, 1))).toBe(false)
    expect(await hasInk(makePng(600, 300, solid, 2))).toBe(false)
    const stroke = (x: number, y: number) => (y === 150 && x >= 100 && x < 300 ? BLACK : WHITE)
    expect(await hasInk(makePng(600, 300, stroke, 1))).toBe(true)
    expect(await hasInk(makePng(600, 300, stroke, 2))).toBe(true)
  })

  it('크기 상한을 넘으면 거짓', async () => {
    expect(await hasInk(makePng(1201, 1, (x) => (x === 0 ? WHITE : BLACK)))).toBe(false)
  })

  it('깨진 PNG는 거짓', async () => {
    expect(await hasInk('data:image/png;base64,' + btoa('not a png'))).toBe(false)
    expect(await hasInk('data:image/png;base64,')).toBe(false)
  })
})

describe('hasInk 투명 픽셀', () => {
  it('완전히 투명한 픽셀의 색 차이는 획이 아니다', async () => {
    expect(await hasInk(makePng(600, 300, (x) => (x === 10 ? [255, 0, 0, 0] : [255, 255, 255, 0])))).toBe(false)
  })

  it('투명 바탕에 그린 검은 획은 서명이다', async () => {
    expect(await hasInk(makePng(600, 300, (x) => (x === 10 ? BLACK : [0, 0, 0, 0])))).toBe(true)
  })
})

describe('hasInk tRNS', () => {
  it('색 하나를 투명으로 지정하는 tRNS가 있으면 받지 않는다', async () => {
    const png = makePng(600, 300, (x) => (x === 10 ? BLACK : WHITE))
    const bytes = atob(png.slice(png.indexOf(',') + 1))
    const at = 8 + 25 // 서명 + IHDR
    const chunk = '\x00\x00\x00\x06tRNS' + '\x00'.repeat(10)
    expect(await hasInk(png)).toBe(true)
    expect(await hasInk('data:image/png;base64,' + btoa(bytes.slice(0, at) + chunk + bytes.slice(at)))).toBe(false)
  })
})
