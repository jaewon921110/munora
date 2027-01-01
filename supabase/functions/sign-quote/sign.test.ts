import { describe, expect, it, vi } from 'vitest'
import { docDigest, previousLayout, priceQuote, renderQuoteDoc } from '../../../packages/pricing/src/index.ts'
import { qdoc, golden } from '../../../packages/pricing/src/quote.fixture.ts'
import { prepareQuote, dbErrorCode, kstStamp, signQuote, type ConsultRow, type Membership, type QuoteRow, type SignDeps } from './sign.ts'
import { makePng } from './png.fixture.ts'

const UUID = '3f2b8c1e-6a4d-4b7e-9c21-0d5e8f7a1b2c'
// 획이 있는 600x300 서명 그림과, 아무것도 그리지 않은 빈 그림.
const SIG = makePng(600, 300, (x, y) => (y === 150 && x >= 100 && x < 300 ? [0, 0, 0, 255] : [255, 255, 255, 255]))
const BLANK = makePng(600, 300, () => [255, 255, 255, 255])
const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'authorization, x-client-info, apikey, content-type',
  'access-control-allow-methods': 'POST, OPTIONS',
}

// 가격표의 원가 값을 금액과 겹치지 않게 바꾼다(원가 숫자가 문서에 없는지 보는 시험용).
function pricedDoc() {
  const doc = qdoc()
  doc.products[0].cost = 611_111
  doc.products[1].cost = 322_222
  return doc
}

const EXPECTED = priceQuote(qdoc(), golden())

const quoteRow: QuoteRow = {
  id: UUID,
  consultId: 'c0000000-0000-4000-8000-000000000001',
  version: 1,
  status: 'draft',
  quoteNo: '2026-0001',
  priceListVersionId: 'pl-1',
  input: golden(),
}

const consultRow: ConsultRow = {
  status: 'open',
  customerName: '홍길동',
  customerPhone: '010-1234-5678',
  siteAddress: '서울시 강남구',
}

const counselor: Membership = { tenantStatus: 'active', perms: { role: 'counselor' } }

function fakeDeps(over: Partial<SignDeps> = {}) {
  const deps: SignDeps = {
    verifyToken: vi.fn(async (t: string) => (t === 'good' ? 'user-1' : null)),
    readMembership: vi.fn(async () => counselor),
    readQuote: vi.fn(async () => quoteRow),
    readConsult: vi.fn(async () => consultRow),
    readPriceDoc: vi.fn(async () => pricedDoc()),
    readQuoteCosts: vi.fn(async () => null),
    readSupplier: vi.fn(async () => ({ name: '', owner: '', bizNo: '', address: '', phone: '', footer: '' })),
    commit: vi.fn(async () => 'sig-1'),
    now: () => new Date('2026-12-31T15:30:00Z'),
    ...over,
  }
  return deps
}

// 화면이 보여 주는 미리보기(원가 없음)의 지문
function previewData(over: { customer?: Partial<ConsultRow>; date?: string } = {}) {
  const c = { ...consultRow, ...over.customer }
  return {
    quoteNo: quoteRow.quoteNo,
    date: over.date ?? '2027-01-01',
    supplier: { name: '', owner: '', bizNo: '', address: '', phone: '', footer: '' },
    customer: { name: c.customerName, phone: c.customerPhone, address: c.siteAddress },
    input: golden(),
    result: EXPECTED,
    vatDisplay: qdoc().settings.vatDisplay,
  }
}
const hashOf = (over: Parameters<typeof previewData>[0] = {}) => docDigest(renderQuoteDoc(previewData(over)))
const HASH = await hashOf()

function body(over: Record<string, unknown> = {}): string {
  return JSON.stringify({
    quoteId: UUID,
    version: 1,
    total: EXPECTED.total,
    signerName: '홍길동',
    signaturePng: SIG,
    agreed: true,
    // fakeDeps의 지금(2026-12-31T15:30Z)은 한국 시각으로 2027-01-01이다
    quoteDate: '2027-01-01',
    docHash: HASH,
    ...over,
  })
}

function post(raw: string, token: string | null = 'good'): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (token !== null) headers.authorization = `Bearer ${token}`
  return new Request('https://example.test/functions/v1/sign-quote', { method: 'POST', headers, body: raw })
}

describe('서명은 직원 기기에서만', () => {
  it.each(['approval_create', 'approval_view', 'approval_approve', 'approval_revise'])('링크 승인 요청(%s)은 받지 않는다', async (action) => {
    const deps = fakeDeps()
    const res = await signQuote(post(body({ action })), deps)
    expect(res.status).toBe(400)
    expect(deps.commit).not.toHaveBeenCalled()
  })
})

describe('signQuote 정상 흐름', () => {
  it('정상 서명은 200과 서명 번호를 돌려주고 commit을 한 번 부른다', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(body()), deps)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ signatureId: 'sig-1' })
    expect(deps.commit).toHaveBeenCalledTimes(1)
  })

  it('줄바꿈을 고치기 전 모양을 본 옛 앱의 서명도 받고, 본 모양으로 남긴다', async () => {
    const now = renderQuoteDoc(previewData())
    const before = previousLayout(now)
    expect(before).not.toBe(now)
    expect(before).not.toMatch(/keep-all|class="nw"/)
    const deps = fakeDeps()
    const res = await signQuote(post(body({ docHash: await docDigest(before) })), deps)
    expect(res.status).toBe(200)
    expect(deps.commit).toHaveBeenCalledWith(expect.objectContaining({ docHtml: expect.not.stringMatching(/keep-all|class="nw"/) }))
  })

  it('스냅샷에는 원가 키가 없고, 문서에는 원가 숫자가 없다', async () => {
    const deps = fakeDeps()
    await signQuote(post(body()), deps)
    const args = vi.mocked(deps.commit).mock.calls[0][0]
    expect(JSON.stringify(args.snapshot)).not.toContain('"cost"')
    // 양성 대조: 금액은 그대로 보인다.
    expect(args.docHtml).toContain('1,000,000원')
    expect(args.docHtml).not.toContain('611,111')
    expect(args.docHtml).not.toContain('322,222')
    expect(args.costs.total).toBe(priceQuote(pricedDoc(), golden()).cost)
  })

  it('원가 행이 없으면 입력의 클라이언트 cost가 costs.total에 들어가지 않는다', async () => {
    const withClientCost = { ...golden(), custom: [{ name: '보강', qty: 2, price: 15_000, cost: 999_999 }] }
    const deps = fakeDeps({
      readQuote: vi.fn(async () => ({ ...quoteRow, input: withClientCost })),
      readQuoteCosts: vi.fn(async () => null),
    })
    const res = await signQuote(post(body()), deps)
    expect(res.status).toBe(200)
    const args = vi.mocked(deps.commit).mock.calls[0][0]
    expect(args.costs.customCosts).toBe('missing')
    expect(args.costs.total).toBe(priceQuote(pricedDoc(), golden()).cost)
    expect(JSON.stringify(args.snapshot)).not.toContain('"cost"')
  })

  it('고객 이름은 HTML 이스케이프된다', async () => {
    const deps = fakeDeps({
      readConsult: vi.fn(async () => ({ ...consultRow, customerName: '<script>alert(1)</script>' })),
    })
    const docHash = await hashOf({ customer: { customerName: '<script>alert(1)</script>' } })
    const res = await signQuote(post(body({ docHash })), deps)
    expect(res.status).toBe(200)
    const args = vi.mocked(deps.commit).mock.calls[0][0]
    expect(args.docHtml).not.toContain('<script>')
    expect(args.docHtml).toContain('&lt;script&gt;')
  })

  it('원가 행이 있으면 merged, 없으면 missing이고 여전히 200', async () => {
    const merged = fakeDeps({ readQuoteCosts: vi.fn(async () => ({ custom: [1234], items: {}, updatedAt: '2026-01-01T00:00:00.123456+00:00' })) })
    const r1 = await signQuote(post(body()), merged)
    expect(r1.status).toBe(200)
    expect(vi.mocked(merged.commit).mock.calls[0][0].costs.customCosts).toBe('merged')

    const missing = fakeDeps({ readQuoteCosts: vi.fn(async () => null) })
    const r2 = await signQuote(post(body()), missing)
    expect(r2.status).toBe(200)
    expect(vi.mocked(missing.commit).mock.calls[0][0].costs.customCosts).toBe('missing')
  })
})

describe('signQuote 서명 그림 검사', () => {
  it('빈 서명은 invalid_input이고 DB를 읽지 않는다', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(body({ signaturePng: BLANK })), deps)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 'invalid_input' })
    expect(deps.readMembership).not.toHaveBeenCalled()
    expect(deps.readQuote).not.toHaveBeenCalled()
    expect(deps.commit).not.toHaveBeenCalled()
  })
})

describe('signQuote 인증·형식·권한', () => {
  it('토큰 없으면 401', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(body(), null), deps)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ code: 'unauthorized' })
  })

  it('verifyToken이 null이면 401', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(body(), 'bad'), deps)
    expect(res.status).toBe(401)
    expect(deps.readQuote).not.toHaveBeenCalled()
  })

  it('GET은 405', async () => {
    const res = await signQuote(new Request('https://example.test/', { method: 'GET' }), fakeDeps())
    expect(res.status).toBe(405)
    expect(await res.json()).toEqual({ code: 'method_not_allowed' })
  })

  it('OPTIONS는 본문 없는 204와 CORS 머리글을 돌려준다', async () => {
    const res = await signQuote(new Request('https://example.test/', { method: 'OPTIONS' }), fakeDeps())
    expect(res.status).toBe(204)
    expect(await res.text()).toBe('')
    for (const [k, v] of Object.entries(CORS_HEADERS)) expect(res.headers.get(k)).toBe(v)
  })

  it('모든 응답에 CORS 머리글과 JSON content-type이 붙는다', async () => {
    const res = await signQuote(post('not json'), fakeDeps())
    expect(res.status).toBe(400)
    expect(res.headers.get('content-type')).toBe('application/json')
    for (const [k, v] of Object.entries(CORS_HEADERS)) expect(res.headers.get(k)).toBe(v)
  })

  it('본문이 깨지면 400 invalid_input', async () => {
    const res = await signQuote(post('{"quoteId":'), fakeDeps())
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 'invalid_input' })
  })

  it('sign 권한이 없는 역할(staff)은 403이고 견적을 읽지도 commit하지도 않는다', async () => {
    const deps = fakeDeps({ readMembership: vi.fn(async (): Promise<Membership> => ({ tenantStatus: 'active', perms: { role: 'staff' } })) })
    const res = await signQuote(post(body()), deps)
    expect(res.status).toBe(403)
    expect(deps.readQuote).not.toHaveBeenCalled()
    expect(deps.commit).not.toHaveBeenCalled()
  })

  it('중지된 업체는 403이고 견적을 읽지도 commit하지도 않는다', async () => {
    const deps = fakeDeps({ readMembership: vi.fn(async (): Promise<Membership> => ({ tenantStatus: 'suspended', perms: { role: 'owner' } })) })
    const res = await signQuote(post(body()), deps)
    expect(res.status).toBe(403)
    expect(deps.readQuote).not.toHaveBeenCalled()
    expect(deps.commit).not.toHaveBeenCalled()
  })
})

describe('signQuote 견적 상태', () => {
  it('견적이 안 보이면 404', async () => {
    const res = await signQuote(post(body()), fakeDeps({ readQuote: vi.fn(async () => null) }))
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ code: 'not_found' })
  })

  it('버전이 다르면 409 conflict', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(body({ version: 2 })), deps)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'conflict' })
    expect(deps.commit).not.toHaveBeenCalled()
  })

  it('이미 서명된 견적은 409 conflict', async () => {
    const res = await signQuote(post(body()), fakeDeps({ readQuote: vi.fn(async () => ({ ...quoteRow, status: 'signed' })) }))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'conflict' })
  })

  it('상담이 안 보이면 404', async () => {
    const res = await signQuote(post(body()), fakeDeps({ readConsult: vi.fn(async () => null) }))
    expect(res.status).toBe(404)
  })

  it('상담이 종료됐으면 409 consult_closed', async () => {
    const deps = fakeDeps({ readConsult: vi.fn(async () => ({ ...consultRow, status: 'closed' })) })
    const res = await signQuote(post(body()), deps)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'consult_closed' })
    expect(deps.commit).not.toHaveBeenCalled()
  })

  it('상담이 시공 완료면 409 consult_done', async () => {
    const deps = fakeDeps({ readConsult: vi.fn(async () => ({ ...consultRow, status: 'done' })) })
    const res = await signQuote(post(body()), deps)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'consult_done' })
    expect(deps.commit).not.toHaveBeenCalled()
  })

  it('합계가 다르면 409 amount_mismatch와 서버 합계, commit 미호출', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(body({ total: EXPECTED.total + 1 })), deps)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'amount_mismatch', serverTotal: EXPECTED.total })
    expect(deps.commit).not.toHaveBeenCalled()
  })

  it('견적 입력이 깨졌으면 400 invalid_input', async () => {
    const res = await signQuote(post(body()), fakeDeps({ readQuote: vi.fn(async () => ({ ...quoteRow, input: {} })) }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 'invalid_input' })
  })

  it('원가를 읽은 시각을 그대로 commit에 넘기고, 행이 없으면 -infinity', async () => {
    const at = '2026-01-01T00:00:00.123456+00:00'
    const withRow = fakeDeps({ readQuoteCosts: vi.fn(async () => ({ custom: [1], items: {}, updatedAt: at })) })
    await signQuote(post(body()), withRow)
    expect(withRow.commit).toHaveBeenCalledWith(expect.objectContaining({ costsAt: at }))
    const without = fakeDeps()
    await signQuote(post(body()), without)
    expect(without.commit).toHaveBeenCalledWith(expect.objectContaining({ costsAt: '-infinity' }))
  })

  // 현장 서명과 승인 링크가 함께 쓰는 준비 단계
  it('청구 줄의 원가는 항목별 칸에서 읽어 서명 원가에 넣는다', async () => {
    // 단가 0인 청구 줄을 더하면 합계는 그대로다
    const input = { ...golden(), custom: [...golden().custom, { name: '철거비', qty: 1, price: 0, item: 'w1' }] }
    const costOf = async (items: Record<string, number | null>) => {
      const deps = fakeDeps({
        readQuote: vi.fn(async () => ({ ...quoteRow, input })),
        readQuoteCosts: vi.fn(async () => ({ custom: input.custom.map(() => null), items, updatedAt: '2026-01-01T00:00:00.123456+00:00' })),
      })
      return (await prepareQuote(deps, 'good', { quoteId: UUID, version: 1, total: EXPECTED.total })).costs.total
    }
    expect((await costOf({ w1: 900 })) - (await costOf({}))).toBe(900)
  })

  it.each(['widthMm', 'heightMm'])('%s가 최소 치수보다 작으면 400 invalid_input, commit 미호출', async (key) => {
    const input = golden()
    Object.assign(input.doors[0]?.context ?? {}, { [key]: 0 })
    const deps = fakeDeps({ readQuote: vi.fn(async () => ({ ...quoteRow, input })) })
    const res = await signQuote(post(body()), deps)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 'invalid_input' })
    expect(deps.commit).not.toHaveBeenCalled()
  })

  it('가격표가 깨졌으면 400 invalid_input', async () => {
    const res = await signQuote(post(body()), fakeDeps({ readPriceDoc: vi.fn(async () => ({})) }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 'invalid_input' })
  })
})

describe('signQuote commit 오류 매핑', () => {
  async function statusOf(thrown: unknown) {
    const deps = fakeDeps({ commit: vi.fn(async () => { throw thrown }) })
    return signQuote(post(body()), deps)
  }

  it('P0001 forbidden은 403', async () => {
    const res = await statusOf({ code: 'P0001', message: 'forbidden' })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ code: 'forbidden' })
  })

  it('23505는 409 conflict', async () => {
    const res = await statusOf({ code: '23505' })
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'conflict' })
  })

  it('23514는 400 invalid_input', async () => {
    const res = await statusOf({ code: '23514' })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 'invalid_input' })
  })

  it('그 밖의 오류는 500 internal이고 내용을 싣지 않는다', async () => {
    const res = await statusOf(new Error('boom'))
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({ code: 'internal' })
    expect(text).not.toContain('boom')
  })
})

describe('signQuote 알 수 없는 오류 기록', () => {
  it('처리하지 못한 오류는 500 internal이고, 기록에는 이름만 남고 메시지는 남지 않는다', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const deps = fakeDeps({ readMembership: vi.fn(async () => { throw new Error('secret-body-xyz') }) })
      const res = await signQuote(post(body()), deps)
      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({ code: 'internal' })
      expect(spy).toHaveBeenCalledTimes(1)
      const logged = String(spy.mock.calls[0][0])
      expect(logged).toBe('signQuote: Error')
      expect(logged).not.toContain('secret-body-xyz')
    } finally {
      spy.mockRestore()
    }
  })
})

describe('kstStamp와 dbErrorCode', () => {
  it('UTC 12-31 15:30은 KST 1-1 00:30', () => {
    expect(kstStamp(new Date('2026-12-31T15:30:00Z'))).toEqual({ date: '2027-01-01', time: '00:30' })
  })

  it('dbErrorCode는 메시지 코드를 먼저 보고, 없으면 SQLSTATE를 본다', () => {
    expect(dbErrorCode({ message: 'consult_closed' })).toBe('consult_closed')
    expect(dbErrorCode({ message: 'consult_done' })).toBe('consult_done')
    expect(dbErrorCode({ code: '23514', message: 'other' })).toBe('invalid_input')
    expect(dbErrorCode(null)).toBe('internal')
    expect(dbErrorCode('boom')).toBe('internal')
  })
})

describe('고객이 본 문서와 저장되는 서명본', () => {
  it('미리보기 뒤에 주소가 바뀌었으면 409 conflict이고 저장하지 않는다', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(body({ docHash: await hashOf({ customer: { siteAddress: '옛 주소' } }) })), deps)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'conflict' })
    expect(deps.commit).not.toHaveBeenCalled()
  })

  it('업체·고객 정보가 같아도 금액 줄이 다르면(가격표가 달라지면) 받지 않는다', async () => {
    const other = pricedDoc()
    other.products[0].name = '다른 이름'
    const deps = fakeDeps({ readPriceDoc: vi.fn(async () => other) })
    const res = await signQuote(post(body()), deps)
    expect(res.status).toBe(409)
    expect(deps.commit).not.toHaveBeenCalled()
  })

  it('문서 지문을 보내지 않는 예전 화면·앱의 서명은 받지 않는다', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(body({ docHash: undefined })), deps)
    expect(res.status).toBe(400)
    expect(deps.commit).not.toHaveBeenCalled()
  })
})

describe('견적 날짜와 크기', () => {
  it('자정 전에 본 날짜를 그대로 찍는다', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(body({ quoteDate: '2026-12-31', docHash: await hashOf({ date: '2026-12-31' }) })), deps)
    expect(res.status).toBe(200)
    const docHtml = vi.mocked(deps.commit).mock.calls[0][0].docHtml
    expect(docHtml).toContain('날짜 2026-12-31')
    // 서명 시각은 견적 날짜가 아니라 서버가 서명을 받은 때다(DB의 signed_at과 같은 날)
    expect(docHtml).toContain('홍길동 · 2027-01-01 00:30')
    // DB의 signed_at에도 문서에 찍은 것과 같은 시각을 넘긴다
    expect(deps.commit).toHaveBeenCalledWith(expect.objectContaining({ signedAt: '2026-12-31T15:30:00.000Z' }))
  })

  it('서버 날짜와 하루보다 어긋나면 409 date_mismatch', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(body({ quoteDate: '2026-12-30' })), deps)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'date_mismatch' })
    expect(deps.commit).not.toHaveBeenCalled()
  })

  it('문 그림은 고객이 본 지문과 같아야 하고 저장 문서에 들어간다', async () => {
    const images = golden().doors.map(() => ({ view3d: 'data:image/jpeg;base64,/9j/AAAA', drawing: 'data:image/png;base64,iVBORw0KGgoZZZZ' }))
    const docHash = await docDigest(renderQuoteDoc({
      quoteNo: quoteRow.quoteNo,
      date: '2027-01-01',
      supplier: { name: '', owner: '', bizNo: '', address: '', phone: '', footer: '' },
      customer: { name: consultRow.customerName, phone: consultRow.customerPhone, address: consultRow.siteAddress },
      input: golden(),
      result: EXPECTED,
      vatDisplay: qdoc().settings.vatDisplay,
      images,
    }))
    const pinned = pricedDoc()
    pinned.looks = true
    const deps = fakeDeps({ readPriceDoc: vi.fn(async () => pinned) })
    // 그림을 빼고 보내면 고객이 본 문서와 달라 받지 않는다
    expect((await signQuote(post(body({ docHash })), deps)).status).toBe(409)
    expect((await signQuote(post(body({ docHash, images })), deps)).status).toBe(200)
    expect(vi.mocked(deps.commit).mock.calls[0][0].docHtml).toContain('data:image/jpeg;base64,/9j/AAAA')
  })

  it('문 모양이 고정되지 않은 가격표의 서명본에는 보낸 그림을 넣지 않는다', async () => {
    const deps = fakeDeps()
    const images = golden().doors.map(() => ({ drawing: 'data:image/png;base64,iVBORw0KGgoZZZZ' }))
    expect((await signQuote(post(body({ images })), deps)).status).toBe(200)
    expect(vi.mocked(deps.commit).mock.calls[0][0].docHtml).not.toContain('iVBORw0KGgoZZZZ')
  })

  it('문 모양이 게시된 상품의 문은 도면 없이는 서명되지 않는다', async () => {
    const pictured = pricedDoc()
    for (const p of pictured.products) p.template = 'triple'
    const deps = fakeDeps({ readPriceDoc: vi.fn(async () => pictured) })
    const res = await signQuote(post(body()), deps)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 'invalid_input' })
    expect(deps.commit).not.toHaveBeenCalled()
  })

  it('문서가 저장 상한을 넘으면 413 too_large', async () => {
    const big = pricedDoc()
    for (const p of big.products) p.name = '가'.repeat(400_000)
    const deps = fakeDeps({ readPriceDoc: vi.fn(async () => big) })
    const docHash = await docDigest(renderQuoteDoc({
      quoteNo: quoteRow.quoteNo,
      date: '2027-01-01',
      supplier: { name: '', owner: '', bizNo: '', address: '', phone: '', footer: '' },
      customer: { name: consultRow.customerName, phone: consultRow.customerPhone, address: consultRow.siteAddress },
      input: golden(),
      result: priceQuote(big, golden()),
      vatDisplay: big.settings.vatDisplay,
    }))
    const res = await signQuote(post(body({ docHash })), deps)
    expect(res.status).toBe(413)
    expect(await res.json()).toEqual({ code: 'too_large' })
    expect(deps.commit).not.toHaveBeenCalled()
  })
})
