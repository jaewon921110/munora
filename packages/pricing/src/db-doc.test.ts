// DB(private.price_doc)가 만드는 문서와 엔진의 계약 시험.
// 기대 문서는 supabase/tests/database/11_price_list.sql의 price-doc 구간 하나뿐이다.
// pgTAP은 SQL이 이 문서를 만드는지, 이 시험은 엔진이 이 문서를 받는지 본다.
import { describe, expect, it } from 'vitest'
import SQL from '../../../supabase/tests/database/11_price_list.sql?raw'
import { parsePriceList, price, type Context, type Selection } from './index.ts'

function loadDoc(): unknown {
  const text = SQL
  const start = text.indexOf('-- price-doc:begin')
  const end = text.indexOf('-- price-doc:end')
  if (start < 0 || end < start) throw new Error('price-doc 구간을 찾을 수 없다')
  const m = /\$doc\$([\s\S]*)\$doc\$/.exec(text.slice(start, end))
  if (!m) throw new Error('price-doc 구간에 $doc$ JSON이 없다')
  return JSON.parse(m[1])
}

const DOC = loadDoc() as Parameters<typeof price>[0]

const BASE_SEL: Selection = {
  productId: '10000000-0000-0000-0000-000000000001',
  options: {
    '20000000-0000-0000-0000-000000000001': ['30000000-0000-0000-0000-000000000002'],
    '20000000-0000-0000-0000-000000000002': ['30000000-0000-0000-0000-000000000004'],
    '20000000-0000-0000-0000-000000000003': ['30000000-0000-0000-0000-000000000005'],
    '20000000-0000-0000-0000-000000000004': ['30000000-0000-0000-0000-000000000006'],
  },
  areaId: '60000000-0000-0000-0000-000000000001',
  custom: [],
  discountPct: 0,
}
const CTX: Context = { widthMm: 1500, heightMm: 2300, qty: { handle_leaves: 1 }, flags: ['kick'] }

describe('DB 가격표 문서 ↔ 엔진', () => {
  it('DB가 만든 문서를 엔진이 받는다', () => {
    expect(() => parsePriceList(DOC)).not.toThrow()
  })

  it('DB 문서로 견적: 3연동 + 블랙 + 바형 1짝 + 레일 1.5m + 야간 10% + 고시 + 서울', () => {
    const q = price(DOC, BASE_SEL, CTX)
    // 1,200,000 + 30,000 + 40,000 + 45,000 + 150,000 + 50,000 = 1,515,000, 야간 10% = 151,500
    expect([q.subtotal, q.promoTotal, q.supply, q.vat, q.total]).toEqual([1_666_500, 0, 1_666_500, 166_650, 1_833_150])
  })

  it('끈 옵션(센서손잡이)은 3연동에서 고를 수 없다', () => {
    const sel = { ...BASE_SEL, options: { ...BASE_SEL.options, '20000000-0000-0000-0000-000000000002': ['30000000-0000-0000-0000-000000000007'] } }
    expect(() => price(DOC, sel, CTX)).toThrow(expect.objectContaining({ code: 'option_not_allowed' }))
  })
})
