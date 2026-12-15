import { describe, expect, it } from 'vitest'
import { DEFAULT_LOOK, lookOf, matchDoors, parseEffect, type CompositeCatalog, type Look } from './doorLook'

const catalog: CompositeCatalog = {
  products: [
    { id: 'p1', name: '삼짝', template: 'triple', hidden: false, groupIds: ['g1'], disabledOptionIds: [] },
    { id: 'p2', name: '그림없음', template: null, hidden: false, groupIds: ['g1'], disabledOptionIds: [] },
    { id: 'p3', name: '여닫이', template: 'swing', hidden: false, groupIds: [], disabledOptionIds: [] },
    { id: 'p4', name: '모름', template: 'sliding_x', hidden: false, groupIds: [], disabledOptionIds: [] },
  ],
  groups: [{ id: 'g1', name: '색', select: 'single', sort: 1, hidden: false }],
  options: [
    { id: 'o1', groupId: 'g1', name: '회색 프레임', look: { frame: '#333333' }, sort: 1, hidden: false },
    { id: 'o2', groupId: 'g1', name: '흰색 프레임', look: { frame: '#FFFFFF' }, sort: 2, hidden: false },
    { id: 'o3', groupId: 'g1', name: '브론즈 유리', look: { glass: 'bronze' }, sort: 3, hidden: true },
    { id: 'o4', groupId: 'g1', name: '설명만', look: null, sort: 4, hidden: false },
  ],
}

const saved: Look = { template: 'swing', frame: '#111111', glass: 'gray', bars: 'vertical', handle: 'knob' }

describe('DEFAULT_LOOK', () => {
  it('설정 명세의 기본값', () =>
    expect(DEFAULT_LOOK).toEqual({ frame: '#C8C8C8', glass: 'clear', bars: 'none', handle: 'bar' }))
})

describe('parseEffect', () => {
  it('값 하나짜리 네 종류를 받는다', () => {
    expect(parseEffect({ frame: '#A1b2C3' })).toEqual({ frame: '#A1b2C3' })
    expect(parseEffect({ glass: 'bronze' })).toEqual({ glass: 'bronze' })
    expect(parseEffect({ bars: 'grid' })).toEqual({ bars: 'grid' })
    expect(parseEffect({ handle: 'knob' })).toEqual({ handle: 'knob' })
  })
  it('키가 두 개면 null', () => expect(parseEffect({ glass: 'clear', bars: 'none' })).toBeNull())
  it('#RRGGBB가 아니면 null', () => expect(parseEffect({ frame: '#12' })).toBeNull())
  it('모르는 값이나 키면 null', () => {
    expect(parseEffect({ glass: 'mirror' })).toBeNull()
    expect(parseEffect({ color: 'red' })).toBeNull()
  })
  it('객체가 아니면 null', () => {
    expect(parseEffect(null)).toBeNull()
    expect(parseEffect('frame')).toBeNull()
    expect(parseEffect(['clear'])).toBeNull()
    expect(parseEffect({})).toBeNull()
  })
})

describe('lookOf', () => {
  it('고른 옵션이 없으면 기본값, 모양은 상품 것', () =>
    expect(lookOf(catalog, { productId: 'p1', options: {} }, null)).toEqual({ template: 'triple', ...DEFAULT_LOOK }))
  it('카탈로그 배열에서 뒤 옵션이 이긴다(고른 순서와 무관)', () => {
    const a = lookOf(catalog, { productId: 'p1', options: { g1: ['o2', 'o1'] } }, null)
    expect(a?.frame).toBe('#FFFFFF')
    const b = lookOf(catalog, { productId: 'p1', options: { g1: ['o1', 'o2'] } }, null)
    expect(b?.frame).toBe('#FFFFFF')
  })
  it('숨긴 옵션도 그림에 반영된다', () =>
    expect(lookOf(catalog, { productId: 'p1', options: { g1: ['o3'] } }, null)?.glass).toBe('bronze'))
  it('설명만 있는 옵션은 그림에 영향이 없다', () =>
    expect(lookOf(catalog, { productId: 'p1', options: { g1: ['o4'] } }, null)).toEqual({ template: 'triple', ...DEFAULT_LOOK }))
  it('카탈로그에 없는 상품이면 saved의 모양, 저장도 없으면 null', () => {
    expect(lookOf(catalog, { productId: 'gone', options: {} }, saved)).toEqual({ template: 'swing', ...DEFAULT_LOOK })
    expect(lookOf(catalog, { productId: 'gone', options: {} }, null)).toBeNull()
  })
  it('그림 없는 상품이나 모르는 모양이면 null, saved가 있어도', () => {
    expect(lookOf(catalog, { productId: 'p2', options: {} }, saved)).toBeNull()
    expect(lookOf(catalog, { productId: 'p4', options: {} }, saved)).toBeNull()
  })
  it('지운 옵션만 그 속성을 saved에서 가져온다', () => {
    expect(lookOf(catalog, { productId: 'p1', options: { g1: ['gone'] } }, saved)).toEqual({
      template: 'triple',
      frame: '#111111',
      glass: 'gray',
      bars: 'vertical',
      handle: 'knob',
    })
  })
  it('지운 옵션이 있어도 살아 있는 옵션이 정한 속성은 saved로 덮지 않는다', () => {
    const r = lookOf(catalog, { productId: 'p1', options: { g1: ['o2', 'gone'] } }, saved)
    expect(r?.frame).toBe('#FFFFFF')
    expect(r?.glass).toBe('gray')
  })
  it('지운 옵션이고 saved도 없으면 기본값', () =>
    expect(lookOf(catalog, { productId: 'p1', options: { g1: ['gone'] } }, null)).toEqual({ template: 'triple', ...DEFAULT_LOOK }))
  it('상품의 모양은 saved보다 우선', () =>
    expect(lookOf(catalog, { productId: 'p1', options: {} }, saved)?.template).toBe('triple'))
})

describe('matchDoors', () => {
  it('이름을 바꾸고 순서를 바꾼 견적도 이름과 상품으로 찾는다', () =>
    expect(matchDoors([{ label: '방', productId: 'b' }], [{ doorNo: 1, doorLabel: '방', productId: 'b', updatedAt: '1' }])).toEqual([0]))
  it('첫 단계: 같은 자리의 이름이 같으면 그 문', () =>
    expect(
      matchDoors(
        [
          { label: '방', productId: 'a' },
          { label: '방', productId: 'b' },
        ],
        [{ doorNo: 1, doorLabel: '방', productId: 'a', updatedAt: '1' }],
      ),
    ).toEqual([1]))
  it('둘째 단계: 이름이 하나뿐이면 그 문', () =>
    expect(
      matchDoors(
        [
          { label: 'A', productId: 'x' },
          { label: 'B', productId: 'y' },
        ],
        [
          { doorNo: 0, doorLabel: 'B', productId: 'y', updatedAt: '1' },
          { doorNo: 1, doorLabel: 'A', productId: 'x', updatedAt: '1' },
        ],
      ),
    ).toEqual([1, 0]))
  it('셋째 단계: 같은 자리의 상품이 같으면 그 문', () =>
    expect(
      matchDoors(
        [
          { label: 'a', productId: 'x' },
          { label: 'b', productId: 'y' },
        ],
        [{ doorNo: 1, doorLabel: 'zzz', productId: 'y', updatedAt: '1' }],
      ),
    ).toEqual([1]))
  it('이름이 같은 문이 둘이고 자리·상품도 안 맞으면 못 찾음', () =>
    expect(
      matchDoors(
        [
          { label: '방', productId: 'a' },
          { label: '방', productId: 'b' },
        ],
        [{ doorNo: 7, doorLabel: '방', productId: 'b', updatedAt: '1' }],
      ),
    ).toEqual([-1]))
  it('같은 문을 가리키는 ref 두 개면 updatedAt이 늦은 쪽, 진 쪽은 -1', () =>
    expect(
      matchDoors(
        [{ label: '방', productId: 'a' }],
        [
          { doorNo: 0, doorLabel: '방', productId: 'a', updatedAt: '2' },
          { doorNo: 0, doorLabel: '방', productId: 'a', updatedAt: '5' },
        ],
      ),
    ).toEqual([-1, 0]))
  it('문 하나는 ref 하나만 갖는다(앞 단계에서 찬 문은 뒤 단계에서 못 쓴다)', () =>
    expect(
      matchDoors(
        [{ label: '방', productId: 'a' }],
        [
          { doorNo: 0, doorLabel: '방', productId: 'a', updatedAt: '1' },
          { doorNo: 3, doorLabel: '방', productId: 'z', updatedAt: '9' },
        ],
      ),
    ).toEqual([0, -1]))
  it('못 찾은 ref는 -1', () => expect(matchDoors([], [{ doorNo: 0, doorLabel: 'x', productId: 'y', updatedAt: '1' }])).toEqual([-1]))
})
