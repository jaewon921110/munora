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

  // 5. 일정 탭: 취소하면 카드가 목록에서 빠지지만 안내는 떠야 한다
  await page.goto('/schedule')
  await page.getByRole('button', { name: '완료 취소', exact: true }).click()
  await expect(page.getByText('완료를 취소했습니다.', { exact: true })).toBeVisible()

  // 고치는 사이 다른 탭이 날짜를 옮기면, 저장 충돌 뒤 옮겨 간 카드에도 입력한 값이 남는다
  await page.getByRole('button', { name: '고치기', exact: true }).click()
  await page.getByLabel('메모').fill('열쇠는 경비실')
  const other = await page.context().newPage()
  await other.goto('/schedule')
  await other.getByRole('button', { name: '고치기', exact: true }).click()
  // 내일(한국 시각)
  const tomorrow = new Date(Date.now() + (9 + 24) * 3_600_000).toISOString().slice(0, 10)
  await other.getByLabel('날짜').fill(tomorrow)
  await other.getByRole('button', { name: '저장', exact: true }).click()
  await expect(other.getByText('일정을 저장했습니다.', { exact: true })).toBeVisible()
  await other.close()
  await page.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByText(/옮겨 간 날짜에서 일정을 보면 입력한 값이 남아 있습니다/)).toBeVisible()
  const [, month, day] = tomorrow.split('-').map(Number)
  const moved = `${month}/${day}, 일정 1건`

  // 그 값은 같은 브라우저에 들어온 다른 계정에는 보이지 않는다(새로고침 없이 로그아웃·로그인)
  const other2 = await addMember(owner, 'counselor', 'E2E 상담자')
  await owner.patch(`/rest/v1/consults?id=eq.${consultId}`, { assignee_id: other2.userId })
  const switchTo = async (who: { email: string; password: string }): Promise<void> => {
    await page.getByRole('link', { name: '더보기', exact: true }).click()
    await page.getByRole('button', { name: '로그아웃', exact: true }).click()
    await page.getByLabel('이메일').fill(who.email)
    await page.getByLabel('비밀번호').fill(who.password)
    await page.getByRole('button', { name: '로그인', exact: true }).click()
    await page.getByRole('link', { name: '일정', exact: true }).click()
    await page.getByRole('button', { name: moved }).click()
  }
  await switchTo(other2)
  await expect(page.getByRole('button', { name: '고치기', exact: true })).toBeVisible()
  await expect(page.getByLabel('메모')).toHaveCount(0)

  // 본인이 다시 들어오면 이어서 볼 수 있다
  await switchTo(owner)
  await expect(page.getByLabel('메모')).toHaveValue('열쇠는 경비실')
  await page.getByRole('button', { name: '닫기', exact: true }).click()
  await page.getByRole('button', { name: '일정 취소', exact: true }).click()
  await expect(page.getByText('일정을 취소했습니다.', { exact: true })).toBeVisible()
})

test('일정의 길안내는 주소를 지도로 넘기고, 전화번호는 물어본 뒤에만 연결한다', async ({ page }) => {
  const address = '서울 중구 세종대로 110'
  const owner = await prepareOwner()
  await signIn(page, owner)
  await page.goto('/consults')
  await page.getByRole('button', { name: '새 상담', exact: true }).click()
  await page.getByLabel('고객 이름').fill(CUSTOMER)
  await page.getByLabel('연락처').fill('010-0000-0000')
  await page.getByLabel('현장 주소').fill(address)
  await page.getByRole('button', { name: '만들기', exact: true }).click()
  await page.waitForURL(/\/consults\/[0-9a-f-]{36}$/)
  const section = page.getByRole('region', { name: '일정', exact: true })
  await section.getByRole('button', { name: '일정 추가', exact: true }).click()
  await section.getByRole('button', { name: '저장', exact: true }).click()
  await expect(section.getByText('일정을 저장했습니다.', { exact: true })).toBeVisible()

  const mapUrl = `https://map.kakao.com/link/search/${encodeURIComponent(address)}`
  const asked: string[] = []
  let accept = false
  page.on('dialog', (dialog) => {
    asked.push(dialog.message())
    void (accept ? dialog.accept() : dialog.dismiss())
  })
  // 링크를 따라갔는지는 클릭이 취소됐는지로 본다. 클릭이 화면에 닿을 때까지 기다려야 한다.
  const clickTel = async (name: string): Promise<boolean> => {
    await page.evaluate(() => {
      delete document.body.dataset.prevented
      // 앱의 처리가 끝난 값을 적고, tel:은 실제로 따라가지 않는다(따라가면 헤드리스 브라우저가 다음 클릭을 받지 않는다)
      window.addEventListener('click', (e) => {
        document.body.dataset.prevented = String(e.defaultPrevented)
        e.preventDefault()
      }, { once: true })
    })
    await page.getByRole('main').getByRole('link', { name, exact: true }).click()
    await expect(page.locator('body')).toHaveAttribute('data-prevented', /true|false/)
    return (await page.locator('body').getAttribute('data-prevented')) === 'true'
  }

  for (const [path, tel] of [['/schedule', '010-0000-0000'], ['/', '전화하기']]) {
    await page.goto(path)
    await expect(page.getByRole('main').getByRole('link', { name: '길안내', exact: true })).toHaveAttribute('href', mapUrl)
    accept = false
    expect(await clickTel(tel)).toBe(true)
    accept = true
    expect(await clickTel(tel)).toBe(false)
  }
  expect(asked).toEqual(Array(4).fill('010-0000-0000\n전화를 연결할까요?'))
})
