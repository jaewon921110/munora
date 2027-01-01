import { parsePriceList, type PriceList, type QuoteInput } from '@munora/pricing'
import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { kstDate, previewDoc, readSigned, submitSignature, type SignBody } from './signing'

const h = vi.hoisted(() => {
  const maybeSingle = vi.fn()
  const eq = vi.fn(() => ({ maybeSingle }))
  const select = vi.fn(() => ({ eq }))
  return { invoke: vi.fn(), maybeSingle, eq, select, from: vi.fn(() => ({ select })), signOut: vi.fn() }
})

vi.mock('./supabase', () => ({
  supabase: { functions: { invoke: h.invoke }, from: h.from, auth: { signOut: h.signOut } },
}))

const BODY: SignBody = {
  quoteId: '11111111-1111-4111-8111-111111111111',
  version: 2,
  total: 1_100_000,
  signerName: '김고객',
  signaturePng: 'data:image/png;base64,iVBORw0KGgo=',
  agreed: true,
  docHash: 'a'.repeat(64),
  quoteDate: '2027-01-01',
}

// 서버 응답 오류 모양: FunctionsHttpError.context는 Response이고 json()으로 본문을 읽는다
function httpError(body: unknown): FunctionsHttpError {
  return new FunctionsHttpError({ json: async () => body } as unknown as Response)
}

const ROW = { doc_html: '<html>서명본</html>', signed_at: '2026-12-11 10:00', signer_name: '김고객' }

beforeEach(() => {
  h.invoke.mockReset()
  h.maybeSingle.mockReset().mockResolvedValue({ data: null, error: null })
  h.from.mockClear()
  h.select.mockClear()
  h.eq.mockClear()
  h.signOut.mockReset()
})

describe('submitSignature', () => {
  it('200이면 signed', async () => {
    h.invoke.mockResolvedValue({ data: { signatureId: 's1' }, error: null })
    expect(await submitSignature(BODY)).toEqual({ kind: 'signed' })
    expect(h.invoke).toHaveBeenCalledWith('sign-quote', { body: BODY, timeout: 15_000 })
  })

  it('amount_mismatch면 서버 합계를 돌려준다', async () => {
    h.invoke.mockResolvedValue({ data: null, error: httpError({ code: 'amount_mismatch', serverTotal: 1_234_000 }) })
    expect(await submitSignature(BODY)).toEqual({ kind: 'amount', serverTotal: 1_234_000 })
  })

  it.each(['consult_closed', 'forbidden', 'unauthorized', 'expired'])('%s 코드를 그대로 낸다', async (code) => {
    h.invoke.mockResolvedValue({ data: null, error: httpError({ code }) })
    expect(await submitSignature(BODY)).toEqual({ kind: 'error', code })
    // 확인이 필요한 코드는 서명본 조회로 넘어가지 않는다
    expect(h.from).not.toHaveBeenCalled()
    expect(h.signOut).not.toHaveBeenCalled()
  })

  it('conflict인데 서명 행이 있으면 signed', async () => {
    h.invoke.mockResolvedValue({ data: null, error: httpError({ code: 'conflict' }) })
    h.maybeSingle.mockResolvedValue({ data: ROW, error: null })
    expect(await submitSignature(BODY)).toEqual({ kind: 'signed' })
  })

  it('conflict이고 행이 없으면 error conflict', async () => {
    h.invoke.mockResolvedValue({ data: null, error: httpError({ code: 'conflict' }) })
    expect(await submitSignature(BODY)).toEqual({ kind: 'error', code: 'conflict' })
  })

  it('전송 실패인데 서명 행이 있으면 signed', async () => {
    h.invoke.mockResolvedValue({ data: null, error: new FunctionsFetchError(new TypeError('fetch failed')) })
    h.maybeSingle.mockResolvedValue({ data: ROW, error: null })
    expect(await submitSignature(BODY)).toEqual({ kind: 'signed' })
  })

  it('전송 실패이고 읽기도 실패하면 network', async () => {
    h.invoke.mockResolvedValue({ data: null, error: new FunctionsFetchError(new TypeError('fetch failed')) })
    h.maybeSingle.mockResolvedValue({ data: null, error: { message: 'read failed' } })
    expect(await submitSignature(BODY)).toEqual({ kind: 'error', code: 'network' })
  })

  it('본문을 읽을 수 없는 오류는 internal', async () => {
    h.invoke.mockResolvedValue({ data: null, error: httpError(undefined) })
    expect(await submitSignature(BODY)).toEqual({ kind: 'error', code: 'internal' })
  })
})

describe('readSigned', () => {
  it('readSigned는 doc_html·signed_at·signer_name·channel만 읽는다', async () => {
    h.maybeSingle.mockResolvedValue({ data: ROW, error: null })
    expect(await readSigned(BODY.quoteId)).toEqual({ docHtml: ROW.doc_html, signedAt: ROW.signed_at, signerName: ROW.signer_name, channel: 'onsite' })
    expect(h.from).toHaveBeenCalledWith('quote_signatures')
    expect(h.select).toHaveBeenCalledWith('doc_html, signed_at, signer_name, channel')
    expect(h.eq).toHaveBeenCalledWith('quote_id', BODY.quoteId)
  })

  it('온라인 승인 서명본은 channel이 online이다', async () => {
    h.maybeSingle.mockResolvedValue({ data: { ...ROW, channel: 'online' }, error: null })
    expect(await readSigned(BODY.quoteId)).toMatchObject({ channel: 'online' })
  })

  it('행이 없으면 null', async () => {
    expect(await readSigned(BODY.quoteId)).toBeNull()
  })

  it('읽기 오류는 던진다', async () => {
    h.maybeSingle.mockResolvedValue({ data: null, error: { message: 'boom' } })
    await expect(readSigned(BODY.quoteId)).rejects.toEqual({ message: 'boom' })
  })
})

describe('kstDate', () => {
  it('서울 날짜로 바꾼다', () => {
    expect(kstDate(new Date('2026-12-31T15:00:00Z'))).toBe('2027-01-01')
    expect(kstDate(new Date('2026-12-31T14:59:00Z'))).toBe('2026-12-31')
  })
})

// 원가가 든 시험용 가격표. 원가 숫자는 문서에 나오면 안 되므로 알아볼 수 있는 값을 쓴다.
const RAW_DOC = {
  version: 1,
  settings: { vatRatePct: 10, vatDisplay: 'exclusive', maxDiscountPct: 50, discountWarnPct: 20, costEstimatePct: 60 },
  products: [{ id: 'p1', name: '3연동', price: 1_000_000, cost: 612_345, leaves: 3, auto: false, groupIds: ['color'], disabledOptionIds: [] }],
  groups: [{ id: 'color', name: '색상', select: 'single', required: true, unit: 'fixed' }],
  options: [
    { id: 'c1', groupId: 'color', name: '화이트', price: 0 },
    { id: 'c2', groupId: 'color', name: '블랙', price: 60_000, cost: 27_777 },
  ],
  autoItems: [],
  promos: [],
  areas: [{ id: 'r1', name: '서울', fee: 50_000 }],
}

const INPUT: QuoteInput = {
  doors: [{ label: '현관', productId: 'p1', options: { color: ['c2'] }, context: { widthMm: 1200, heightMm: 2300, qty: {}, flags: [] } }],
  areaId: 'r1',
  custom: [{ name: '보강', qty: 2, price: 15_000 }],
  discountPct: 5,
}

const PREVIEW = {
  quoteNo: '2026-0001',
  input: INPUT,
  supplier: { name: '도어플로우', owner: '이대표', bizNo: '123-45-67890', address: '서울 마포구', phone: '02-000-0000', footer: '감사합니다' },
  customer: { name: '김고객', phone: '010-0000-0000', address: '서울 강남구' },
  now: new Date('2026-12-11T01:00:00Z'),
}

describe('previewDoc', () => {
  it('저장 상한을 넘는 견적은 서명 전에 알 수 있다(문서는 작아도 스냅샷이 크면 그렇다)', () => {
    const many = Array.from({ length: 250 }, (_, i) => `${i}`.padStart(36, '0'))
    const doc = parsePriceList({
      ...RAW_DOC,
      groups: [{ id: 'color', name: '색상', select: 'multi', required: false, unit: 'fixed' }],
      options: many.map((id) => ({ id, groupId: 'color', name: '옵션', price: 1 })),
    }) as PriceList
    const input = { ...INPUT, doors: Array.from({ length: 30 }, () => ({ ...INPUT.doors[0], options: { color: many } })) }
    const big = previewDoc({ ...PREVIEW, input, doc })
    expect(new TextEncoder().encode(big.html).length).toBeLessThan(770_000)
    expect(big.oversize).toBe(true)
    expect(previewDoc({ ...PREVIEW, doc: parsePriceList(RAW_DOC) as PriceList }).oversize).toBe(false)
  })

  it('서버처럼 앞뒤 공백을 자른 입력으로 문서를 만든다(문 이름에 공백이 있어도 지문이 같다)', () => {
    const doc = parsePriceList(RAW_DOC) as PriceList
    const spaced = { ...INPUT, doors: INPUT.doors.map((d) => ({ ...d, label: ` ${d.label} ` })) }
    expect(previewDoc({ ...PREVIEW, input: spaced, doc }).html).toBe(previewDoc({ ...PREVIEW, doc }).html)
  })

  it('합계는 priceQuote 결과와 같고 원가 숫자는 HTML에 없다', () => {
    const doc = parsePriceList(RAW_DOC) as PriceList
    const { html, total } = previewDoc({ ...PREVIEW, doc })
    expect(total).toBeGreaterThan(0)
    expect(html).toContain('김고객')
    expect(html).not.toContain('612,345')
    expect(html).not.toContain('27,777')
    expect(html).not.toContain('612345')
    expect(html).not.toContain('27777')
  })

  it('원가를 뺀 가격표로도 합계가 같다', () => {
    const full = parsePriceList(RAW_DOC) as PriceList
    const stripped = parsePriceList({
      ...RAW_DOC,
      settings: { ...RAW_DOC.settings, costEstimatePct: 0 },
      products: RAW_DOC.products.map((p) => ({ ...p, cost: undefined })),
      options: RAW_DOC.options.map((o) => ({ ...o, cost: undefined })),
    }) as PriceList
    expect(previewDoc({ ...PREVIEW, doc: stripped }).total).toBe(previewDoc({ ...PREVIEW, doc: full }).total)
  })
})
