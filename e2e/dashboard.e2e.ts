import { devices, expect, test } from '@playwright/test'
import { addMember, prepareOwner } from './support/api.ts'
import { drawSignature } from './support/signature.ts'
import { autoAsk, newConsult, newQuoteWithDoor, signIn } from './support/ui.ts'

const CUSTOMER = '대시고객'
const CREW_NAME = 'E2E 시공'

// 서울 달력의 날짜(YYYY-MM-DD). offset일 만큼 옮긴다.
const seoulDay = (offset: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul' }).format(Date.now() + offset * 86_400_000)

test('사장은 알림을 눌러 시공을 완료하면 매출에 나타나고, 시공팀은 금액 없이 일정만 본다', async ({ page, browser }) => {
  await autoAsk(page, () => true)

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

  // 2. 홈: 시공 일정 없는 계약
  await page.goto('/')
  const todo = page.getByRole('region', { name: '챙겨 주세요', exact: true })
  await expect(todo).toContainText('시공 일정 없는 계약')
  await expect(todo).toContainText(CUSTOMER)

  // 3. 어제 시공 일정(완료 안 함)과 오늘 실측 일정(시공팀 배정)
  const save = (kind: 'measure' | 'install', on: string, crewIds: string[]) =>
    owner.rpc('schedule_save', {
      p_id: null, p_version: null, p_consult: consultId, p_kind: kind, p_on: on, p_at: null, p_memo: '', p_crew: crewIds,
    })
  await save('install', seoulDay(-1), [owner.userId])
  await save('measure', seoulDay(0), [crew.userId])

  // 4. 알림을 눌러 상담으로 간다(같은 이름이 오늘 일정에도 있어 '확인할 것' 안에서 누른다)
  await page.reload()
  await expect(todo).toContainText('완료 처리 안 한 시공')
  await expect(todo).not.toContainText('시공 일정 없는 계약')
  await todo.getByRole('link', { name: new RegExp(CUSTOMER) }).click()
  await page.waitForURL(`**/consults/${consultId}`)

  // 5. 시공 완료 → 알림이 사라진다
  const section = page.getByRole('region', { name: '일정', exact: true })
  await section.getByRole('button', { name: '시공 완료', exact: true }).click()
  await expect(section.getByText('완료했습니다.', { exact: true })).toBeVisible()
  await page.goto('/')
  // 매월 1일에는 어제가 지난달이라 정산 알림이 뜬다. 완료 처리 알림만 사라졌는지 본다.
  await expect(todo).toBeVisible()
  await expect(todo).not.toContainText('완료 처리 안 한 시공')

  // 6. 매출: 연 보기의 표에 공급가. 어제가 지난해일 수 있어 연 보기로 본다.
  const rows = (await owner.get('/rest/v1/quote_signatures?select=snapshot')) as { snapshot: { result: { supply: number } } }[]
  const supply = rows[0]?.snapshot.result.supply ?? 0
  expect(supply).toBeGreaterThan(0)
  const sales = page.getByRole('region', { name: '매출(공급가)', exact: true })
  await sales.getByRole('button', { name: '연', exact: true }).click()
  await sales.getByText('표로 보기', { exact: true }).click()
  await expect(sales.getByRole('table')).toContainText(`${supply.toLocaleString('ko-KR')}원`)

  // 7. 시공팀(휴대폰 폭): 배정된 일정만 보고 금액과 알림이 없다
  const context = await browser.newContext({
    ...devices['Desktop Chrome'],
    viewport: { width: 390, height: 844 },
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
  })
  const crewPage = await context.newPage()
  await signIn(crewPage, crew)
  await expect(crewPage.getByRole('region', { name: '오늘·내일 일정', exact: true })).toContainText(CUSTOMER)
  await expect(crewPage.getByText('챙길 일이 없어요.', { exact: true })).toBeVisible()
  await expect(crewPage.getByRole('region', { name: '매출(공급가)', exact: true })).toHaveCount(0)
  await expect(crewPage.getByRole('main')).not.toContainText(/[\d,]+원/)
  await context.close()
})
