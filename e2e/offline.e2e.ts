// 앱을 켠 채 연결이 끊긴 동안의 견적 초안.
// 끊기는 방법은 두 가지다. route 차단은 서버만 안 닿는 상태(navigator.onLine은 참, 복구는 앱의 15초 확인),
// context.setOffline은 기기가 끊긴 상태(online·offline 이벤트가 난다).
import { expect, test, type Page } from '@playwright/test'
import { prepareOwner, type Owner } from './support/api.ts'
import { answer, autoAsk, expandDoor, newConsult, newQuoteWithDoor, quoteJson, signIn } from './support/ui.ts'

const SAVED_ON_DEVICE = '오프라인 · 이 기기에 저장됨'
// 앱은 15초마다 서버에 닿는지 다시 본다
const RETRY = { timeout: 45_000 }

const server = () => `${process.env.E2E_SUPABASE_URL}/**`
const block = (page: Page) => page.route(server(), (r) => r.abort())
const unblock = (page: Page) => page.unroute(server())

const width = (page: Page) => page.getByLabel('가로 실측', { exact: true })
const signButton = (page: Page) => page.getByRole('button', { name: '지금 서명받기', exact: true })

async function setWidth(page: Page, value: string): Promise<void> {
  await width(page).fill(value)
}

async function open(page: Page, quoteId: string): Promise<void> {
  await page.goto(`/quotes/${quoteId}`)
  await expandDoor(page)
}

// 서버 값은 시험 코드가 직접 읽는다(브라우저 차단의 영향을 받지 않는다)
async function expectServerWidth(owner: Owner, quoteId: string, value: string): Promise<void> {
  await expect.poll(() => quoteJson(owner, quoteId), RETRY).toContain(`"widthMm":${value}`)
}

test('끊긴 채 고친 견적은 기기에 남고, 연결되면 올라간다', async ({ page, context, browser, baseURL }) => {
  test.setTimeout(300_000)
  const dialogs: string[] = []
  const watchDialogs = async (p: Page) => {
    p.on('dialog', (d) => {
      dialogs.push(d.message())
      void d.dismiss()
    })
    await autoAsk(p, (message) => {
      dialogs.push(message)
      return false
    })
  }
  await watchDialogs(page)

  const owner = await prepareOwner()
  await signIn(page, owner)
  const consultId = await newConsult(page, '김끊김')
  const a = await newQuoteWithDoor(page, owner)
  await page.goto(`/consults/${consultId}`)
  const b = await newQuoteWithDoor(page, owner)

  await test.step('서버에 닿지 않는 동안 고치면 기기에 저장되고, 복구되면 올라간다', async () => {
    await open(page, a)
    await block(page)
    await setWidth(page, '950')
    await expect(page.getByText(SAVED_ON_DEVICE, { exact: true })).toBeVisible()
    await expect(signButton(page)).toBeDisabled()
    await unblock(page)
    await expectServerWidth(owner, a, '950')
    await expect(signButton(page)).toBeEnabled(RETRY)
  })

  await test.step('기기가 끊긴 채 견적안을 오가며 고친다', async () => {
    // 새 페이지에서 A만 연다. 상담 화면과 B는 연 적이 없어도 끊긴 뒤 갈 수 있어야 한다.
    const p = await context.newPage()
    await watchDialogs(p)
    await p.goto(`/quotes/${a}`, { waitUntil: 'networkidle' })
    await expandDoor(p)
    await context.setOffline(true)

    await setWidth(p, '960')
    await expect(p.getByText(SAVED_ON_DEVICE, { exact: true })).toBeVisible()
    await p.getByRole('link', { name: '상담으로', exact: true }).click()
    await p.locator(`a[href="/quotes/${b}"]`).click()
    await expandDoor(p)
    await setWidth(p, '970')
    await expect(p.getByText(SAVED_ON_DEVICE, { exact: true })).toBeVisible()
    await p.getByRole('link', { name: '상담으로', exact: true }).click()

    const rowA = p.locator('li.row', { has: p.locator(`a[href="/quotes/${a}"]`) })
    await expect(rowA).toContainText('올리지 못함')
    await rowA.getByRole('link').click()
    await expandDoor(p)
    await expect(width(p)).toHaveValue('960')

    await context.setOffline(false)
    await expectServerWidth(owner, a, '960')
    await expectServerWidth(owner, b, '970')
    await p.close()
  })

  await test.step('탭을 닫았다 열어도 초안이 복구된다', async () => {
    // route 차단은 이 페이지에만 걸린다. 닫기 전에는 올라갈 수 없다.
    const p = await context.newPage()
    await watchDialogs(p)
    await open(p, a)
    await block(p)
    await setWidth(p, '980')
    await expect(p.getByText(SAVED_ON_DEVICE, { exact: true })).toBeVisible()
    await p.close()

    const again = await context.newPage()
    await watchDialogs(again)
    await open(again, a)
    await expect(width(again)).toHaveValue('980')
    await expectServerWidth(owner, a, '980')
    await again.close()
  })

  // 여기까지 확인 창은 한 번도 뜨지 않아야 한다
  expect(dialogs).toEqual([])

  await test.step('다른 기기에서 먼저 고치면 어느 쪽을 남길지 고른다', async () => {
    const p = await context.newPage()
    await open(p, a)
    await block(p)
    await setWidth(p, '990')
    await expect(p.getByText(SAVED_ON_DEVICE, { exact: true })).toBeVisible()

    const otherContext = await browser.newContext({ baseURL })
    const other = await otherContext.newPage()
    await signIn(other, owner)
    await open(other, a)
    await setWidth(other, '1000')
    await expectServerWidth(owner, a, '1000')
    await otherContext.close()

    await unblock(p)
    const keepMine = p.getByRole('button', { name: '내 것으로 덮어쓰기', exact: true })
    await expect(keepMine).toBeVisible(RETRY)
    await keepMine.click()
    await answer(p)
    await expectServerWidth(owner, a, '990')
    await p.close()
  })

  await test.step('못 올린 견적이 있으면 로그아웃 전에 묻고, 동의하면 기기에서 지운다', async () => {
    const drafts = (p: Page) => p.evaluate(() => new Promise<number>((resolve, reject) => {
      const open = indexedDB.open('doorflow-drafts', 1)
      open.onerror = () => reject(open.error)
      open.onsuccess = () => {
        const count = open.result.transaction('quotes').objectStore('quotes').count()
        count.onsuccess = () => resolve(count.result)
      }
    }))
    const p = await context.newPage()
    await open(p, a)
    await block(p)
    await setWidth(p, '995')
    await expect(p.getByText(SAVED_ON_DEVICE, { exact: true })).toBeVisible()
    await p.getByRole('link', { name: '상담으로', exact: true }).click()
    await p.getByRole('link', { name: '더보기', exact: true }).click()
    await p.getByRole('button', { name: '로그아웃', exact: true }).click()
    await answer(p, false)
    expect(await drafts(p)).toBe(1)
    await p.getByRole('button', { name: '로그아웃', exact: true }).click()
    await answer(p)
    await expect.poll(() => drafts(p)).toBe(0)
  })
})
