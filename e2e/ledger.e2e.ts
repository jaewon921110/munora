import { devices, expect, test } from '@playwright/test'
import { addMember, prepareOwner } from './support/api.ts'
import { autoAsk, signIn } from './support/ui.ts'

const VENDOR = 'E2E 자재'

test('사장은 거래처 원장을 쓰고 취소하며, 상담 역할에게는 거래처가 없다', async ({ page, browser }) => {
  const asked: string[] = []
  await autoAsk(page, (message) => {
    asked.push(message)
    return !message.startsWith('입력한 내용') // 창을 닫을지 물으면 남는다
  })

  const owner = await prepareOwner()
  const counselor = await addMember(owner, 'counselor', 'E2E 상담')

  // 1. 사장: 홈 → 거래처 → 추가하면 원장이 열린다
  await signIn(page, owner)
  await page.getByRole('link', { name: '더보기', exact: true }).click()
  await page.getByRole('link', { name: '거래처', exact: true }).click()
  await page.getByRole('button', { name: '거래처 추가', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('이름', { exact: true }).fill(VENDOR)
  // 브라우저 뒤로 가기는 화면을 옮기지 않고 창부터 닫는다. 입력한 내용이 있으면 묻는다.
  await page.goBack()
  await expect.poll(() => asked).toEqual(['입력한 내용이 사라집니다. 닫을까요?'])
  await expect(page).toHaveURL(/\/vendors$/)
  await expect(dialog.getByLabel('이름', { exact: true })).toHaveValue(VENDOR)
  // "-" 앞의 Delete는 뒤의 숫자를 지우고, 고른 범위의 Delete는 고른 것만 지운다
  const bizNo = dialog.getByLabel('사업자등록번호')
  await bizNo.fill('1234567891')
  await bizNo.evaluate((el: HTMLInputElement) => el.setSelectionRange(3, 3))
  await bizNo.press('Delete')
  await expect(bizNo).toHaveValue('123-56-7891')
  await bizNo.fill('1234567891')
  await bizNo.evaluate((el: HTMLInputElement) => el.setSelectionRange(6, 8))
  await bizNo.press('Delete')
  await expect(bizNo).toHaveValue('123-45-7891')
  await bizNo.fill('')
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: VENDOR, exact: true })).toBeVisible()

  // 목록의 줄에는 '잔액 없음'
  await page.getByRole('link', { name: '더보기', exact: true }).click()
  await page.getByRole('link', { name: '거래처', exact: true }).click()
  const line = page.getByRole('link', { name: new RegExp(VENDOR) })
  await expect(line).toContainText('잔액 없음')
  await line.click()

  // 2. 매입 1,000,000 − 지급 400,000
  const form = page.getByRole('form', { name: '기록 추가', exact: true })
  const book = page.getByRole('region', { name: '원장', exact: true })
  const balance = page.getByRole('region', { name: '잔액', exact: true })
  const add = async (kind: '매입' | '지급', amount: string, shown: string) => {
    await form.getByLabel('종류', { exact: true }).selectOption({ label: kind })
    await form.getByLabel('금액(부가세 포함)', { exact: true }).fill(amount)
    await form.getByRole('button', { name: '추가', exact: true }).click()
    await expect(book).toContainText(shown)
  }
  await add('매입', '1,000,000', '1,000,000원')
  await add('지급', '400000', '400,000원')
  await expect(balance).toContainText('보낼 돈 600,000원')

  // 3. 매입을 취소하면 줄은 남고 잔액에서 빠진다
  await book.getByRole('button', { name: /매입 1,000,000원 취소$/ }).click()
  await expect(balance).toContainText('보낼 돈 -400,000원 (더 지급함)')
  await expect(book).toContainText('(취소됨)')

  // 4. 사용 중지
  await page.getByRole('button', { name: '수정', exact: true }).click()
  await dialog.getByRole('checkbox', { name: '사용 중' }).uncheck()
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByText('사용 중지된 거래처입니다.', { exact: true })).toBeVisible()
  await expect(form).toHaveCount(0)

  // 5. 상담 역할(휴대폰 폭): 메뉴가 없고 주소로 가도 홈이다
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
  await expect(other.getByRole('link', { name: '거래처', exact: true })).toHaveCount(0)
  await other.goto('/vendors')
  await other.waitForURL((url) => url.pathname === '/')
  await context.close()
})
