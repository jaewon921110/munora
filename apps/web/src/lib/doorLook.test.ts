import { describe, expect, it } from 'vitest'
import { DEFAULT_LOOK, lookOf, oneArch, parseEffect, type DoorCatalog, type Look, catalogFor } from './doorLook'

const catalog: DoorCatalog = {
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

describe('oneArch', () => {
  const opt = (id: string, groupId: string, part: string) => ({ id, groupId, name: id, look: { part } as DoorCatalog['options'][number]['look'], sort: 0, hidden: false })
  const c: DoorCatalog = { ...catalog, options: [opt('a', 'g1', 'arch'), opt('h', 'g2', 'half_arch'), opt('p', 'g1', 'panel')] }

  it('다른 그룹의 아치를 고르면 먼저 것이 빠진다', () =>
    expect(oneArch(c, { g1: ['a', 'p'] }, 'g2', ['h'])).toEqual({ g1: ['p'], g2: ['h'] }))

  it('여러 개 고르기 그룹에서도 새로 고른 아치만 남는다', () => {
    expect(oneArch(c, { g1: ['h', 'p'] }, 'g1', ['h', 'p', 'a'])).toEqual({ g1: ['p', 'a'] })
    expect(oneArch(c, { g1: ['a'] }, 'g1', ['a', 'h'])).toEqual({ g1: ['h'] })
  })

  it('아치를 새로 고른 것이 아니면 그대로다', () => {
    expect(oneArch(c, { g2: ['h'] }, 'g1', ['p'])).toEqual({ g2: ['h'], g1: ['p'] })
    expect(oneArch(c, { g1: ['a'] }, 'g1', [])).toEqual({ g1: [] })
  })
})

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

describe('새 모양 값', () => {
  const withOptions = (looks: unknown[]): DoorCatalog => ({
    ...catalog,
    options: looks.map((look, i) => ({ id: `n${i}`, groupId: 'g1', name: `n${i}`, look: parseEffect(look), sort: i, hidden: false })),
  })
  const door = (n: number) => ({ productId: 'p1', options: { g1: Array.from({ length: n }, (_, i) => `n${i}`) } })

  it('늘어난 유리·간살·부품 값을 받고 모르는 값은 버린다', () => {
    expect(parseEffect({ glass: 'titanium_wire' })).toEqual({ glass: 'titanium_wire' })
    expect(parseEffect({ bars: 'partial' })).toEqual({ bars: 'partial' })
    expect(parseEffect({ part: 'half_arch' })).toEqual({ part: 'half_arch' })
    expect(parseEffect({ part: 'chimney' })).toBeNull()
  })

  it('부품은 서로 덮지 않고 모두 모인다', () => {
    const look = lookOf(withOptions([{ part: 'arch' }, { glass: 'aqua' }, { part: 'panel' }, { part: 'arch' }]), door(4), null)
    expect(look).toMatchObject({ glass: 'aqua', parts: ['arch', 'panel'] })
  })

  it('나뭇결 색은 프레임 색과 결을 함께 정하고, 뒤의 단색이 결을 끈다', () => {
    expect(lookOf(withOptions([{ wood: '#C2AA79' }]), door(1), null)).toMatchObject({ frame: '#C2AA79', grain: true })
    expect(lookOf(withOptions([{ wood: '#C2AA79' }, { frame: '#242424' }]), door(2), null)).not.toHaveProperty('grain')
  })

  it('도면·레일·스위치·센서를 담는다', () => {
    const look = lookOf(withOptions([{ design: 'TRIPLE-10' }, { rail: 'gold' }, { switch: 'oval_black' }, { sensor: 'exposed' }]), door(4), null)
    expect(look).toMatchObject({ design: 'TRIPLE-10', rail: 'gold', switch: 'oval_black', sensor: 'exposed' })
  })

  it('문 모양이 다른 도면은 무시한다', () => {
    expect(lookOf(withOptions([{ design: 'ONE-11' }]), door(1), null)).not.toHaveProperty('design')
  })

  it('모르는 도면·레일 값은 버린다', () => {
    for (const raw of [{ design: 'ONE-99' }, { rail: 'pink' }, { switch: 'square' }, { sensor: 'none' }, { wood: 'oak' }])
      expect(parseEffect(raw)).toBeNull()
  })

  it('부품이 없으면 parts를 두지 않는다', () => {
    expect(lookOf(withOptions([{ glass: 'white' }]), door(1), null)).not.toHaveProperty('parts')
  })
})

describe('catalogFor', () => {
  const doc = {
    looks: true,
    products: [{ id: 'p', name: '상품', template: 'swing', groupIds: ['g'], disabledOptionIds: [] }, { id: 'q', name: '모양 없음', groupIds: [], disabledOptionIds: [] }],
    groups: [{ id: 'g', name: '색', select: 'single' }],
    options: [{ id: 'o', groupId: 'g', name: '블랙', look: { frame: '#111111' } }],
  } as unknown as Parameters<typeof catalogFor>[0]
  const live = { products: [], groups: [], options: [] }
  it('문 모양이 게시된 가격표는 지금 카탈로그가 아니라 게시본으로 그린다', () => {
    const pinned = catalogFor(doc, live) ?? live
    expect(lookOf(pinned, { productId: 'p', options: { g: ['o'] } }, null)).toMatchObject({ template: 'swing', frame: '#111111' })
    expect(lookOf(pinned, { productId: 'q', options: {} }, null)).toBeNull()
  })
  it('문 모양 없이 게시한 가격표는 지금 카탈로그를 쓴다', () => {
    expect(catalogFor({ ...(doc as NonNullable<typeof doc>), looks: undefined }, live)).toBe(live)
    expect(catalogFor(null, live)).toBe(live)
  })
})
