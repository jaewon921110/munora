import { devices, expect, test } from '@playwright/test'
import { addMember, prepareOwner } from './support/api.ts'
import { drawSignature } from './support/signature.ts'
import { autoAsk, newConsult, newQuoteWithDoor, signIn } from './support/ui.ts'

const CUSTOMER = '정산고객'
const LOCKED = '마감한 달이라 바꿀 수 없습니다. 사장이 마감을 취소해야 합니다.'

// 서울 달력으로 지난달 마지막 날
function lastDayOfPreviousMonth(): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(Date.now())
  const [year = 0, month = 1] = today.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, 0)).toISOString().slice(0, 10)
}

test('사장은 지난달을 마감하면 그 달을 못 바꾸고, 취소하면 다시 바꾼다. 상담 역할에게는 정산이 없다', async ({ page, browser }) => {
  await autoAsk(page, () => true)

  const owner = await prepareOwner()
  const counselor = await addMember(owner, 'counselor', 'E2E 상담')
  const day = lastDayOfPreviousMonth()
  const month = day.slice(0, 7)
  const name = `${Number(day.slice(5, 7))}월`

  // 1. 상담 → 견적 → 서명
  await signIn(page, owner)
  const consultId = await newConsult(page, CUSTOMER)
  await newQuoteWithDoor(page, owner)
  await page.getByRole('button', { name: '지금 서명받기', exact: true }).click()
  await page.getByLabel('서명자 이름', { exact: true }).fill(CUSTOMER)
  await drawSignature(page)
  await page.getByLabel('위 견적 내용과 합계에 동의합니다.').check()
  await page.getByRole('button', { name: '서명 완료', exact: true }).click()
  await page.waitForURL(/\/signed$/)

  // 2. 지난달 마지막 날의 매입과 시공 완료
  const vendorId = crypto.randomUUID()
  await owner.rpc('vendor_save', {
    p_id: vendorId, p_version: null, p_name: 'E2E 자재', p_kind: 'supplier', p_memo: '', p_active: true,
  })
  await owner.rpc('ledger_add', {
    p_id: crypto.randomUUID(), p_vendor: vendorId, p_date: day, p_kind: 'purchase', p_amount: 1_000_000, p_memo: '',
  })
  const scheduleId = await owner.rpc('schedule_save', {
    p_id: null, p_version: null, p_consult: consultId, p_kind: 'install', p_on: day, p_at: null, p_memo: '', p_crew: [owner.userId],
  })
  await owner.rpc('schedule_done', { p_id: scheduleId, p_version: 1 })

  // 3. 홈의 알림을 눌러 정산으로
  await page.goto('/')
  const todo = page.getByRole('region', { name: '챙겨 주세요', exact: true })
  await todo.getByRole('link', { name: `${name} 정산을 마감해 주세요` }).click()
  await page.waitForURL(`**/settlement?month=${month}`)
  const totals = page.getByRole('region', { name: '합계', exact: true })
  await expect(totals).toContainText('1건')
  await expect(totals).toContainText('1,000,000원')
  await expect(page.getByRole('region', { name: '시공 완료 상담', exact: true })).toContainText(CUSTOMER)

  // 4. 마감
  await page.getByRole('button', { name: `${name} 정산 마감`, exact: true }).click()
  await expect(page.getByText(/^마감했습니다 ·/)).toBeVisible()

  // 5. 원장의 그 줄에는 취소가 없고, 완료 취소는 거절된다
  const book = page.getByRole('region', { name: '원장', exact: true })
  const voidButton = book.getByRole('button', { name: `${day} 매입 1,000,000원 취소`, exact: true })
  await page.goto(`/vendors/${vendorId}`)
  await expect(book.getByText('마감', { exact: true })).toBeVisible()
  await expect(voidButton).toHaveCount(0)
  await page.goto(`/consults/${consultId}`)
  await page.getByRole('region', { name: '일정', exact: true }).getByRole('button', { name: '완료 취소', exact: true }).click()
  await expect(page.getByText(LOCKED, { exact: true })).toBeVisible()

  // 6. CSV
  await page.goto(`/settlement?month=${month}`)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'CSV 받기', exact: true }).click(),
  ])
  expect(download.suggestedFilename()).toBe(`정산-${month}.csv`)

  // 7. 마감 취소 → 원장의 취소 버튼이 돌아온다
  await page.getByRole('button', { name: '마감 취소', exact: true }).click()
  await expect(page.getByText('마감을 취소했습니다.', { exact: true })).toBeVisible()
  await page.goto(`/vendors/${vendorId}`)
  await expect(voidButton).toBeVisible()

  // 8. 상담 역할(휴대폰 폭): 메뉴가 없고 주소로 가도 홈이다
  const context = await browser.newContext({
    ...devices['Desktop Chrome'],
    viewport: { width: 390, height: 844 },
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
  })
  const other = await context.newPage()
  await signIn(other, counselor)
  await expect(other.getByRole('link', { name: '고객', exact: true })).toBeVisible()
  await other.getByRole('link', { name: '더보기', exact: true }).click()
  await expect(other.getByRole('heading', { level: 1, name: '더보기' })).toBeVisible()
  await expect(other.getByRole('link', { name: '정산', exact: true })).toHaveCount(0)
  await other.goto('/settlement')
  await other.waitForURL((url) => url.pathname === '/')
  await context.close()
})
