import { expect, test, type Page } from '@playwright/test'
import { priceQuote, type PriceList, type QuoteInput } from '../packages/pricing/src/index.ts'
import { prepareOwner } from './support/api.ts'

const CUSTOMER = '김고객'
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

// 획 세 개를 서명 칸 안에 그린다(칸 크기의 비율로 좌표를 잡는다)
async function drawSignature(page: Page): Promise<void> {
  const pad = page.getByRole('img', { name: '서명 칸' })
  await expect(pad).toBeVisible()
  const box = await pad.boundingBox()
  if (box === null) throw new Error('서명 칸의 위치를 알 수 없다')
  for (const ratio of [0.3, 0.5, 0.7]) {
    const y = box.y + box.height * ratio
    await page.mouse.move(box.x + box.width * 0.2, y)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.8, y, { steps: 12 })
    await page.mouse.up()
  }
}

test('로그인 → 상담 → 문 2개 견적(프로모션·출장비) → 서명 → 서명본', async ({ page }) => {
  // 확인 창(이탈 확인 등)이 뜨면 시험을 실패시킨다. 창은 닫고 기록만 남긴다.
  const dialogs: string[] = []
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message())
    void dialog.dismiss()
  })

  const owner = await prepareOwner()
  const priceList = (await owner.rpc('price_list_current')) as { doc: PriceList }

  // 1. 로그인 (로그인 요청이 로컬 스택으로 가는지도 함께 확인한다)
  await page.goto('/login')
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
  // 상품 고르기 목록의 항목은 "이름 가격원"이다(문 카드의 상품 버튼은 이름만 가진다)
  const productItem = /^E2E 시험 문 [\d,]+원$/
  await page.getByRole('button', { name: '문 추가', exact: true }).click()
  await page.getByRole('button', { name: productItem }).click()
  await page.getByLabel('폭', { exact: true }).fill('900')
  await page.getByLabel('높이', { exact: true }).fill('2100')

  await page.getByRole('button', { name: '문 추가', exact: true }).click()
  await page.getByRole('button', { name: productItem }).click()
  await page.getByLabel('폭', { exact: true }).fill('800')
  await page.getByLabel('높이', { exact: true }).fill('2000')

  // 5. 출장 지역 고르기
  // 옵션 글자는 "이름 (요금원)"이다
  await page.getByLabel('출장 지역', { exact: true }).selectOption({ label: 'E2E 출장 지역 (30,000원)' })

  // 6. 서명 받기 (입력이 모두 저장되면 켜진다)
  const signButton = page.getByRole('button', { name: '서명 받기', exact: true })
  await expect(signButton).toBeEnabled()
  await signButton.click()

  // 7. 서명: 이름, 획, 동의, 제출
  await page.waitForURL(new RegExp(`/quotes/${quoteId}/sign$`))
  await page.getByLabel('서명자 이름').fill(CUSTOMER)
  await drawSignature(page)
  await page.getByLabel('위 견적 내용과 합계에 동의합니다.').check()
  await page.getByRole('button', { name: '서명 완료', exact: true }).click()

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
  await expect(frame.locator('body')).not.toContainText('원가')

  // 9. 서버 상태: 서명 한 행, 견적 상태 signed (사장 권한으로 읽는다)
  const signatures = (await owner.get(`/rest/v1/quote_signatures?quote_id=eq.${quoteId}&select=id,doc_html`)) as { doc_html: string }[]
  expect(signatures).toHaveLength(1)
  expect(signatures[0].doc_html).toContain(CUSTOMER)
  const quotes = (await owner.get(`/rest/v1/quotes?id=eq.${quoteId}&select=status`)) as { status: string }[]
  expect(quotes[0].status).toBe('signed')

  expect(dialogs).toEqual([])
})
