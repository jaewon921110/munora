import { describe, expect, it } from 'vitest'
import { balanceText, filterVendors, MAX_AMOUNT, parseAmount, summaryTexts, totals, type Vendor } from './ledger'

const vendor = (over: Partial<Vendor>): Vendor => ({
  id: 'v', name: '가자재', kind: 'supplier', memo: '', active: true, version: 1, payable: 0, receivable: 0,
  bizNo: '', ownerName: '', phone: '', email: '', address: '', ...over,
})

describe('원장 계산', () => {
  it('금액은 1원 이상 1000억 이하만 받는다', () => {
    expect(parseAmount('1,200,000원')).toBe(1_200_000)
    for (const bad of ['', '0', '-100', '1.5만', '100,000,000,001']) expect(parseAmount(bad)).toBeNull()
    expect(parseAmount('100,000,000,000')).toBe(MAX_AMOUNT)
  })

  it('음수 잔액은 뜻을 함께 적는다', () => {
    expect(balanceText('payable', 600_000)).toBe('보낼 돈 600,000원')
    expect(balanceText('payable', -400_000)).toBe('보낼 돈 -400,000원 (더 지급함)')
    expect(balanceText('receivable', -100)).toBe('받을 돈 -100원 (더 받음)')
  })

  it('합계는 사용 중지 거래처와 음수를 그대로 더한다', () => {
    expect(totals([vendor({ payable: 600_000 }), vendor({ payable: -400_000, active: false, receivable: 5 })])).toEqual({
      payable: 200_000,
      receivable: 5,
    })
  })

  it('검색은 앞뒤 공백과 대소문자를 무시하고 순서를 지킨다', () => {
    const list = [vendor({ name: 'Glass 상사' }), vendor({ name: '나고객' })]
    expect(filterVendors(list, ' glass ')).toHaveLength(1)
    expect(filterVendors(list, '  ')).toEqual(list)
  })

  it('목록 줄에는 0이 아닌 잔액만 적는다', () => {
    expect(summaryTexts(vendor({}))).toEqual(['잔액 없음'])
    expect(summaryTexts(vendor({ payable: 1000, receivable: 2000 }))).toEqual(['보낼 돈 1,000원', '받을 돈 2,000원'])
  })
})
