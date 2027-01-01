import { describe, expect, it } from 'vitest'
import { formatBizNo, formatPhone, isValidBizNo, isValidEmail, isValidPhone } from './format'

describe('formatPhone', () => {
  it.each([
    ['01012345678', '010-1234-5678'],
    ['010123', '010-123'],
    ['0101234567', '010-1234-567'],
    ['021234567', '02-123-4567'],
    ['0212345678', '02-1234-5678'],
    ['0311234567', '031-123-4567'],
    ['03112345678', '031-1234-5678'],
    ['0111234567', '011-123-4567'],
    ['15881234', '1588-1234'],
    ['050712345678', '0507-1234-5678'],
    ['010 1234 5678', '010-1234-5678'],
    ['0', '0'],
    ['', ''],
  ])('%s → %s', (raw, shown) => expect(formatPhone(raw)).toBe(shown))

  it('글자가 섞였거나 번호로 볼 수 없으면 입력한 그대로 둔다', () => {
    expect(formatPhone('010-1234-5678 (아내)')).toBe('010-1234-5678 (아내)')
    expect(formatPhone('+82 10 1234 5678')).toBe('+82 10 1234 5678')
    expect(formatPhone('0101234567890')).toBe('0101234567890')
  })
})

describe('formatBizNo', () => {
  it.each([
    ['1234567891', '123-45-67891'],
    ['123', '123'],
    ['1234', '123-4'],
    ['123-45-6789', '123-45-6789'],
  ])('%s → %s', (raw, shown) => expect(formatBizNo(raw)).toBe(shown))

  it('열 자리를 넘거나 글자가 섞이면 그대로 둔다', () => {
    expect(formatBizNo('12345678912')).toBe('12345678912')
    expect(formatBizNo('없음')).toBe('없음')
  })
})

describe('검사', () => {
  it('사업자등록번호는 비었거나 검증 숫자가 맞는 열 자리', () => {
    expect(isValidBizNo('')).toBe(true)
    expect(isValidBizNo('123-45-67891')).toBe(true)
    expect(isValidBizNo('123-45-67892')).toBe(false)
    expect(isValidBizNo('123-45-6789')).toBe(false)
  })

  it('전화번호는 비었거나 숫자 8~15자리', () => {
    expect(isValidPhone('')).toBe(true)
    expect(isValidPhone('1588-1234')).toBe(true)
    expect(isValidPhone('+82 10 1234 5678')).toBe(true)
    expect(isValidPhone('010-1234')).toBe(false)
    expect(isValidPhone('010-1234-5678 아내')).toBe(false)
  })

  it('이메일은 비었거나 골뱅이와 점이 있는 주소', () => {
    expect(isValidEmail('')).toBe(true)
    expect(isValidEmail('a.b@c.co.kr')).toBe(true)
    expect(isValidEmail('a@b')).toBe(false)
    expect(isValidEmail('a b@c.com')).toBe(false)
    expect(isValidEmail('a@c..com')).toBe(false)
    expect(isValidEmail('a@.com')).toBe(false)
  })
})
