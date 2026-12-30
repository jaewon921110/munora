// sign-quote 통합 시험. 실행 중인 로컬 스택과 `supabase functions serve sign-quote`가 필요하다.
// 환경 변수(EDGE_SUPABASE_URL, EDGE_PUBLISHABLE_KEY, EDGE_SECRET_KEY) 중 하나라도 없으면 건너뛴다.
// EDGE_REQUIRED=1이면 건너뛰지 않고 실패한다(CI). 값은 출력하지 않고 이름만 알린다.
// 준비는 공개 API로만 한다: 서버 키로 업체와 사장 초대를 만들고, 사장이 직접 수락·상품 게시·상담·견적안을 만든다.
import { randomUUID } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import { describe, expect, it, beforeAll } from 'vitest'
import { docDigest, priceQuote, renderQuoteDoc, type PriceList, type QuoteInput } from '../../../packages/pricing/src/index.ts'
import { makePng } from './png.fixture.ts'

const URL_BASE = process.env.EDGE_SUPABASE_URL ?? ''
const PUBLISHABLE = process.env.EDGE_PUBLISHABLE_KEY ?? ''
const SECRET = process.env.EDGE_SECRET_KEY ?? ''
const REQUIRED_NAMES = ['EDGE_SUPABASE_URL', 'EDGE_PUBLISHABLE_KEY', 'EDGE_SECRET_KEY'] as const
const missing = REQUIRED_NAMES.filter((n) => (process.env[n] ?? '') === '')
const enabled = missing.length === 0
if (!enabled && process.env.EDGE_REQUIRED === '1') {
  // 수집 단계에서 던지면 파일 전체가 실패하므로 건너뛰지 않는다.
  throw new Error(`EDGE_REQUIRED=1인데 환경 변수가 없다: ${missing.join(', ')}`)
}

const FUNCTION_URL = `${URL_BASE}/functions/v1/sign-quote`
// 획이 있는 600x300 서명 그림(시험용).
const SIGNATURE_PNG = makePng(600, 300, (x, y) => (y === 150 && x >= 100 && x < 300 ? [0, 0, 0, 255] : [255, 255, 255, 255]))
const CUSTOMER = '김고객'

const suite = enabled ? describe : describe.skip

suite('sign-quote 통합 (로컬 스택)', () => {
  // 클라이언트는 건너뛰는 경우에도 본문이 실행되므로(describe.skip) beforeAll 안에서 만든다.
  let admin: ReturnType<typeof createClient>
  let owner: ReturnType<typeof createClient>
  let accessToken = ''
  let productId = ''
  let priceVersionId = ''
  let doc: PriceList

  // 사장 한 명을 가진 업체, 상품 한 개가 게시된 가격표를 준비한다.
  beforeAll(async () => {
    admin = createClient(URL_BASE, SECRET, { auth: { persistSession: false, autoRefreshToken: false } })
    owner = createClient(URL_BASE, PUBLISHABLE, { auth: { persistSession: false, autoRefreshToken: false } })

    const email = `edge-${randomUUID()}@example.test`
    const password = randomUUID()
    const slug = `edge-${randomUUID().slice(0, 8)}`

    const created = await admin.auth.admin.createUser({ email, password, email_confirm: true })
    if (created.error) throw created.error

    const tokenRes = await admin.rpc('tenant_create', { p_name: '엣지 시험 업체', p_slug: slug, p_owner_email: email })
    if (tokenRes.error) throw tokenRes.error
    const inviteToken = tokenRes.data as string

    const signIn = await owner.auth.signInWithPassword({ email, password })
    if (signIn.error) throw signIn.error
    accessToken = signIn.data.session?.access_token ?? ''

    const accepted = await owner.rpc('invite_accept', { p_token: inviteToken })
    if (accepted.error) throw accepted.error

    const product = await owner
      .from('products')
      .insert({ name: '문 1개', price: 1_000_000, cost: 600_000, leaves: 1 })
      .select('id')
      .single()
    if (product.error) throw product.error
    productId = product.data.id

    const published = await owner.rpc('price_list_publish')
    if (published.error) throw published.error

    const current = await owner.rpc('price_list_current')
    if (current.error) throw current.error
    const cur = current.data as { id: string; doc: PriceList }
    priceVersionId = cur.id
    doc = cur.doc
  }, 60_000)

  // 상담 한 건과 초안 견적안(문 1개)을 만든다. 합계는 서버와 같은 엔진으로 구한다.
  async function draftQuote(): Promise<{ quoteId: string; consultId: string; total: number }> {
    const consult = await owner
      .from('consults')
      .insert({ customer_name: CUSTOMER, customer_phone: '010-0000-0000', site_address: '서울시' })
      .select('id')
      .single()
    if (consult.error) throw consult.error

    const input: QuoteInput = {
      doors: [
        {
          label: '현관',
          productId,
          options: {},
          context: { widthMm: 900, heightMm: 2100, qty: {}, flags: [] },
        },
      ],
      areaId: null,
      custom: [],
      discountPct: 0,
    }
    const quote = await owner
      .from('quotes')
      .insert({ consult_id: consult.data.id, price_list_version_id: priceVersionId, input })
      .select('id')
      .single()
    if (quote.error) throw quote.error

    return { quoteId: quote.data.id, consultId: consult.data.id, total: priceQuote(doc, input).total }
  }

  async function callSign(body: unknown, token: string | null = accessToken): Promise<Response> {
    const headers: Record<string, string> = { 'content-type': 'application/json', apikey: PUBLISHABLE }
    if (token !== null) headers.authorization = `Bearer ${token}`
    return fetch(FUNCTION_URL, { method: 'POST', headers, body: JSON.stringify(body) })
  }

  // 화면이 보여 주는 것과 같은 미리보기의 지문을 만들어 보낸다
  async function signBody(quoteId: string, total: number) {
    const profile = await owner.from('tenant_profiles').select('name, owner_name, biz_no, address, phone, footer').maybeSingle()
    if (profile.error) throw profile.error
    const p = profile.data ?? { name: '', owner_name: '', biz_no: '', address: '', phone: '', footer: '' }
    const row = await owner.from('quotes').select('quote_no, input, price_list_version_id').eq('id', quoteId).single()
    if (row.error) throw row.error
    const version = await owner.from('price_list_versions').select('doc').eq('id', row.data.price_list_version_id).single()
    if (version.error) throw version.error
    const doc = version.data.doc as PriceList
    const input = row.data.input as QuoteInput
    const quoteDate = new Date(Date.now() + 9 * 3_600_000).toISOString().slice(0, 10)
    const html = renderQuoteDoc({
      quoteNo: row.data.quote_no,
      date: quoteDate,
      supplier: { name: p.name, owner: p.owner_name, bizNo: p.biz_no, address: p.address, phone: p.phone, footer: p.footer },
      customer: { name: CUSTOMER, phone: '010-0000-0000', address: '서울시' },
      input,
      result: priceQuote(doc, input),
      vatDisplay: doc.settings.vatDisplay,
    })
    return { quoteId, version: 1, total, signerName: CUSTOMER, signaturePng: SIGNATURE_PNG, agreed: true, docHash: await docDigest(html), quoteDate }
  }

  it('올바른 합계면 200과 서명 행을 만들고, 견적안을 signed로 바꾼다', async () => {
    const { quoteId, total } = await draftQuote()

    const res = await callSign(await signBody(quoteId, total))
    expect(res.status).toBe(200)
    const json = (await res.json()) as { signatureId: string }
    expect(typeof json.signatureId).toBe('string')

    const sigs = await admin.from('quote_signatures').select('id, doc_html').eq('quote_id', quoteId)
    if (sigs.error) throw sigs.error
    expect(sigs.data).toHaveLength(1)
    expect(sigs.data[0].doc_html).toContain(CUSTOMER)

    const quote = await admin.from('quotes').select('status').eq('id', quoteId).single()
    if (quote.error) throw quote.error
    expect(quote.data.status).toBe('signed')
  })

  it('같은 요청을 다시 보내면 409 conflict', async () => {
    const { quoteId, total } = await draftQuote()
    const first = await callSign(await signBody(quoteId, total))
    expect(first.status).toBe(200)

    const again = await callSign(await signBody(quoteId, total))
    expect(again.status).toBe(409)
    expect(await again.json()).toEqual({ code: 'conflict' })
  })

  it('합계가 다르면 409 amount_mismatch와 서버 합계를 돌려준다', async () => {
    const { quoteId, total } = await draftQuote()

    const res = await callSign(await signBody(quoteId, total + 1))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ code: 'amount_mismatch', serverTotal: total })
  })

  it('토큰이 없으면 401 unauthorized', async () => {
    const { quoteId, total } = await draftQuote()

    const res = await callSign(await signBody(quoteId, total), null)
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({ code: 'unauthorized' })
  })

  it('링크를 만들고 로그인 없이 조회한 뒤, 상담 고객 이름을 바꿔도 승인하면 옛 이름의 온라인 서명본이 남는다', async () => {
    const { quoteId, consultId, total } = await draftQuote()

    const created = await callSign({ action: 'approval_create', quoteId, version: 1, total })
    expect(created.status).toBe(200)
    const { token } = (await created.json()) as { token: string }
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/)

    // 조회: Authorization 없이. 고객 이름은 보이고 원가는 없다.
    const view = await callSign({ action: 'approval_view', token }, null)
    expect(view.status).toBe(200)
    const viewJson = (await view.json()) as { state: string; docHtml: string }
    expect(viewJson.state).toBe('pending')
    expect(viewJson.docHtml).toContain(CUSTOMER)
    expect(viewJson.docHtml).not.toContain('원가')

    // 상담 고객 이름을 바꾼다. 저장된 승인 문서에는 옛 이름이 남아야 한다.
    const renamed = await owner.from('consults').update({ customer_name: '변경된고객' }).eq('id', consultId)
    if (renamed.error) throw renamed.error

    const approved = await callSign({ action: 'approval_approve', token, signerName: CUSTOMER, signaturePng: SIGNATURE_PNG, agreed: true }, null)
    expect(approved.status).toBe(200)
    expect(await approved.json()).toEqual({ ok: true })

    const sigs = await admin.from('quote_signatures').select('doc_html, channel').eq('quote_id', quoteId)
    if (sigs.error) throw sigs.error
    expect(sigs.data).toHaveLength(1)
    expect(sigs.data[0].channel).toBe('online')
    expect(sigs.data[0].doc_html).toContain(CUSTOMER)
    expect(sigs.data[0].doc_html).not.toContain('변경된고객')
    expect(sigs.data[0].doc_html).toContain('온라인 승인')

    const quote = await admin.from('quotes').select('status').eq('id', quoteId).single()
    if (quote.error) throw quote.error
    expect(quote.data.status).toBe('signed')
  })

  it('링크로 수정을 요청하면 견적안은 revision_requested이고, 같은 링크의 승인은 409 conflict', async () => {
    const { quoteId, total } = await draftQuote()

    const created = await callSign({ action: 'approval_create', quoteId, version: 1, total })
    expect(created.status).toBe(200)
    const { token } = (await created.json()) as { token: string }

    const revised = await callSign({ action: 'approval_revise', token, note: '가격을 조금 낮춰 주세요' }, null)
    expect(revised.status).toBe(200)
    expect(await revised.json()).toEqual({ ok: true })

    const quote = await admin.from('quotes').select('status').eq('id', quoteId).single()
    if (quote.error) throw quote.error
    expect(quote.data.status).toBe('revision_requested')

    const approved = await callSign({ action: 'approval_approve', token, signerName: CUSTOMER, signaturePng: SIGNATURE_PNG, agreed: true }, null)
    expect(approved.status).toBe(409)
    expect(await approved.json()).toEqual({ code: 'conflict' })
  })
})
