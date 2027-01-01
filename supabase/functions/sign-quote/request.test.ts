import { describe, expect, it, vi } from 'vitest'
import {
  MAX_BODY_CHARS,
  SIGNATURE_MAX_CHARS,
  SignError,
  parseSignRequest,
} from './request.ts'

const UUID = '3f2b8c1e-6a4d-4b7e-9c21-0d5e8f7a1b2c'
const HEAD = 'data:image/png;base64,'
const PREFIX = HEAD + 'iVBORw0KGgo'
// base64 본문(헤더 뒤)이 4의 배수가 되도록 전체 길이를 2 mod 4로 맞춘 서명 문자열.
const OK_TOTAL = 102

function sig(total: number): string {
  return PREFIX + 'A'.repeat(total - PREFIX.length)
}

function valid(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    quoteId: UUID,
    version: 1,
    total: 1234,
    signerName: '홍길동',
    signaturePng: sig(OK_TOTAL),
    agreed: true,
    docHash: 'a'.repeat(64),
    quoteDate: '2027-01-01',
    ...over,
  }
}

function body(over: Record<string, unknown> = {}): string {
  return JSON.stringify(valid(over))
}

function codeOf(raw: string): string | null {
  try {
    parseSignRequest(raw)
    return null
  } catch (e) {
    return e instanceof SignError ? e.code : 'not-sign-error'
  }
}

describe('parseSignRequest', () => {
  it('상수는 계획의 값과 같다', () => {
    expect(MAX_BODY_CHARS).toBe(1_000_000)
    expect(SIGNATURE_MAX_CHARS).toBe(273_090)
  })

  it('정상 본문은 그대로 돌려주고 고객 이름은 앞뒤 공백을 뺀다', () => {
    const parsed = parseSignRequest(body({ signerName: '  홍길동  ' }))
    expect(parsed).toEqual({
      quoteId: UUID,
      version: 1,
      total: 1234,
      signerName: '홍길동',
      signaturePng: sig(OK_TOTAL),
      docHash: 'a'.repeat(64),
      quoteDate: '2027-01-01',
    })
  })

  it('문 그림은 jpeg·png 데이터 URL만, 합쳐서 상한까지 받는다', () => {
    const view3d = 'data:image/jpeg;base64,/9j/AAAA'
    const PNG = HEAD + 'iVBORw0KGgo'
    expect(codeOf(body({ images: [{ view3d, drawing: PNG }, null] }))).toBeNull()
    for (const images of [[{ view3d: 'https://example.com/a.jpg' }], [{ drawing: 'data:image/svg+xml;base64,AAAA' }], [{ other: view3d }], [{ view3d: 'data:image/jpeg;base64,AAAA' }]]) {
      expect(codeOf(body({ images }))).toBe('invalid_input')
    }
    const big = PNG + 'A'.repeat(350_000)
    expect(codeOf(body({ images: [{ drawing: big }] }))).toBeNull()
    expect(codeOf(body({ images: [{ drawing: big }, { drawing: big }] }))).toBe('invalid_input')
  })

  it('문서 지문이 없거나 형식이 다르면 invalid_input', () => {
    expect(codeOf(body({ docHash: undefined }))).toBe('invalid_input')
    expect(codeOf(body({ docHash: 'xyz' }))).toBe('invalid_input')
  })

  it('달력에 없는 견적 날짜는 invalid_input', () => {
    expect(codeOf(body({ quoteDate: '2026-02-29' }))).toBe('invalid_input')
    expect(codeOf(body({ quoteDate: '2028-02-29' }))).toBeNull()
  })

  it('정상 본문에서 실패 상황이 없으면 SignError를 던지지 않는다', () => {
    expect(codeOf(body())).toBeNull()
  })

  it('동의가 true가 아니거나 없으면 invalid_input', () => {
    expect(codeOf(body({ agreed: false }))).toBe('invalid_input')
    expect(codeOf(body({ agreed: 'true' }))).toBe('invalid_input')
    expect(codeOf(body({ agreed: undefined }))).toBe('invalid_input')
  })

  it('모르는 키가 있으면 invalid_input', () => {
    expect(codeOf(body({ extra: 1 }))).toBe('invalid_input')
  })

  it('version은 1 이상의 정수여야 한다', () => {
    expect(codeOf(body({ version: 0 }))).toBe('invalid_input')
    expect(codeOf(body({ version: 1.5 }))).toBe('invalid_input')
  })

  it('total은 0 이상의 정수여야 한다', () => {
    expect(codeOf(body({ total: -1 }))).toBe('invalid_input')
    expect(codeOf(body({ total: 1.5 }))).toBe('invalid_input')
  })

  it('quoteId가 uuid가 아니면 invalid_input', () => {
    expect(codeOf(body({ quoteId: 'not-uuid' }))).toBe('invalid_input')
  })

  it('고객 이름은 공백을 뺀 뒤 1~60자', () => {
    expect(codeOf(body({ signerName: '' }))).toBe('invalid_input')
    expect(codeOf(body({ signerName: '   ' }))).toBe('invalid_input')
    expect(codeOf(body({ signerName: 'a'.repeat(61) }))).toBe('invalid_input')
    expect(codeOf(body({ signerName: 'a'.repeat(60) }))).toBeNull()
  })

  it('서명 이미지 접두사가 다르면 invalid_input', () => {
    const jpeg = 'data:image/jpeg;base64,/9j/' + 'A'.repeat(50)
    expect(codeOf(body({ signaturePng: jpeg }))).toBe('invalid_input')
  })

  it('서명 이미지가 273090자를 넘으면 invalid_input, 정확히 273090자는 통과', () => {
    // 273090 - 22(헤더) = 273068 은 4의 배수라 정확히 한도 길이도 유효하다.
    expect(SIGNATURE_MAX_CHARS % 4).toBe(2)
    expect(codeOf(body({ signaturePng: sig(SIGNATURE_MAX_CHARS + 1) }))).toBe('invalid_input')
    expect(codeOf(body({ signaturePng: sig(SIGNATURE_MAX_CHARS) }))).toBeNull()
  })

  it('서명 이미지 base64 부분에 허용되지 않은 문자가 있으면 invalid_input', () => {
    const bad = sig(OK_TOTAL).slice(0, 60) + '!' + sig(OK_TOTAL).slice(61)
    expect(codeOf(body({ signaturePng: bad }))).toBe('invalid_input')
  })

  it('헤더만 있고 본문이 없으면 invalid_input', () => {
    expect(codeOf(body({ signaturePng: PREFIX }))).toBe('invalid_input')
    expect(codeOf(body({ signaturePng: HEAD }))).toBe('invalid_input')
  })

  it('base64 본문이 4의 배수가 아니면 invalid_input', () => {
    expect(codeOf(body({ signaturePng: PREFIX + 'AAAA' }))).toBe('invalid_input')
  })

  it('가운데에 =가 있으면 invalid_input, 끝의 =는 허용', () => {
    expect(codeOf(body({ signaturePng: PREFIX + 'A=AAA' }))).toBe('invalid_input')
    expect(codeOf(body({ signaturePng: PREFIX + 'AAA==' }))).toBeNull()
  })

  it('본문이 400000자를 넘으면 JSON 파싱 전에 invalid_input', () => {
    const spy = vi.spyOn(JSON, 'parse')
    try {
      const raw = 'x'.repeat(MAX_BODY_CHARS + 1)
      expect(codeOf(raw)).toBe('invalid_input')
      expect(spy).not.toHaveBeenCalled()
    } finally {
      spy.mockRestore()
    }
  })

  it('JSON이 아니면 invalid_input', () => {
    expect(codeOf('not json {')).toBe('invalid_input')
  })

  it('SignError는 code와 선택적 serverTotal을 가진다', () => {
    const e = new SignError('amount_mismatch', 5000)
    expect(e).toBeInstanceOf(Error)
    expect(e.code).toBe('amount_mismatch')
    expect(e.serverTotal).toBe(5000)
  })
})
