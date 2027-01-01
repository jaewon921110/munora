import { describe, expect, it } from 'vitest'
import { formatBizNo, formatPhone, isValidBizNo, isValidEmail, isValidPhone, skipDash } from './format'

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

describe('skipDash', () => {
  const press = (value: string, start: number, end: number, key = 'Delete') => {
    const input = { value, selectionStart: start, selectionEnd: end, setSelectionRange: (a: number, b: number) => { input.selectionStart = a; input.selectionEnd = b } }
    skipDash({ target: input, key } as unknown as KeyboardEvent, formatPhone)
    return [input.selectionStart, input.selectionEnd]
  }

  it('Delete 바로 뒤가 "-"면 커서를 넘겨 뒤의 숫자가 지워지게 한다', () => {
    expect(press('010-1234-5678', 3, 3)).toEqual([4, 4])
  })

  it.each([
    ['고른 범위가 있으면', '010-1234-5678', 8, 10, 'Delete'],
    ['"-" 앞이 아니면', '010-1234-5678', 1, 1, 'Delete'],
    ['Backspace면', '010-1234-5678', 3, 3, 'Backspace'],
    ['글이 섞인 값이면', '010-1234 (아내)', 3, 3, 'Delete'],
    ['사람이 친 "-"면(지워도 다시 붙지 않는다)', '8210-1234-5678', 4, 4, 'Delete'],
  ])('%s 손대지 않는다', (_, value, start, end, key) => {
    expect(press(value, start, end, key)).toEqual([start, end])
  })
})

it('전부 0인 사업자등록번호는 받지 않는다', () => {
  expect(isValidBizNo('000-00-00000')).toBe(false)
})
