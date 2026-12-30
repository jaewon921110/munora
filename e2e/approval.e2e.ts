import { devices, expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { prepareOwner, type Owner } from './support/api.ts'
import { signWithKeyboard } from './support/signature.ts'
import { addDoor } from './support/ui.ts'

const CUSTOMER = '김고객'
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
// 승인 링크: /approve#<토큰 43자>. 값은 기록하지 않고 형식만 검사한다.
const LINK_RE = /\/approve#[A-Za-z0-9_-]{43}$/
const REVISION_NOTE = '문 색을 바꿔 주세요.'
// 이 시험의 trace는 끈다. 승인 링크 토큰이 화면 입력값에 있어서, 실패 보고서(CI 업로드)에 남지 않게 한다.
test.use({ trace: 'off' })

// 직원 로그인
async function signIn(page: Page, owner: Owner): Promise<void> {
  await page.goto('/login')
  await page.getByLabel('이메일').fill(owner.email)
  await page.getByLabel('비밀번호').fill(owner.password)
  await page.getByRole('button', { name: '로그인', exact: true }).click()
  await page.waitForURL((url) => url.pathname === '/')
}

// 상담 한 건과 문 1개짜리 견적안을 만든다. 견적 화면에 머문다.
async function createQuote(page: Page): Promise<{ consultId: string; quoteId: string }> {
  await page.goto('/consults')
  await page.getByRole('button', { name: '새 상담', exact: true }).click()
  await page.getByLabel('고객 이름').fill(CUSTOMER)
  await page.getByLabel('연락처').fill('010-0000-0000')
  await page.getByRole('button', { name: '만들기', exact: true }).click()
  await page.waitForURL(new RegExp(`/consults/${UUID}$`))
  const consultId = new URL(page.url()).pathname.split('/')[2]

  await page.getByRole('button', { name: '새 견적안', exact: true }).click()
  await page.waitForURL(new RegExp(`/quotes/${UUID}$`))
  const quoteId = new URL(page.url()).pathname.split('/')[2]

  await addDoor(page)
  await page.getByLabel('폭', { exact: true }).fill('900')
  await page.getByLabel('높이', { exact: true }).fill('2100')
  await page.getByLabel('출장 지역', { exact: true }).selectOption({ label: 'E2E 출장 지역 (30,000원)' })
  return { consultId, quoteId }
}

// 승인 링크를 만들고 화면의 링크 칸에서 읽는다(값은 출력하지 않는다)
async function createLink(page: Page): Promise<string> {
  const create = page.getByRole('button', { name: '링크로 보내기', exact: true })
  await expect(create).toBeEnabled()
  await create.click()
  const input = page.getByLabel('승인 링크', { exact: true })
  await expect(input).toBeVisible()
  const link = await input.inputValue()
  expect(LINK_RE.test(link)).toBe(true)
  return link
}

// 고객 화면: 새 context(직원 세션이 없다). 고객 호출의 Authorization 머리글을 기록한다.
async function openCustomer(browser: Browser, link: string): Promise<{ context: BrowserContext; page: Page; bearers: (string | undefined)[] }> {
  const context = await browser.newContext({ ...devices['Desktop Chrome'], locale: 'ko-KR', timezoneId: 'Asia/Seoul' })
  const page = await context.newPage()
  const bearers: (string | undefined)[] = []
  page.on('request', (req) => {
    if (req.url().includes('/functions/v1/sign-quote')) bearers.push(req.headers()['authorization'])
  })
  await page.goto(link)
  return { context, page, bearers }
}

// 고객 호출은 사용자 JWT가 아니어야 한다(없거나 공개 키 그대로). 값 자체는 기록하지 않는다.
function expectNoUserToken(bearers: (string | undefined)[]): void {
  const publishable = process.env.E2E_PUBLISHABLE_KEY ?? ''
  expect(bearers.length).toBeGreaterThan(0)
  expect(bearers.every((b) => b === undefined || b === `Bearer ${publishable}`)).toBe(true)
}

test('승인: 링크 → 새 context에서 승인 → 직원 배지·서명본에 온라인 승인', async ({ page, browser }) => {
  // 확인 창이 뜨면 시험을 실패시킨다. 창은 닫고 기록만 남긴다.
  const dialogs: string[] = []
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message())
    void dialog.dismiss()
  })

  const owner = await prepareOwner()
  await signIn(page, owner)
  const { quoteId } = await createQuote(page)
  const link = await createLink(page)
  await expect(page.getByText(/승인 대기 · .*까지/)).toBeVisible()

  // 직원 상담 목록: 승인 요청 읽기(사용자 로그인 상태에서 임베드 조회). 배지가 없으면 승인 요청 읽기가 실패한 것이다.
  // 배지는 목록 줄과 카드에 같이 그려지므로 화면에 보이는 것만 센다.
  await page.goto('/consults')
  await expect(page.locator('.approval-badge:visible', { hasText: '승인 대기' })).toHaveCount(1)

  // 고객: 새 context에서 링크를 열고 승인한다
  const customer = await openCustomer(browser, link)
  const cpage = customer.page
  await expect(cpage.getByRole('heading', { name: '견적 승인' })).toBeVisible()
  await expect(cpage.getByTitle('승인할 견적 문서')).toBeVisible()
  // 원가는 문서 안(iframe)에도 없어야 한다. 합계 줄이 있는지 먼저 봐서 빈 문서를 통과시키지 않는다
  const doc = cpage.getByTitle('승인할 견적 문서').contentFrame()
  await expect(doc.locator('tr.sum', { hasText: '합계' })).toBeVisible()
  await expect(doc.locator('body')).not.toContainText('원가')
  await expect(cpage.locator('body')).not.toContainText('원가')
  await cpage.getByLabel('서명자 이름', { exact: true }).fill(CUSTOMER)
  // 고객 승인은 키보드만으로 서명한다
  await signWithKeyboard(cpage)
  await cpage.getByLabel('위 견적 내용에 동의합니다.', { exact: true }).check()
  await cpage.getByRole('button', { name: '좋아요, 서명할게요', exact: true }).click()
  await expect(cpage.getByText('승인이 접수되었습니다. 감사합니다.', { exact: true })).toBeVisible()

  // 같은 링크를 새 탭에서 다시 열면 이미 승인된 상태다(같은 주소로 이동하면 해시만 바뀌어 화면이 새로 읽히지 않는다)
  const reopened = await customer.context.newPage()
  await reopened.goto(link)
  await expect(reopened.getByText('이미 승인이 완료된 견적서입니다. 감사합니다.', { exact: true })).toBeVisible()
  await expect(reopened.locator('body')).not.toContainText('원가')
  // 승인 뒤 30일 동안 서명본이 보인다. 서명자 이름이 있는지 먼저 봐서 빈 문서를 통과시키지 않는다
  const copy = reopened.getByTitle('승인한 견적 문서').contentFrame()
  await expect(copy.locator('body')).toContainText(CUSTOMER)
  await expect(copy.locator('body')).not.toContainText('원가')
  expectNoUserToken(customer.bearers)
  await customer.context.close()

  // 서버 상태: 승인 한 행, 견적 signed (사장 권한으로 읽는다)
  const approvals = (await owner.get(`/rest/v1/quote_approvals?quote_id=eq.${quoteId}&select=status`)) as { status: string }[]
  expect(approvals.map((a) => a.status)).toEqual(['approved'])
  const quotes = (await owner.get(`/rest/v1/quotes?id=eq.${quoteId}&select=status`)) as { status: string }[]
  expect(quotes[0].status).toBe('signed')

  // 직원 서명본 화면: 온라인 승인 표시(화면 글과 문서 안 줄 둘 다)
  await page.goto(`/quotes/${quoteId}/signed`)
  await expect(page.getByText('온라인 승인', { exact: true })).toBeVisible()
  await expect(page.getByTitle('서명본 문서').contentFrame().locator('body')).toContainText('온라인 승인')

  expect(dialogs).toEqual([])
})

test('수정 요청: 고객 요청 → 직원 배지·상담 메시지 → 수정 시작 → 링크 다시 만들기', async ({ page, browser }) => {
  const dialogs: string[] = []
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message())
    void dialog.dismiss()
  })

  const owner = await prepareOwner()
  await signIn(page, owner)
  const { consultId, quoteId } = await createQuote(page)
  const first = await createLink(page)

  // 고객: 수정 요청 보내기
  const customer = await openCustomer(browser, first)
  const cpage = customer.page
  await cpage.getByRole('button', { name: '고치고 싶은 점이 있어요', exact: true }).click()
  await cpage.getByLabel('수정 요청 내용', { exact: true }).fill(REVISION_NOTE)
  await cpage.getByRole('button', { name: '수정 요청 보내기', exact: true }).click()
  await expect(cpage.getByText('수정 요청이 접수되었습니다. 담당자가 확인 후 새 견적서를 보내 드립니다.', { exact: true })).toBeVisible()
  await expect(cpage.locator('body')).not.toContainText('원가')
  expectNoUserToken(customer.bearers)
  await customer.context.close()

  // 직원 상담 목록: 수정 요청 배지
  await page.goto('/consults')
  await expect(page.locator('.approval-badge:visible', { hasText: '수정 요청' })).toHaveCount(1)

  // 직원 상담 화면: 고객 메시지
  await page.goto(`/consults/${consultId}`)
  await expect(page.locator('.revision-note')).toContainText(`고객 수정 요청: ${REVISION_NOTE}`)

  // 견적 화면: 수정 시작 → 다시 승인 링크를 만들 수 있다
  await page.goto(`/quotes/${quoteId}`)
  await page.getByRole('button', { name: '수정 시작', exact: true }).click()
  await expect(page.getByText('승인 요청을 취소했습니다.', { exact: true })).toBeVisible()
  const second = await createLink(page)
  expect(second !== first).toBe(true)

  expect(dialogs).toEqual([])
})
