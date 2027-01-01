import { expect, test } from '@playwright/test'
import { prepareOwner, publishWithoutLooks } from './support/api.ts'
import { drawSignature } from './support/signature.ts'
import { addDoor, answer, expandDoor, newConsult, newQuoteWithDoor, quoteJson, signIn } from './support/ui.ts'

const CUSTOMER = '미리보기 고객'

test('3D 문 미리보기: 문 모양 → 열기·닫기 → 열림 방향 저장 → 고객 보기 → 서명본', async ({ page }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  const consultId = await newConsult(page, CUSTOMER)
  await newQuoteWithDoor(page, owner)

  // 문 모양이 없는 상품: 직원에게는 안내만 보인다
  await expect(page.getByText(/문 모양이 없는 상품이라/)).toBeVisible()

  // 문 모양은 가격표를 적용한 뒤 만드는 견적부터 그려진다
  await owner.patch(`/rest/v1/products?id=eq.${owner.productId}`, { template_key: 'triple' })
  await owner.rpc('price_list_publish')
  await page.goto(`/consults/${consultId}`)
  const quoteId = await newQuoteWithDoor(page, owner)
  const stage = page.locator('.door-stage')
  await expect(stage).toHaveAccessibleName(/^3D 3연동 문, 좌열림, 닫힘/)
  // 그림은 canvas라 짝의 자리는 data-leaf-x로 본다
  const xs = async () => ((await stage.getAttribute('data-leaf-x')) ?? '').split(',')
  await expect.poll(async () => (await xs()).length).toBe(3)
  await expect(stage.locator('canvas')).toBeVisible()

  // 고르기 전에는 어느 쪽도 눌려 있지 않고, 저장에도 없다
  const right = page.getByRole('button', { name: '우열림', exact: true })
  await expect(page.getByRole('button', { name: '좌열림', exact: true })).toHaveAttribute('aria-pressed', 'false')
  expect(await quoteJson(owner, quoteId)).not.toContain('openSide')

  // 시험 상품은 자동문이다: 열면 세 짝이 한쪽에 모였다가, 누르지 않아도 다시 닫힌다
  await expect(page.getByText('3초 뒤 자동으로 닫힙니다.')).toBeVisible()
  await page.getByRole('button', { name: '문 열기', exact: true }).click()
  await expect.poll(async () => new Set(await xs()).size).toBe(1)
  await expect(page.getByRole('button', { name: '문 닫기', exact: true })).toHaveCount(0)
  await expect.poll(async () => new Set(await xs()).size, { timeout: 8_000 }).toBe(3)

  // 열림 방향은 바로 반영되고 견적에 저장된다
  await right.click()
  await expect(right).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('group', { name: /^3D 3연동 문, 우열림, 닫힘/ })).toBeVisible()
  await expect.poll(() => quoteJson(owner, quoteId)).toContain('"openSide":"right"')

  // 열림 방향을 모르는 예전 화면(표시 없이 저장)은 서버가 거절해 방향이 남는다
  await page.route('**/rest/v1/**quote**', (route) => {
    const headers = { ...route.request().headers() }
    delete headers['x-munora-quote']
    return route.continue({ headers })
  })
  await page.getByRole('button', { name: '좌열림', exact: true }).click()
  await expect(page.getByText('저장 안 됨 · 충돌')).toBeVisible()
  expect(await quoteJson(owner, quoteId)).toContain('"openSide":"right"')
  await page.unroute('**/rest/v1/**quote**')
  // 저장 못 한 내용을 버릴지 묻는 창에 동의한다
  await page.getByRole('button', { name: '새로 불러오기', exact: true }).click()
  await answer(page)
  await expandDoor(page)
  await expect(right).toHaveAttribute('aria-pressed', 'true')

  // 휴대폰 화면에서 아래 옵션까지 내려가도 문 그림은 머리줄 아래에 남는다
  const size = page.viewportSize() ?? { width: 1280, height: 720 }
  await page.setViewportSize({ width: 390, height: 844 })
  // 폭이 바뀌면 카드가 다시 그려져 잡은 요소가 사라질 수 있다
  await expect(() => page.getByText(/E2E 고급 마감/).first().scrollIntoViewIfNeeded({ timeout: 1_000 })).toPass()
  await page.mouse.wheel(0, 2000)
  await expect
    .poll(() =>
      page.evaluate(() => {
        const top = (el: string) => document.querySelector(el)?.getBoundingClientRect()
        return (top('.door-stage')?.top ?? NaN) - (top('.topbar')?.bottom ?? NaN)
      }),
    )
    .toBeCloseTo(0, 0)
  await expect(stage).toBeInViewport({ ratio: 1 })
  await page.setViewportSize(size)

  // 문이 여럿이면 미리보기에서 고를 수 있고, 옵션을 바꾼 문이 바로 보인다
  await addDoor(page)
  await page.getByLabel('가로 실측', { exact: true }).fill('900')
  await page.getByLabel('세로 실측', { exact: true }).fill('2100')
  const chip = (n: number) => page.locator('button.pick', { hasText: new RegExp(`^\\s*문 ${n}\\s*$`) })
  await expect(chip(2)).toHaveAttribute('aria-pressed', 'true')
  await chip(1).click()
  await expect(chip(1)).toHaveAttribute('aria-pressed', 'true')
  // 펼쳐져 있는 것은 문 2의 카드다
  await page.getByLabel('E2E 마감', { exact: true }).selectOption({ index: 1 })
  await expect(chip(2)).toHaveAttribute('aria-pressed', 'true')

  // 고객 보기 맨 위에도 같은 문이 보인다
  await page.getByRole('button', { name: '고객 보기', exact: true }).click()
  await chip(1).click()
  await expect(page.getByRole('group', { name: /^3D 3연동 문, 우열림/ })).toBeVisible()
  await expect(page.getByRole('button', { name: '문 열기', exact: true })).toBeVisible()

  // 서명본에 열림 방향이 적힌다(서버 함수가 같은 견적 문서를 만든다)
  await page.getByRole('button', { name: '지금 서명받기', exact: true }).click()
  await page.waitForURL(new RegExp(`/quotes/${quoteId}/sign$`))
  await page.getByLabel('서명자 이름').fill(CUSTOMER)
  await drawSignature(page)
  await page.getByLabel('위 견적 내용과 합계에 동의합니다.').check()
  await page.getByRole('button', { name: '서명 완료', exact: true }).click()
  await page.waitForURL(new RegExp(`/quotes/${quoteId}/signed$`))
  await expect(page.locator('iframe').first()).toHaveAttribute('srcdoc', /mm · 우열림/)
  // 서명본에는 문마다 3D 그림과 도면이 들어 있고 실제로 읽힌다
  const images = page.getByTitle('서명본 문서').contentFrame().getByRole('img', { name: /^(3D 미리보기|디자인 도면)$/ })
  await expect(images).toHaveCount(4)
  for (const img of await images.all()) await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  if (process.env.DOC_OUT) (await import('node:fs')).writeFileSync(process.env.DOC_OUT, (await page.locator('iframe').first().getAttribute('srcdoc')) ?? '')
})

test('여닫이: 작은문 따로 열기, 90°·180° 열림 방식 저장, 미닫이로 바뀐 가격표에서는 방식이 빠진다', async ({ page }) => {
  const owner = await prepareOwner()
  await owner.patch(`/rest/v1/products?id=eq.${owner.productId}`, { template_key: 'swing_unequal', auto: false })
  await owner.rpc('price_list_publish')
  await page.setViewportSize({ width: 390, height: 844 })
  await signIn(page, owner)
  await newConsult(page, CUSTOMER)
  const quoteId = await newQuoteWithDoor(page, owner)
  const stage = page.locator('.door-stage')
  const rot = () => stage.getAttribute('data-leaf-rot')
  const press = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await expect.poll(rot).toBe('0,0')

  // 큰 문과 작은문은 따로 열고 닫는다
  await press('작은문 열기')
  await expect.poll(rot).toBe('0,90')
  await press('문 열기')
  await expect.poll(rot).toBe('-90,90')
  await press('작은문 닫기')
  await expect.poll(rot).toBe('-90,0')

  // 90° 현관쪽은 반대로 열리고, 180°는 두 방향 단추가 생긴다
  await press('90° 현관쪽')
  await expect.poll(rot).toBe('90,0')
  await press('180° 양방향')
  await expect.poll(() => quoteJson(owner, quoteId)).toContain('"swing":"both"')
  await press('현관쪽으로 열기')
  await expect.poll(rot).toBe('90,0')
  await press('집안쪽으로 열기')
  await expect.poll(rot).toBe('-90,0')
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)

  // 상품이 미닫이로 바뀐 가격표를 적용하면 여닫이 방식이 남지 않는다
  await owner.patch(`/rest/v1/products?id=eq.${owner.productId}`, { template_key: 'triple' })
  await owner.rpc('price_list_publish')
  await page.reload()
  await page.getByRole('button', { name: '새 가격표가 있습니다 · 최신 가격으로 다시 계산', exact: true }).click()
  await answer(page)
  await expect.poll(() => quoteJson(owner, quoteId)).not.toContain('swing')
})

test('문 모양이 고정되지 않은 가격표의 견적은 그림 없이 서명된다', async ({ page }) => {
  const owner = await prepareOwner()
  await owner.patch(`/rest/v1/products?id=eq.${owner.productId}`, { template_key: 'triple' })
  await owner.rpc('price_list_publish')
  await publishWithoutLooks(owner)
  await signIn(page, owner)
  await newConsult(page, CUSTOMER)
  const quoteId = await newQuoteWithDoor(page, owner)
  // 미리보기는 지금 설정의 문 모양으로 보인다
  await expect(page.locator('.door-stage')).toBeVisible()

  await page.getByRole('button', { name: '지금 서명받기', exact: true }).click()
  await page.waitForURL(new RegExp(`/quotes/${quoteId}/sign$`))
  await expect(page.getByText(/서명본에 문 그림을 넣지 않습니다/)).toBeVisible()
  await page.getByLabel('서명자 이름').fill(CUSTOMER)
  await drawSignature(page)
  await page.getByLabel('위 견적 내용과 합계에 동의합니다.').check()
  await page.getByRole('button', { name: '서명 완료', exact: true }).click()
  await page.waitForURL(new RegExp(`/quotes/${quoteId}/signed$`))
  const signed = page.getByTitle('서명본 문서').contentFrame()
  await expect(signed.getByRole('img', { name: '서명' })).toBeVisible()
  await expect(signed.getByRole('img', { name: /^(3D 미리보기|디자인 도면)$/ })).toHaveCount(0)
})

test('3D 크게 보기와 그림 속 스위치로 여닫기', async ({ page }) => {
  const owner = await prepareOwner()
  await owner.patch(`/rest/v1/products?id=eq.${owner.productId}`, { template_key: 'triple' })
  await owner.patch(`/rest/v1/options?name=eq.${encodeURIComponent('E2E 고급 마감')}`, { attrs: { look: { switch: 'round_white' } } })
  await owner.rpc('price_list_publish')
  await signIn(page, owner)
  await newConsult(page, CUSTOMER)
  await newQuoteWithDoor(page, owner)
  await expandDoor(page)
  await page.getByRole('combobox', { name: 'E2E 마감' }).selectOption({ label: 'E2E 고급 마감' })

  const stage = page.locator('.door-stage')
  const canvas = stage.locator('canvas')
  const groups = async () => new Set(((await stage.getAttribute('data-leaf-x')) ?? '').split(',')).size
  const pressSwitch = async () => {
    await expect(canvas).toHaveAttribute('data-switch', /^\d+,\d+$/)
    const [x, y] = ((await canvas.getAttribute('data-switch')) ?? '').split(',').map(Number)
    await canvas.click({ position: { x, y } })
  }
  await expect.poll(groups).toBe(3)
  await pressSwitch()
  await expect.poll(groups).toBe(1)
  await expect.poll(groups, { timeout: 8_000 }).toBe(3)

  // 크게 보기: 같은 그림이 창 안으로 옮겨 가고, 스위치와 단추가 그대로 듣는다
  await page.getByRole('button', { name: '크게 보기', exact: true }).click()
  const big = page.getByRole('dialog', { name: '3D 미리보기' })
  await expect(big.locator('canvas')).toBeVisible()
  expect((await big.locator('canvas').boundingBox())?.height).toBeGreaterThan(400)
  await pressSwitch()
  await expect.poll(groups).toBe(1)
  await big.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(big).toBeHidden()
  await expect(canvas).toBeVisible()
})
