import { describe, expect, it, vi } from 'vitest'
import { attachSignature, priceQuote, renderQuoteDoc } from '../../../packages/pricing/src/index.ts'
import { qdoc, golden } from '../../../packages/pricing/src/quote.fixture.ts'
import { signQuote, type ConsultRow, type Membership, type QuoteRow, type SignDeps } from './sign.ts'
import { pendingDocHtml, viewBody, approvedDocHtml } from './approval.ts'
import { makePng } from './png.fixture.ts'

const UUID = '3f2b8c1e-6a4d-4b7e-9c21-0d5e8f7a1b2c'
const TOKEN = 'A'.repeat(43)
const SIG = makePng(600, 300, (x, y) => (y === 150 && x >= 100 && x < 300 ? [0, 0, 0, 255] : [255, 255, 255, 255]))
const BLANK = makePng(600, 300, () => [255, 255, 255, 255])
const NOW = new Date('2026-12-31T15:30:00Z')
// KST 2027-01-01 00:30
const SIGNED_AT = '2027-01-01 00:30'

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

// 저장된 미서명 견적서(승인 행의 doc_html). 실제 렌더링 결과를 쓴다(서명 칸 없음).
const STORED_DOC = renderQuoteDoc({
  quoteNo: '2026-0001',
  date: '2026-12-31',
  supplier: { name: '업체', owner: '', bizNo: '', address: '', phone: '', footer: '' },
  customer: { name: '홍길동', phone: '', address: '' },
  input: golden(),
  result: EXPECTED,
  vatDisplay: 'exclusive',
})

function fakeDeps(over: Partial<SignDeps> = {}): SignDeps {
  return {
    verifyToken: vi.fn(async (t: string) => (t === 'good' ? 'user-1' : null)),
    readMembership: vi.fn(async () => counselor),
    readQuote: vi.fn(async () => quoteRow),
    readConsult: vi.fn(async () => consultRow),
    readPriceDoc: vi.fn(async () => pricedDoc()),
    readQuoteCosts: vi.fn(async () => null),
    readSupplier: vi.fn(async () => ({ name: '', owner: '', bizNo: '', address: '', phone: '', footer: '' })),
    commit: vi.fn(async () => 'sig-1'),
    approvalCreate: vi.fn(async () => ({ token: TOKEN, expiresAt: '2027-01-30T00:00:00Z' })),
    approvalView: vi.fn(async () => ({ state: 'pending', docHtml: STORED_DOC, expiresAt: '2027-01-30T00:00:00Z' })),
    approvalApprove: vi.fn(async () => undefined),
    approvalRevise: vi.fn(async () => undefined),
    now: () => NOW,
    ...over,
  }
}

function post(raw: string, token: string | null = 'good'): Request {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (token !== null) headers.authorization = `Bearer ${token}`
  return new Request('https://example.test/functions/v1/sign-quote', { method: 'POST', headers, body: raw })
}

function createBody(over: Record<string, unknown> = {}): string {
  return JSON.stringify({ action: 'approval_create', quoteId: UUID, version: 1, total: EXPECTED.total, ...over })
}

function viewBodyJson(over: Record<string, unknown> = {}): string {
  return JSON.stringify({ action: 'approval_view', token: TOKEN, ...over })
}

function approveBody(over: Record<string, unknown> = {}): string {
  return JSON.stringify({ action: 'approval_approve', token: TOKEN, signerName: '홍길동', signaturePng: SIG, agreed: true, ...over })
}

function reviseBody(over: Record<string, unknown> = {}): string {
  return JSON.stringify({ action: 'approval_revise', token: TOKEN, note: '수량을 줄여 주세요', ...over })
}

describe('approval_create (사용자 JWT)', () => {
  it('JWT가 없으면 401이고 DB를 부르지 않는다', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(createBody(), null), deps)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ code: 'unauthorized' })
    expect(deps.readMembership).not.toHaveBeenCalled()
    expect(deps.approvalCreate).not.toHaveBeenCalled()
  })

  it('JWT가 틀리면 401', async () => {
    const res = await signQuote(post(createBody(), 'bad'), fakeDeps())
    expect(res.status).toBe(401)
  })

  it('sign 권한이 없으면 403이고 링크를 만들지 않는다', async () => {
    const deps = fakeDeps({ readMembership: vi.fn(async (): Promise<Membership> => ({ tenantStatus: 'active', perms: { role: 'staff' } })) })
    const res = await signQuote(post(createBody()), deps)
    expect(res.status).toBe(403)
    expect(deps.approvalCreate).not.toHaveBeenCalled()
  })

  it('합계가 다르면 409 amount_mismatch와 서버 합계, 링크를 만들지 않는다', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(createBody({ total: EXPECTED.total + 1 })), deps)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'amount_mismatch', serverTotal: EXPECTED.total })
    expect(deps.approvalCreate).not.toHaveBeenCalled()
  })

  it('성공하면 토큰과 만료 시각을 돌려주고, 저장 문서에는 서명 칸과 원가가 없다', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(createBody()), deps)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ token: TOKEN, expiresAt: '2027-01-30T00:00:00Z' })
    expect(deps.approvalCreate).toHaveBeenCalledTimes(1)
    const args = vi.mocked(deps.approvalCreate).mock.calls[0][0]
    expect(args.docHtml).not.toContain('class="sign"')
    expect(args.docHtml).not.toContain('611,111')
    expect(args.docHtml).toContain('1,000,000원')
    expect(JSON.stringify(args.snapshot)).not.toContain('"cost"')
    expect(args.userId).toBe('user-1')
    expect(args.quoteId).toBe(UUID)
    expect(args.version).toBe(1)
  })

  it('본문이 틀리면(quoteId 형식) 400이고 DB를 부르지 않는다', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(createBody({ quoteId: 'not-uuid' })), deps)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 'invalid_input' })
    expect(deps.readMembership).not.toHaveBeenCalled()
  })

  it('알 수 없는 키가 있으면 400', async () => {
    const res = await signQuote(post(createBody({ agreed: true })), fakeDeps())
    expect(res.status).toBe(400)
  })
})

describe('approval_view / approve / revise (링크 토큰, JWT 없음)', () => {
  it('Authorization 없이 조회가 되고, verifyToken과 멤버십을 부르지 않는다', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(viewBodyJson(), null), deps)
    expect(res.status).toBe(200)
    expect(deps.verifyToken).not.toHaveBeenCalled()
    expect(deps.readMembership).not.toHaveBeenCalled()
  })

  it('조회 응답의 키는 state, docHtml, expiresAt뿐이다', async () => {
    const deps = fakeDeps({
      approvalView: vi.fn(async () => ({ state: 'pending', docHtml: STORED_DOC, expiresAt: 'x', costs: { total: 1 }, id: 'secret' })),
    })
    const res = await signQuote(post(viewBodyJson(), null), deps)
    const json = (await res.json()) as Record<string, unknown>
    expect(Object.keys(json).sort()).toEqual(['docHtml', 'expiresAt', 'state'])
  })

  it('조회는 상태만 있는 경우도 200으로 돌려준다', async () => {
    const res = await signQuote(post(viewBodyJson(), null), fakeDeps({ approvalView: vi.fn(async () => ({ state: 'not_found' })) }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ state: 'not_found' })
  })

  it('토큰이 없거나 길이·글자가 틀리면 400이고 DB를 부르지 않는다', async () => {
    const bads = [
      JSON.stringify({ action: 'approval_view' }),
      JSON.stringify({ action: 'approval_view', token: 'A'.repeat(42) }),
      JSON.stringify({ action: 'approval_view', token: 'A'.repeat(44) }),
      JSON.stringify({ action: 'approval_view', token: 'A'.repeat(42) + '+' }),
      JSON.stringify({ action: 'approval_view', token: 'A'.repeat(42) + '=' }),
    ]
    for (const raw of bads) {
      const deps = fakeDeps()
      const res = await signQuote(post(raw, null), deps)
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ code: 'invalid_input' })
      expect(deps.approvalView).not.toHaveBeenCalled()
    }
  })

  it('모르는 action은 400 invalid_input이고 DB를 부르지 않는다', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(JSON.stringify({ action: 'approval_delete', token: TOKEN }), null), deps)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 'invalid_input' })
    expect(deps.approvalView).not.toHaveBeenCalled()
    expect(deps.approvalApprove).not.toHaveBeenCalled()
  })

  it('approve: 빈 서명 PNG는 대기 중인 링크여도 400이고 승인 RPC를 부르지 않는다', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(approveBody({ signaturePng: BLANK }), null), deps)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 'invalid_input' })
    expect(deps.approvalView).toHaveBeenCalledTimes(1)
    expect(deps.approvalApprove).not.toHaveBeenCalled()
  })

  it('approve: 모르는 토큰이면 빈 서명이어도 not_found(404)이고 승인 RPC를 부르지 않는다', async () => {
    const deps = fakeDeps({ approvalView: vi.fn(async () => ({ state: 'not_found' })) })
    const res = await signQuote(post(approveBody({ signaturePng: BLANK }), null), deps)
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ code: 'not_found' })
    expect(deps.approvalApprove).not.toHaveBeenCalled()
  })

  it('approve: agreed가 없거나 true가 아니면 400', async () => {
    const noAgree = JSON.stringify({ action: 'approval_approve', token: TOKEN, signerName: '홍길동', signaturePng: SIG })
    const res1 = await signQuote(post(noAgree, null), fakeDeps())
    expect(res1.status).toBe(400)
    const res2 = await signQuote(post(approveBody({ agreed: false }), null), fakeDeps())
    expect(res2.status).toBe(400)
  })

  it('approve: 상태별 오류 코드(expired 409, 처리됨 conflict 409, not_found 404, unavailable 403)', async () => {
    const cases: [string, number, string][] = [
      ['expired', 409, 'expired'],
      ['approved', 409, 'conflict'],
      ['revision', 409, 'conflict'],
      ['void', 409, 'conflict'],
      ['not_found', 404, 'not_found'],
      ['unavailable', 403, 'forbidden'],
    ]
    for (const [state, status, code] of cases) {
      const deps = fakeDeps({ approvalView: vi.fn(async () => ({ state })) })
      const res = await signQuote(post(approveBody(), null), deps)
      expect(res.status).toBe(status)
      expect(await res.json()).toEqual({ code })
      expect(deps.approvalApprove).not.toHaveBeenCalled()
    }
  })

  it('approve 성공: 저장 문서에 서명을 붙이고 온라인 승인으로 표시해 approvalApprove에 넘긴다', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(approveBody(), null), deps)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    const args = vi.mocked(deps.approvalApprove).mock.calls[0][0]
    const expected = attachSignature(STORED_DOC, { signerName: '홍길동', signedAt: SIGNED_AT, imagePng: SIG, online: true })
    expect(args.docHtml).toBe(expected)
    expect(args.docHtml).toContain('온라인 승인')
    expect(args.docHtml).toContain('class="sign"')
    expect(args.token).toBe(TOKEN)
    expect(args.signerName).toBe('홍길동')
    expect(deps.verifyToken).not.toHaveBeenCalled()
  })

  it('approve: 접속 IP와 브라우저 정보를 넘기고, Cloudflare가 붙인 IP를 앞세운다', async () => {
    const send = async (headers: Record<string, string>) => {
      const deps = fakeDeps()
      const req = post(approveBody(), null)
      for (const [k, v] of Object.entries(headers)) req.headers.set(k, v)
      await signQuote(req, deps)
      const { clientIp, clientUa } = vi.mocked(deps.approvalApprove).mock.calls[0][0]
      return { clientIp, clientUa }
    }
    expect(await send({ 'cf-connecting-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.1', 'user-agent': 'TestBrowser/1' }))
      .toEqual({ clientIp: '203.0.113.7', clientUa: 'TestBrowser/1' })
    expect((await send({ 'x-forwarded-for': '198.51.100.1, 203.0.113.7' })).clientIp).toBe('198.51.100.1, 203.0.113.7')
    expect(await send({})).toEqual({ clientIp: null, clientUa: null })
  })

  it('approve: DB 오류 메시지 expired는 409 expired로 옮긴다', async () => {
    const deps = fakeDeps({ approvalApprove: vi.fn(async () => { throw { message: 'expired' } }) })
    const res = await signQuote(post(approveBody(), null), deps)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'expired' })
  })

  it('revise: 공백뿐인 메시지는 400', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(reviseBody({ note: '   ' }), null), deps)
    expect(res.status).toBe(400)
    expect(deps.approvalRevise).not.toHaveBeenCalled()
  })

  it('revise: 1,001자는 400, 1,000자는 통과', async () => {
    const over = await signQuote(post(reviseBody({ note: 'a'.repeat(1001) }), null), fakeDeps())
    expect(over.status).toBe(400)
    const deps = fakeDeps()
    const ok = await signQuote(post(reviseBody({ note: 'a'.repeat(1000) }), null), deps)
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ ok: true })
    expect(vi.mocked(deps.approvalRevise).mock.calls[0]).toEqual([TOKEN, 'a'.repeat(1000)])
  })

  it('revise 성공은 Authorization 없이 {ok:true}', async () => {
    const deps = fakeDeps()
    const res = await signQuote(post(reviseBody(), null), deps)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(deps.verifyToken).not.toHaveBeenCalled()
  })
})

describe('기존 경로 보존', () => {
  it('본문이 없고 Authorization도 없으면 401', async () => {
    const res = await signQuote(post('', null), fakeDeps())
    expect(res.status).toBe(401)
  })

  it('JSON이 깨졌고 Authorization도 없으면 401', async () => {
    const res = await signQuote(post('{"quoteId":', null), fakeDeps())
    expect(res.status).toBe(401)
  })

  it('40만 자를 넘는 본문은 Authorization이 있든 없든 400이고 DB를 부르지 않는다', async () => {
    const deps = fakeDeps()
    const withAuth = await signQuote(post('x'.repeat(400_001)), deps)
    expect(withAuth.status).toBe(400)
    expect(await withAuth.json()).toEqual({ code: 'invalid_input' })
    const noAuth = await signQuote(post('x'.repeat(400_001), null), deps)
    expect(noAuth.status).toBe(400)
    expect(await noAuth.json()).toEqual({ code: 'invalid_input' })
    expect(deps.verifyToken).not.toHaveBeenCalled()
  })

  it('길이 표시 없이 스트림으로 보낸 40만 자 넘는 본문은 400이고, 상한 뒤로는 읽지 않는다', async () => {
    // 1,000자씩 1,000번(약 100만 자)을 pull할 때마다 세어, 상한 근처에서 멈추는지 본다.
    let pulled = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulled >= 1000) {
          controller.close()
          return
        }
        pulled += 1
        controller.enqueue(new TextEncoder().encode('x'.repeat(1000)))
      },
    })
    const req = new Request('https://example.test/functions/v1/sign-quote', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: stream,
      duplex: 'half',
    } as RequestInit)
    const deps = fakeDeps()
    const res = await signQuote(req, deps)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ code: 'invalid_input' })
    expect(deps.verifyToken).not.toHaveBeenCalled()
    // 상한은 40만 자(약 400청크)다. 여유를 두고도 전부 읽히지 않았음을 확인한다.
    expect(pulled).toBeLessThan(500)
  })

  it('상한 안의 빈 본문은 Authorization이 없으면 여전히 401', async () => {
    const res = await signQuote(post('', null), fakeDeps())
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ code: 'unauthorized' })
  })

  it('pure helper: pendingDocHtml은 pending일 때만 문서를 준다', () => {
    expect(pendingDocHtml({ state: 'pending', docHtml: 'x' })).toBe('x')
    expect(() => pendingDocHtml({ state: 'expired' })).toThrow()
  })

  it('pure helper: viewBody는 세 키만 고른다', () => {
    expect(viewBody({ state: 'void', docHtml: 'x', expiresAt: 'y', extra: 1 } as never)).toEqual({ state: 'void', docHtml: 'x', expiresAt: 'y' })
  })

  it('pure helper: approvedDocHtml은 attachSignature와 같다', () => {
    const sig = { signerName: '홍길동', signedAt: SIGNED_AT, imagePng: SIG }
    expect(approvedDocHtml(STORED_DOC, sig)).toBe(attachSignature(STORED_DOC, { ...sig, online: true }))
  })
})
