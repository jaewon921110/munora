import { devices, expect, test } from '@playwright/test'
import { addMember, prepareOwner } from './support/api.ts'
import { drawSignature } from './support/signature.ts'
import { newConsult, newQuoteWithDoor, signIn } from './support/ui.ts'

const CUSTOMER = '일정고객'
const CREW_NAME = 'E2E 시공'

test('일정을 잡아 시공팀에 배정하면 시공팀은 금액 없이 보고, 사장이 완료한다', async ({ page, browser }) => {
  // 시공 완료 확인 창은 받아들이고, 뜬 창은 모두 기록한다
  const dialogs: string[] = []
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message())
    void dialog.accept()
  })

  const owner = await prepareOwner()
  const crew = await addMember(owner, 'staff', CREW_NAME)

  // 1. 사장: 상담 → 견적 → 서명
  await signIn(page, owner)
  const consultId = await newConsult(page, CUSTOMER)
  await newQuoteWithDoor(page, owner)
  await page.getByRole('button', { name: '지금 서명받기', exact: true }).click()
  await page.getByLabel('서명자 이름', { exact: true }).fill(CUSTOMER)
  await drawSignature(page)
  await page.getByLabel('위 견적 내용과 합계에 동의합니다.').check()
  await page.getByRole('button', { name: '서명 완료', exact: true }).click()
  await page.waitForURL(/\/signed$/)

  // 2. 상담에서 오늘 시공 일정을 잡고 시공팀을 배정한다
  await page.goto(`/consults/${consultId}`)
  const section = page.getByRole('region', { name: '일정', exact: true })
  await section.getByRole('button', { name: '일정 추가', exact: true }).click()
  await section.getByLabel('종류').selectOption('install')
  await section.getByRole('checkbox', { name: CREW_NAME }).check()
  await section.getByRole('button', { name: '저장', exact: true }).click()
  await expect(section.getByText('일정을 저장했습니다.', { exact: true })).toBeVisible()

  // 3. 시공팀(휴대폰 폭): 고객과 문 크기는 보이고 금액은 없다
  const context = await browser.newContext({
    ...devices['Desktop Chrome'],
    viewport: { width: 390, height: 844 },
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
  })
  const crewPage = await context.newPage()
  await signIn(crewPage, crew)
  await crewPage.goto('/schedule')
  const main = crewPage.getByRole('main')
  await expect(main).toContainText(CUSTOMER)
  await expect(main).toContainText('900×2100')
  await expect(main).not.toContainText(/[\d,]+원/)
  await expect(crewPage.getByLabel('담당자')).toHaveCount(0)
  expect(await crew.get('/rest/v1/quotes?select=id')).toEqual([])
  await context.close()

  // 4. 사장: 시공 완료 → 상담이 시공 완료가 되고 새 견적안을 만들 수 없다
  await section.getByRole('button', { name: '시공 완료', exact: true }).click()
  await expect(section.getByText('완료했습니다.', { exact: true })).toBeVisible()
  await expect(page.getByRole('definition').filter({ hasText: '시공 완료' })).toBeVisible()
  await expect(page.getByRole('button', { name: '새 견적안', exact: true })).toHaveCount(0)
  await expect(page.getByText('시공 완료를 취소해야 만들 수 있습니다.', { exact: true })).toBeVisible()

  expect(dialogs).toEqual(['시공 완료할까요? 상담의 견적은 고칠 수 없게 됩니다.'])
})
