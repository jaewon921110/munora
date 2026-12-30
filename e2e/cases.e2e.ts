// 시공 사례: 완료하고 사진이 있는 상담이 자동으로 모이고, 일괄 내려받기와 AS 이력이 된다
import { expect, test } from '@playwright/test'
import { prepareOwner } from './support/api.ts'
import { drawSignature } from './support/signature.ts'
import { newConsult, newQuoteWithDoor, signIn } from './support/ui.ts'

const CUSTOMER = '사례고객'
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
  'base64',
)

test('완료한 상담의 사진이 시공 사례에 뜨고, 폴더로 내려받고, AS를 남긴다', async ({ page }) => {
  page.on('dialog', (dialog) => void dialog.accept())
  const owner = await prepareOwner()
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(new Date())

  await signIn(page, owner)
  const consultId = await newConsult(page, CUSTOMER)
  await page.getByRole('button', { name: '수정', exact: true }).first().click()
  await page.getByLabel(/주소/).fill('서울 마포구 공덕동 1-2 행복아파트 101동 1002호')
  await page.getByRole('button', { name: '저장', exact: true }).first().click()
  await page.getByLabel('사진 선택', { exact: true }).setInputFiles([{ name: 'a.png', mimeType: 'image/png', buffer: PNG }])
  await expect(page.getByRole('button', { name: / 현장 사진 1$/ }).locator('img')).toBeVisible({ timeout: 60_000 })

  await newQuoteWithDoor(page, owner)
  await page.getByRole('button', { name: '지금 서명받기', exact: true }).click()
  await page.getByLabel('서명자 이름', { exact: true }).fill(CUSTOMER)
  await drawSignature(page)
  await page.getByLabel('위 견적 내용과 합계에 동의합니다.').check()
  await page.getByRole('button', { name: '서명 완료', exact: true }).click()
  await page.waitForURL(/\/signed$/)
  const scheduleId = await owner.rpc('schedule_save', {
    p_id: null, p_version: null, p_consult: consultId, p_kind: 'install', p_on: today, p_at: null, p_memo: '', p_crew: [],
  })
  await owner.rpc('schedule_done', { p_id: scheduleId, p_version: 1 })

  // 사례 목록과 일괄 내려받기
  await page.goto('/cases')
  await expect(page.getByRole('heading', { name: '공덕동 행복아파트 · 1건' })).toBeVisible()
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '사진 1장 내려받기' }).click()])
  expect(file.suggestedFilename()).toBe(`${today}_공덕동행복아파트_E2E시험문.zip`)
  await page.screenshot({ path: 'test-results/cases.png', fullPage: true })

  // AS 이력과 AS 사진
  await page.goto(`/consults/${consultId}`)
  const service = page.getByRole('region', { name: 'AS 이력' })
  await service.getByLabel('AS 내용').fill('레일 조정')
  await service.getByRole('button', { name: 'AS 기록 저장' }).click()
  await expect(service.getByRole('listitem').filter({ hasText: '레일 조정' })).toBeVisible()
  await service.getByLabel('AS 사진 올리기').setInputFiles([{ name: 'as.png', mimeType: 'image/png', buffer: PNG }])
  await expect(service.getByRole('img', { name: `${today} AS 사진` })).toBeVisible({ timeout: 60_000 })
  await page.screenshot({ path: 'test-results/service.png', fullPage: true })
})
