// 적던 입력을 잃지 않는다: 새로고침 경고, 로그아웃, 원장 기록 이탈, 취소한 창이 되살아나지 않기
import { expect, test, type Page } from '@playwright/test'
import { prepareOwner } from './support/api.ts'
import { autoAsk, signIn } from './support/ui.ts'

// 새로고침·탭 닫기를 막는지. beforeunload를 직접 보내 확인한다.
const warns = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))

test('새 상담 창: 새로고침 경고, 취소한 창은 되살아나지 않고, 로그아웃돼도 다시 열면 남아 있다', async ({ page, context }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  const dialog = page.getByRole('dialog')
  const name = dialog.getByLabel('고객 이름')
  const tabs = page.getByRole('navigation')

  // 1. 취소한 창은 뒤로·앞으로를 해도 다시 열리지 않는다
  await tabs.getByRole('link', { name: '고객', exact: true }).click()
  await tabs.getByRole('link', { name: '새 상담', exact: true }).click()
  await dialog.getByRole('button', { name: '취소', exact: true }).click()
  await page.goBack()
  await page.goForward()
  await page.goForward()
  await expect(page).toHaveURL(/\/consults$/)
  await expect(dialog).toBeHidden()

  // 2. 입력이 있을 때만 새로고침을 막는다
  await tabs.getByRole('link', { name: '새 상담', exact: true }).click()
  expect(await warns(page)).toBe(false)
  await name.fill('E2E 남는 고객')
  expect(await warns(page)).toBe(true)

  // 3. 다른 탭에서 로그아웃 → 로그인 화면 → 다시 로그인해 열면 적던 것이 남아 있다
  const other = await context.newPage()
  await other.goto('/more')
  await other.getByRole('button', { name: '로그아웃', exact: true }).click()
  await page.waitForURL(/\/login$/)
  await page.getByLabel('이메일').fill(owner.email)
  await page.getByLabel('비밀번호').fill(owner.password)
  await page.getByRole('button', { name: '로그인', exact: true }).click()
  await page.waitForURL((url) => url.pathname === '/')
  await tabs.getByRole('link', { name: '새 상담', exact: true }).click()
  await expect(name).toHaveValue('E2E 남는 고객')
})

test('거래처 창과 원장 기록: 새로고침을 경고하고, 적던 기록을 두고 나가면 묻는다', async ({ page }) => {
  const asked: string[] = []
  await autoAsk(page, (message) => {
    asked.push(message)
    return false // 남는다
  })
  const owner = await prepareOwner()
  await signIn(page, owner)
  await page.goto('/vendors')
  await page.getByRole('button', { name: '거래처 추가', exact: true }).click()
  const dialog = page.getByRole('dialog')
  expect(await warns(page)).toBe(false)
  await dialog.getByLabel('이름', { exact: true }).fill('E2E 이탈')
  expect(await warns(page)).toBe(true)
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'E2E 이탈', exact: true })).toBeVisible()

  const form = page.getByRole('form', { name: '기록 추가', exact: true })
  const amount = form.getByLabel('금액(부가세 포함)', { exact: true })
  expect(await warns(page)).toBe(false)
  await amount.fill('5000')
  expect(await warns(page)).toBe(true)
  await page.goBack()
  await expect.poll(() => asked).toEqual(['저장하지 않은 기록이 있습니다. 나갈까요?'])
  await expect(page).toHaveURL(/\/vendors\/[0-9a-f-]+$/)
  await expect(amount).toHaveValue('5000')
})

test('저장 요청을 보낸 입력은 로그아웃 뒤에 돌려주지 않는다(두 번 저장 방지)', async ({ page, context }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  const other = await context.newPage()
  // 서버에는 반영하고 응답은 붙잡는다
  const hold = (url: string) =>
    page.route(url, async (route) => {
      if (route.request().method() !== 'POST') return route.continue()
      await route.fetch()
    })
  // 다른 탭에서 로그아웃하고, 이 탭은 새로 고치지 않고 다시 로그인한다
  const logoutAndBack = async () => {
    await other.goto('/more')
    await other.getByRole('button', { name: '로그아웃', exact: true }).click()
    await page.waitForURL(/\/login$/)
    await page.getByLabel('이메일').fill(owner.email)
    await page.getByLabel('비밀번호').fill(owner.password)
    await page.getByRole('button', { name: '로그인', exact: true }).click()
    await page.waitForURL((url) => url.pathname === '/')
  }
  const dialog = page.getByRole('dialog')
  const tabs = page.getByRole('navigation')

  await hold('**/rest/v1/consults?*')
  await tabs.getByRole('link', { name: '새 상담', exact: true }).click()
  await dialog.getByLabel('고객 이름').fill('E2E 한 번만')
  const inserted = page.waitForRequest((r) => r.method() === 'POST' && r.url().includes('/rest/v1/consults'))
  await dialog.getByRole('button', { name: '만들기', exact: true }).click()
  await inserted
  await expect.poll(async () => ((await owner.get('/rest/v1/consults?select=id')) as unknown[]).length).toBe(1)
  await logoutAndBack()
  await tabs.getByRole('link', { name: '새 상담', exact: true }).click()
  await expect(dialog.getByLabel('고객 이름')).toHaveValue('')
  await dialog.getByRole('button', { name: '취소', exact: true }).click()

  await page.getByRole('link', { name: '더보기', exact: true }).click()
  await page.getByRole('link', { name: '거래처', exact: true }).click()
  await page.getByRole('button', { name: '거래처 추가', exact: true }).click()
  await dialog.getByLabel('이름', { exact: true }).fill('E2E 한 번만 자재')
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'E2E 한 번만 자재', exact: true })).toBeVisible()
  const vendorPath = new URL(page.url()).pathname
  const amount = page.getByRole('form', { name: '기록 추가', exact: true }).getByLabel('금액(부가세 포함)', { exact: true })
  await hold('**/rest/v1/rpc/ledger_add')
  await amount.fill('7000')
  const added = page.waitForResponse((r) => r.url().includes('/rpc/ledger_add'), { timeout: 3000 }).catch(() => null)
  await page.getByRole('form', { name: '기록 추가', exact: true }).getByRole('button', { name: '추가', exact: true }).click()
  await added
  await logoutAndBack()
  await page.getByRole('link', { name: '더보기', exact: true }).click()
  await page.getByRole('link', { name: '거래처', exact: true }).click()
  await page.getByRole('link', { name: /E2E 한 번만 자재/ }).click()
  await expect(page).toHaveURL(new RegExp(`${vendorPath}$`))
  await expect(amount).toHaveValue('')
})
