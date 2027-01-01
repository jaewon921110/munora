import { describe, expect, it } from 'vitest'
import { attachSignature, renderQuoteDoc, type DocSignature, type QuoteDocData } from './quote-doc.ts'
import { priceQuote } from './quote.ts'
import { golden, qdoc } from './quote.fixture.ts'
import { PricingError } from './errors.ts'

const SIG = 'data:image/png;base64,iVBORw0KGgo='

function data(patch: Partial<QuoteDocData> = {}): QuoteDocData {
  return {
    quoteNo: '2026-0001',
    date: '2026-12-08',
    supplier: { name: '도어플로우', owner: '이대표', bizNo: '123-45-67890', address: '서울 마포구', phone: '02-000-0000', footer: '감사합니다' },
    customer: { name: '김고객', phone: '010-0000-0000', address: '서울 강남구' },
    input: golden(),
    result: priceQuote(qdoc(), golden()),
    vatDisplay: 'exclusive',
    ...patch,
  }
}

describe('renderQuoteDoc', () => {
  it('골든 견적서: 번호·문·합계', () => {
    const html = renderQuoteDoc(data())
    for (const s of ['2026-0001', '현관', '거실', '3연동', '1,200 × 2,300 mm', '-50,000원', '1,333,800원', '133,380원', '1,467,180원'])
      expect(html).toContain(s)
  })

  it('화면에서는 본문 글자를 키운다', () => expect(renderQuoteDoc(data())).toContain('@media screen{body{font-size:15px}}'))

  it('긴 붙임 글자(띄어쓰기 없는 주소)도 칸 밖으로 넘치지 않게 어디서나 줄바꿈하고, 금액 칸은 줄바꿈하지 않는다', () => {
    const html = renderQuoteDoc(data({ customer: { name: '김고객', phone: '010', address: 'a'.repeat(80) } }))
    expect(html).toContain('word-break:keep-all;overflow-wrap:anywhere')
    expect(html).toContain('th.num,td.num{text-align:right;white-space:nowrap;width:3em}')
  })

  it('문마다 3D 그림과 도면을 넣고 참고용이라고 알린다. 그림이 없으면 둘 다 없다', () => {
    const view3d = 'data:image/jpeg;base64,AAAA'
    const drawing = 'data:image/png;base64,BBBB'
    const doors = data().result.doors
    const html = renderQuoteDoc(data({ images: doors.map((_, i) => (i === 0 ? { view3d, drawing } : null)) }))
    for (const s of [view3d, drawing, '<figcaption>3D 미리보기</figcaption>', '<figcaption>디자인 도면</figcaption>', '이해를 돕기 위한 그림']) expect(html).toContain(s)
    expect(html.match(/<figure>/g)).toHaveLength(2)
    expect(renderQuoteDoc(data())).not.toContain('<figure>')
    expect(renderQuoteDoc(data())).not.toContain('이해를 돕기 위한 그림')
  })

  it.each(['https://example.com/a.png', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,AAAA" onerror="x'])(
    '잘못된 문 그림 %s → 오류',
    (bad) => {
      const images = data().result.doors.map(() => ({ drawing: bad }))
      expect(() => renderQuoteDoc(data({ images }))).toThrow(PricingError)
    },
  )

  it('그림 수가 문 수와 다르면 오류', () => {
    expect(() => renderQuoteDoc(data({ images: [] }))).toThrow(PricingError)
  })

  it('현금 결제는 부가세 없이 합계만 보인다', () => {
    const d = data()
    const result = priceQuote(qdoc(), { ...d.input, pay: 'cash' })
    expect([result.vat, result.total]).toEqual([0, result.supply])
    const html = renderQuoteDoc({ ...d, result })
    expect(html).toContain('1,333,800원')
    expect(html).not.toContain('부가세')
    expect(html).not.toContain('공급가')
  })

  it('원가는 넣지 않는다', () => {
    const html = renderQuoteDoc(data())
    expect(html).not.toContain('978,000')
    expect(html).not.toContain('600,000')
  })

  it('부가세 별도 머리 문구', () => expect(renderQuoteDoc(data({ vatDisplay: 'exclusive' }))).toContain('1,333,800원 + 부가세'))

  it('부가세 포함 머리 문구', () => expect(renderQuoteDoc(data({ vatDisplay: 'inclusive' }))).toContain('1,467,180원 (부가세 포함)'))

  it('이스케이프', () => {
    const html = renderQuoteDoc(data({ customer: { name: '<img src=x onerror=alert(1)>', phone: '"\'&', address: '서울\n<b>강남</b>' } }))
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('&quot;&#39;&amp;')
    expect(html).not.toContain('<b>강남</b>')
    expect(html).not.toMatch(/<script/i)
  })

  it('문 위치 이름·직접 입력 이름도 이스케이프', () => {
    const input = golden()
    input.doors[0].label = '<i>현관</i>'
    input.custom[0].name = '<u>x</u>'
    const html = renderQuoteDoc(data({ input, result: priceQuote(qdoc(), input) }))
    expect(html).not.toContain('<i>현관</i>')
    expect(html).toContain('&lt;i&gt;현관&lt;/i&gt;')
    expect(html).not.toContain('<u>x</u>')
    expect(html).toContain('&lt;u&gt;x&lt;/u&gt;')
  })

  it('서명이 있으면 이미지·이름·시각', () => {
    const html = renderQuoteDoc(data({ signature: { signerName: '김고객', signedAt: '2026-12-08 10:00', imagePng: SIG } }))
    expect(html).toContain('<img')
    expect(html).toContain(SIG)
    expect(html).toContain('김고객')
    expect(html).toContain('2026-12-08 10:00')
  })

  it.each(['javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,AAA" onerror="x'])(
    '잘못된 서명 이미지 %s → 오류',
    (bad) => expect(() => renderQuoteDoc(data({ signature: { signerName: 'a', signedAt: 'b', imagePng: bad } }))).toThrow('invalid_signature_image'),
  )

  it('할인 0이면 할인 줄 없음', () => {
    const input = golden()
    input.discountPct = 0
    const html = renderQuoteDoc(data({ input, result: priceQuote(qdoc(), input) }))
    expect(html).not.toContain('할인')
    expect(html).toContain('1,404,000원')
  })

  it('요청 할인율이 상한을 넘으면 적용된 율(상한)을 표시', () => {
    const input = { ...golden(), discountPct: 80 }
    const html = renderQuoteDoc(data({ input, result: priceQuote(qdoc(), input) }))
    expect(html).toContain('할인 (50%)')
    expect(html).not.toContain('80%')
  })

  it('빈 공급자 칸은 줄을 생략', () => {
    const html = renderQuoteDoc(data({ supplier: { name: '도어플로우', owner: '이대표', bizNo: '', address: '서울 마포구', phone: '02-000-0000', footer: '' } }))
    expect(html).not.toContain('사업자등록번호')
    expect(html).toContain('이대표')
  })

  it('input과 result의 문 수가 다르면 invalid_input', () => {
    const input = golden()
    input.doors = [input.doors[0]]
    const code = (() => { try { renderQuoteDoc(data({ input })); return null } catch (e) { return e instanceof PricingError ? e.code : 'other' } })()
    expect(code).toBe('invalid_input')
  })

  it('문 수는 같아도 문 이름이 다르면 invalid_input', () => {
    const input = golden()
    input.doors[1].label = '다른문'
    const code = (() => { try { renderQuoteDoc(data({ input })); return null } catch (e) { return e instanceof PricingError ? e.code : 'other' } })()
    expect(code).toBe('invalid_input')
  })

  it('같은 입력이면 같은 문자열', () => expect(renderQuoteDoc(data())).toBe(renderQuoteDoc(data())))
})

describe('attachSignature', () => {
  const sig: DocSignature = { signerName: '김고객', signedAt: '2026-12-08 10:00', imagePng: SIG }

  it('서명 없는 문서에 붙이면 서명을 처음부터 넣은 것과 같다', () => {
    expect(attachSignature(renderQuoteDoc(data()), sig)).toBe(renderQuoteDoc(data({ signature: sig })))
  })

  it('online이면 줄에 온라인 승인 표시', () => {
    const html = attachSignature(renderQuoteDoc(data()), { ...sig, online: true })
    expect(html).toContain('김고객 · 2026-12-08 10:00 · 온라인 승인')
  })

  it('online이 없으면 온라인 승인 미포함', () => {
    expect(attachSignature(renderQuoteDoc(data()), sig)).not.toContain('온라인 승인')
  })

  it('이름은 이스케이프된다', () => {
    const html = attachSignature(renderQuoteDoc(data()), { ...sig, signerName: '<b>x</b>' })
    expect(html).not.toContain('<b>x</b>')
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;')
  })

  it('이미 서명 칸이 있는 문서는 오류', () => {
    const signed = renderQuoteDoc(data({ signature: sig }))
    expect(() => attachSignature(signed, sig)).toThrow()
  })

  it('</body></html>로 끝나지 않는 문자열은 오류', () => {
    expect(() => attachSignature('<html><body>x</body>', sig)).toThrow()
    expect(() => attachSignature(renderQuoteDoc(data()) + 'x', sig)).toThrow()
  })

  it('data:image/png가 아닌 그림은 오류', () => {
    expect(() => attachSignature(renderQuoteDoc(data()), { ...sig, imagePng: 'javascript:alert(1)' })).toThrow('invalid_signature_image')
  })
})

describe('견적서의 열림 방향', () => {
  it('고른 문에만 적는다', () => {
    const plain = data()
    expect(renderQuoteDoc(plain)).not.toContain('열림')
    const doors = plain.input.doors.map((d, i) => (i === 0 ? { ...d, openSide: 'right' as const } : d))
    const html = renderQuoteDoc({ ...plain, input: { ...plain.input, doors } })
    expect(html).toContain('mm · 우열림</div>')
    expect(html.match(/열림/g)).toHaveLength(1)
  })

  it('여닫이 방식도 고른 문에 적는다', () => {
    const plain = data()
    const doors = plain.input.doors.map((d, i) => (i === 0 ? { ...d, swing: 'both' as const } : d))
    expect(renderQuoteDoc({ ...plain, input: { ...plain.input, doors } })).toContain('mm · 180° 양방향 열림</div>')
  })
})
