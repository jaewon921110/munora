import { describe, expect, it } from 'vitest'
import { folderName, placeOf } from './place'
import { crc32, zip } from './zip'

describe('placeOf', () => {
  it('지번 주소에서 동과 단지를 뽑고 동·호수는 버린다', () => {
    const p = placeOf('서울 강남구 역삼동 123 래미안 아파트 101동 1002호')
    expect(p.label.startsWith('역삼동 ')).toBe(true)
    expect(p.label).toContain('래미안')
    expect(p.query).not.toMatch(/101동|1002호/)
  })
  it('도로명 주소는 괄호의 동과 건물 이름을 쓴다', () => {
    expect(placeOf('서울 강남구 테헤란로 123, 101동 1002호 (역삼동, 행복아파트)').label).toBe('역삼동 행복아파트')
  })
  it('단지가 없으면 주택이고, 동 번호를 동 이름으로 보지 않는다', () => {
    expect(placeOf('경기 성남시 분당구 정자동 12-3 2층')).toMatchObject({ label: '정자동 주택', complex: null })
  })
})

describe('folderName', () => {
  it('일자_동단지_문종류', () => {
    expect(folderName('2026-12-29', '역삼동 행복아파트', ['3연동'])).toBe('2026-12-29_역삼동행복아파트_3연동')
    expect(folderName('2026-12-29', '정자동 주택', [])).toBe('2026-12-29_정자동주택')
    expect(folderName('2026-12-29', 'a/b', ['x:y'])).toBe('2026-12-29_ab_xy')
  })
})

describe('zip', () => {
  it('CRC32와 ZIP 끝 표시', async () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
    const bytes = new Uint8Array(await zip([{ name: '폴더/1.jpg', data: new Uint8Array([1, 2, 3]) }]).arrayBuffer())
    const view = new DataView(bytes.buffer)
    expect(view.getUint32(0, true)).toBe(0x04034b50)
    expect(view.getUint32(bytes.length - 22, true)).toBe(0x06054b50)
    expect(view.getUint16(bytes.length - 12, true)).toBe(1)
  })
})
