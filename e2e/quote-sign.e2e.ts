import { expect, test } from '@playwright/test'
import { priceQuote, type PriceList, type QuoteInput } from '../packages/pricing/src/index.ts'
import { prepareOwner } from './support/api.ts'
import { drawSignature } from './support/signature.ts'
import { addDoor, autoAsk } from './support/ui.ts'

const CUSTOMER = '김고객'
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

test('로그인 → 상담 → 문 2개 견적(프로모션·출장비) → 서명 → 서명본', async ({ page }) => {
  // 확인 창(이탈 확인 등)이 뜨면 시험을 실패시킨다. 창은 닫고 기록만 남긴다.
  const dialogs: string[] = []
  let leave = false
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message())
    void (leave ? dialog.accept() : dialog.dismiss())
  })
  await autoAsk(page, (message) => {
    dialogs.push(message)
    return leave
  })

  const owner = await prepareOwner()
  // 실측 추가금: 가로 850mm를 넘으면 100mm마다. 첫 문(900)에만 붙고 둘째 문(800)에는 안 붙는다
  await owner.patch(`/rest/v1/products?id=eq.${owner.productId}`, { width_base_mm: 850, width_step_price: 10_000 })
  await owner.rpc('price_list_publish')
  const priceList = (await owner.rpc('price_list_current')) as { doc: PriceList }

  // 1. 로그인 (로그인 요청이 로컬 스택으로 가는지도 함께 확인한다)
  // E2E 서버도 배포와 같은 CSP를 보낸다
  const first = await page.goto('/login')
  expect(first?.headers()['content-security-policy']).toContain("default-src 'self'")
  const authResponse = page.waitForResponse((res) => res.url().includes('/auth/v1/token'))
  await page.getByLabel('이메일').fill(owner.email)
  await page.getByLabel('비밀번호').fill(owner.password)
  await page.getByRole('button', { name: '로그인', exact: true }).click()
  const auth = await authResponse
  expect(auth.url().startsWith(process.env.E2E_SUPABASE_URL ?? '')).toBe(true)
  expect(auth.status()).toBe(200)
  await page.waitForURL((url) => url.pathname === '/')

  // 2. 상담 만들기
  await page.goto('/consults')
  await page.getByRole('button', { name: '새 상담', exact: true }).click()
  await page.getByLabel('고객 이름').fill(CUSTOMER)
  await page.getByLabel('연락처').fill('010-0000-0000')
  await page.getByRole('button', { name: '만들기', exact: true }).click()
  await page.waitForURL(new RegExp(`/consults/${UUID}$`))

  // 3. 견적안 만들기
  await page.getByRole('button', { name: '새 견적안', exact: true }).click()
  await page.waitForURL(new RegExp(`/quotes/${UUID}$`))
  const quoteId = new URL(page.url()).pathname.split('/')[2]

  // 4. 문 2개: 첫 문을 채운 뒤 두 번째 문을 추가한다(펼친 문만 편집 칸이 보인다)
  await addDoor(page)
  await page.getByLabel('가로 실측', { exact: true }).fill('900')
  await page.getByLabel('세로 실측', { exact: true }).fill('2100')

  await addDoor(page)
  await page.getByLabel('가로 실측', { exact: true }).fill('800')
  await page.getByLabel('세로 실측', { exact: true }).fill('2000')

  // 5. 출장 지역 고르기
  // 옵션 글자는 "이름 (요금원)"이다
  await page.getByLabel('출장 지역', { exact: true }).selectOption({ label: 'E2E 출장 지역 (30,000원)' })

  // 6. 서명 받기 (입력이 모두 저장되면 켜진다)
  const signButton = page.getByRole('button', { name: '지금 서명받기', exact: true })
  await expect(signButton).toBeEnabled()
  await signButton.click()

  // 7. 서명: 이름, 획, 동의, 제출
  await page.waitForURL(new RegExp(`/quotes/${quoteId}/sign$`))
  await page.getByLabel('서명자 이름').fill(CUSTOMER)
  await drawSignature(page)
  const agree = page.getByLabel('위 견적 내용과 합계에 동의합니다.')
  const submit = page.getByRole('button', { name: '서명 완료', exact: true })
  await agree.check()

  // 7-1. 그 사이 업체 정보가 바뀌면 서버가 문서 지문 대조로 거절하고, 동의를 푼다
  await owner.patch('/rest/v1/tenant_profiles?phone=eq.02-000-0000', { phone: '02-111-1111' })
  await submit.click()
  const reload = page.getByRole('button', { name: '새로 불러오기', exact: true })
  await expect(reload).toBeVisible()
  await expect(agree).not.toBeChecked()

  // 7-2. 업체 정보를 다시 읽지 못하면 옛 문서로 서명받지 않고 다시 불러오게 한다
  let release = (): void => undefined
  const held = new Promise<void>((resolve) => (release = resolve))
  let reads = 0
  await page.route('**/rest/v1/tenant_profiles*', async (route) => {
    reads += 1
    if (reads === 1) return route.fulfill({ status: 400, json: { message: 'boom' } })
    await held
    await route.continue()
  })
  // '계속 잠겨 있다'는 견적 다시 읽기가 끝난 뒤에 봐야 한다. 그동안은 다른 이유로도 잠겨 있다.
  const settle = () => page.waitForTimeout(1_000)
  await reload.click()
  await expect(reload).toBeVisible()
  await settle()
  await expect(agree).toBeDisabled()

  // 업체 정보를 다시 읽는 동안에도, 새 문서가 화면에 뜨기 전에도 서명·동의를 받지 않는다
  await page.evaluate(() => {
    const w = window as unknown as { holdFrame: boolean }
    w.holdFrame = true
    // 문서 틀의 load를 붙잡아 '아직 뜨지 않은 문서'를 만든다
    document.addEventListener('load', (e) => {
      if (w.holdFrame && e.target instanceof HTMLIFrameElement) e.stopImmediatePropagation()
    }, true)
  })
  await reload.click()
  await expect(agree).toBeDisabled()
  const frameElement = page.locator('iframe.doc-frame')
  release()
  await expect(frameElement).toHaveAttribute('srcdoc', /02-111-1111/)
  await settle()
  await expect(agree).toBeDisabled()
  // 빈 첫 문서의 load는 견적 문서가 뜬 것이 아니다
  await page.evaluate(() => {
    ;(window as unknown as { holdFrame: boolean }).holdFrame = false
    const frame = document.querySelector('iframe.doc-frame') as HTMLIFrameElement
    const blank = document.implementation.createHTMLDocument()
    Object.defineProperty(frame, 'contentDocument', { configurable: true, get: () => blank })
    frame.dispatchEvent(new Event('load'))
    Reflect.deleteProperty(frame, 'contentDocument')
  })
  await settle()
  await expect(agree).toBeDisabled()
  // 틀의 load가 끝내 안 오면 5초 뒤에 다시 띄우는 단추가 나온다
  const reframe = page.getByRole('button', { name: '문서 다시 띄우기', exact: true })
  await expect(reframe).toBeHidden()
  await expect(reframe).toBeVisible({ timeout: 10_000 })
  await page.evaluate(() => {
    ;(window as unknown as { holdFrame: boolean }).holdFrame = false
  })
  await reframe.click()
  await expect(agree).toBeEnabled()
  await expect(reframe).toHaveCount(0)
  await agree.check()
  // 거절된 서명의 획은 남지 않는다
  await expect(submit).toBeDisabled()

  // 7-3. 새 문서를 보고 다시 서명하면 받는다
  await drawSignature(page)
  // 문서 지문을 계산하는 동안 화면을 떠나면 서명을 보내지 않는다
  let sent = 0
  await page.route('**/functions/v1/sign-quote', (route) => {
    sent += 1
    return route.abort()
  })
  await page.evaluate(() => {
    const real = crypto.subtle.digest.bind(crypto.subtle)
    const w = window as unknown as { releaseDigest: () => void }
    crypto.subtle.digest = (...args) => {
      crypto.subtle.digest = real
      return new Promise<void>((resolve) => (w.releaseDigest = resolve)).then(() => real(...args))
    }
  })
  await submit.click()
  leave = true
  await page.getByRole('link', { name: '견적으로 돌아가기', exact: true }).first().click()
  await page.waitForURL(new RegExp(`/quotes/${quoteId}\\?customer=1$`))
  await page.evaluate(() => (window as unknown as { releaseDigest: () => void }).releaseDigest())
  await settle()
  expect(sent).toBe(0)
  await page.unroute('**/functions/v1/sign-quote')
  await signButton.click()
  await page.getByLabel('서명자 이름').fill(CUSTOMER)
  await drawSignature(page)
  await agree.check()
  // 문서 지문 계산이 한 번 실패해도 화면이 잠긴 채 남지 않는다
  await page.evaluate(() => {
    const real = crypto.subtle.digest.bind(crypto.subtle)
    crypto.subtle.digest = () => {
      crypto.subtle.digest = real
      return Promise.reject(new Error('boom'))
    }
  })
  await submit.click()
  await page.getByRole('button', { name: '다시 시도', exact: true }).click()

  // 8. 서명본 화면: 합계는 엔진으로 구한 값과 같아야 한다
  await page.waitForURL(new RegExp(`/quotes/${quoteId}/signed$`))
  const input: QuoteInput = {
    doors: [
      { label: '문 1', productId: owner.productId, options: {}, context: { widthMm: 900, heightMm: 2100, qty: {}, flags: [] } },
      { label: '문 2', productId: owner.productId, options: {}, context: { widthMm: 800, heightMm: 2000, qty: {}, flags: [] } },
    ],
    areaId: owner.areaId,
    custom: [],
    discountPct: 0,
  }
  const expectedTotal = priceQuote(priceList.doc, input).total
  const frame = page.getByTitle('서명본 문서').contentFrame()
  // 합계 줄의 금액 칸 전체를 정확히 비교한다(부분 일치는 150,000원이 1,150,000원에 맞아 쓰지 않는다)
  const totalCell = frame.locator('tr.sum', { hasText: '합계' }).locator('td.num')
  await expect(totalCell).toHaveText(`${expectedTotal.toLocaleString('ko-KR')}원`)
  await expect(frame.locator('body')).toContainText(CUSTOMER)
  await expect(frame.getByText('가로 추가 (기본 850mm, 실측 900mm)')).toHaveCount(1)
  // '…원' 뒤에 '가로 추가' 줄이 이어 읽히는 것은 원가가 아니다
  await expect(frame.locator('body')).not.toContainText(/원가(?!로 추가)/)

  // 9. 서버 상태: 서명 한 행, 견적 상태 signed (사장 권한으로 읽는다)
  const signatures = (await owner.get(`/rest/v1/quote_signatures?quote_id=eq.${quoteId}&select=id,doc_html`)) as { doc_html: string }[]
  expect(signatures).toHaveLength(1)
  expect(signatures[0].doc_html).toContain(CUSTOMER)
  const quotes = (await owner.get(`/rest/v1/quotes?id=eq.${quoteId}&select=status`)) as { status: string }[]
  expect(quotes[0].status).toBe('signed')

  expect(dialogs).toEqual(['이 화면을 나가면 그린 서명이 사라집니다. 나갈까요?'])
})
