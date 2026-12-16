import { expect, test, type Locator, type Page } from '@playwright/test'
import { prepareOwner, type Owner } from './support/api.ts'

const CUSTOMER = '김문합'
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
// prepareOwner가 만드는 시험 상품·옵션 이름
const PRODUCT = 'E2E 시험 문'
const GROUP = 'E2E 마감'
const OPTION = 'E2E 고급 마감'
// 옵션에 지정하는 프레임 색과 기본 프레임 색(그림에 반영이 없을 때)
const FRAME = '#112233'
// 시험용 작은 PNG(1x1). 앱이 올리기 전에 JPEG로 바꾼다.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
  'base64',
)

// 업체 시간대의 오늘 날짜를 화면 제목(2026.12.14)으로
function todayTitle(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Seoul', year: 'numeric', month: '2-digit', day: '2-digit' })
    .format(new Date())
    .replace(/-/g, '.')
}

function tileName(n: number): string {
  return `${todayTitle()} 현장 사진 ${n}`
}

// 직원 로그인
async function signIn(page: Page, owner: Owner): Promise<void> {
  await page.goto('/login')
  await page.getByLabel('이메일').fill(owner.email)
  await page.getByLabel('비밀번호').fill(owner.password)
  await page.getByRole('button', { name: '로그인', exact: true }).click()
  await page.waitForURL((url) => url.pathname === '/')
}

// 상담 한 건을 만들고 상담 상세 화면에 머문다. 상담 id를 돌려준다.
async function newConsult(page: Page): Promise<string> {
  await page.goto('/consults')
  await page.getByRole('button', { name: '새 상담', exact: true }).click()
  await page.getByLabel('고객 이름').fill(CUSTOMER)
  await page.getByLabel('연락처').fill('010-0000-0000')
  await page.getByRole('button', { name: '만들기', exact: true }).click()
  await page.waitForURL(new RegExp(`/consults/${UUID}$`))
  await expect(page.getByText('아직 사진이 없습니다.', { exact: true })).toBeVisible()
  return new URL(page.url()).pathname.split('/')[2]
}

// 그림이 실제로 디코드됐는지 본다(깨진 그림도 complete는 참이므로 naturalWidth로 본다)
async function expectDecoded(img: Locator): Promise<void> {
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 30_000 }).toBeGreaterThan(0)
}

// 사진 한 장을 고른다(입력 칸은 화면에서 숨겨져 있다)
async function uploadOne(page: Page): Promise<void> {
  await page.getByLabel('사진 선택', { exact: true }).setInputFiles([{ name: '현장-1.png', mimeType: 'image/png', buffer: PNG }])
  const tile = page.getByRole('button', { name: tileName(1), exact: true })
  await expect(tile).toHaveCount(1, { timeout: 60_000 })
  await expectDecoded(tile.locator('img'))
}

// 상품의 문 모양과 옵션의 그림 효과(프레임 색)를 설정 화면에서 지정한다. DB에 들어간 것까지 기다린다.
async function setCatalogLook(page: Page, owner: Owner): Promise<void> {
  await page.goto('/settings/pricing')
  await page.getByLabel(`${PRODUCT} 문 모양`, { exact: true }).selectOption({ label: '여닫이' })
  await expect
    .poll(async () => JSON.stringify(await owner.get(`/rest/v1/products?id=eq.${owner.productId}&select=template_key`)))
    .toContain('"swing"')

  await page.getByRole('tab', { name: '옵션', exact: true }).click()
  await page.getByLabel(`${OPTION} 그림에 반영`, { exact: true }).selectOption('frame')
  await page.getByLabel(`${OPTION} 그림 값`, { exact: true }).fill(FRAME)
  await expect
    .poll(async () => JSON.stringify(await owner.get(`/rest/v1/options?name=eq.${encodeURIComponent(OPTION)}&select=attrs`)))
    .toContain(FRAME)
}

// 상담에서 새 견적안을 만들고 문 1개를 넣는다. 견적 id를 돌려준다. 상담 화면에서 시작해 견적 화면에서 끝난다.
async function newQuoteWithDoor(page: Page, owner: Owner): Promise<string> {
  await page.getByRole('button', { name: '새 견적안', exact: true }).click()
  await page.waitForURL(new RegExp(`/quotes/${UUID}$`))
  const quoteId = new URL(page.url()).pathname.split('/')[2]
  await page.getByRole('button', { name: '문 추가', exact: true }).click()
  await page.getByRole('button', { name: /^E2E 시험 문 [\d,]+원$/ }).click()
  await page.getByLabel('폭', { exact: true }).fill('900')
  await page.getByLabel('높이', { exact: true }).fill('2100')
  await expect.poll(() => quoteJson(owner, quoteId)).toContain(owner.productId)
  await expectQuoteSaved(page)
  return quoteId
}

// 견적 화면은 저장이 끝나기 전에 나가면 확인 창(beforeunload)을 띄운다. 서명 받기 단추가 켜지면 저장이 끝난 것이다.
async function expectQuoteSaved(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: '서명 받기', exact: true })).toBeEnabled()
}

async function quoteJson(owner: Owner, quoteId: string): Promise<string> {
  const rows = (await owner.get(`/rest/v1/quotes?id=eq.${quoteId}&select=input`)) as { input: unknown }[]
  return JSON.stringify(rows[0]?.input ?? null)
}

// 사진 → 상담 화면의 "문 올려 보기"를 누르고, 합성 창이 그려질 때까지 기다린다.
// 저장된 배치가 있으면(placed) 문 그림이 하나 그려질 때까지, 없으면 문 목록의 "배치" 단추가 보일 때까지 기다린다.
async function openComposite(page: Page, placed = true): Promise<Locator> {
  // 합성이 저장된 사진의 썸네일은 이름 끝에 "합성" 배지 글자가 붙으므로 이름이 일치하는 정도로만 찾는다
  await page.getByRole('button', { name: tileName(1) }).click()
  await page.getByRole('button', { name: '문 올려 보기', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '문 올려 보기', exact: true })
  await expect(dialog).toBeVisible()
  if (placed) await expect(dialog.locator('.door')).toHaveCount(1, { timeout: 30_000 })
  else await expect(dialog.getByRole('button', { name: / 배치$/ })).toBeVisible({ timeout: 30_000 })
  await expectDecoded(dialog.locator('img'))
  return dialog
}

// 문 그림의 테두리(stroke) 색. 모서리 칸이 아니라 DoorDrawing의 외곽 다각형을 읽는다.
async function frameStroke(dialog: Locator): Promise<string | null> {
  return dialog.locator('.door svg g > polygon:not([data-leaf])').first().getAttribute('stroke')
}

// 합성 한 건 연 상태에서 "문 올려 보기" 시험 한 번: 문 배치 → 옮기기 → 저장 → 새로고침 뒤 다시 열어 위치 확인 →
// 견적 옵션 바꾸기 → 테두리 색 바뀜 → 열기/닫기 → 보여 주기. 다른 업체 토큰으로는 합성 행이 0개다.
test('문 합성: 문을 올리고 옮겨 저장하면 다시 열어도 위치가 남고, 견적 옵션 색이 그림에 반영된다', async ({ page }) => {
  test.setTimeout(240_000)
  // 확인 창이 뜨면 시험을 실패시킨다. 창은 닫고 기록만 남긴다.
  const dialogs: string[] = []
  page.on('dialog', (d) => {
    dialogs.push(d.message())
    void d.dismiss()
  })

  // 1. 설정: 상품 문 모양과 옵션 프레임 색
  const owner = await prepareOwner()
  await signIn(page, owner)
  await setCatalogLook(page, owner)

  // 2. 상담 → 견적에 문 1개 → 상담으로 돌아가 사진 올리기
  const consultId = await newConsult(page)
  const quoteId = await newQuoteWithDoor(page, owner)
  await page.goto(`/consults/${consultId}`)
  await uploadOne(page)

  // 3. 문 올려 보기 → 문을 배치하고 고른다
  let dialog = await openComposite(page, false)
  await dialog.getByRole('button', { name: / 배치$/ }).click()
  await dialog.getByRole('button', { name: / 고르기$/ }).click()
  const strokeBefore = await frameStroke(dialog)
  expect(strokeBefore).not.toBeNull()
  expect(strokeBefore).not.toBe(FRAME)

  // 4. 왼위 모서리를 Shift+→로, 손잡이를 ↓ 두 번 옮긴다(방향키는 칸에 초점을 둔 뒤 누른다)
  const status = dialog.getByRole('status')
  const corner = dialog.getByRole('button', { name: /왼위 모서리$/ })
  await corner.focus()
  await corner.press('Shift+ArrowRight')
  await expect(status).toContainText('왼위 모서리 가로')
  const handle = dialog.getByRole('button', { name: /손잡이$/ })
  await handle.focus()
  await handle.press('ArrowDown')
  await handle.press('ArrowDown')
  await expect(status).toContainText('손잡이 문 안에서')
  const movedTransform = await dialog.locator('.door').getAttribute('style')

  // 5. 저장 → 행이 하나 생기고 다른 업체는 0행
  await dialog.getByRole('button', { name: '저장', exact: true }).click()
  await expect(status).toHaveText('저장했습니다.')
  const rows = (await owner.get(
    `/rest/v1/consult_composites?consult_id=eq.${consultId}&select=id,tenant_id,quote_id,door_no,corners,handle_at,look`,
  )) as { id: string; tenant_id: string; quote_id: string; corners: unknown; handle_at: unknown }[]
  expect(rows).toHaveLength(1)
  expect(rows[0].quote_id).toBe(quoteId)
  expect(rows[0].handle_at).not.toBeNull()

  const other = await prepareOwner()
  expect(await other.get(`/rest/v1/consult_composites?consult_id=eq.${consultId}&select=id`)).toEqual([])

  // 6. 닫고 새로고침한 뒤 다시 열면 같은 자리에 그려진다
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(dialog).toBeHidden()
  await page.reload()
  dialog = await openComposite(page)
  await expect.poll(() => dialog.locator('.door').getAttribute('style')).toBe(movedTransform)

  // 7. 견적에서 옵션 고르기 → 합성 창을 다시 열면 테두리 색이 옵션 색으로 바뀐다
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(dialog).toBeHidden()
  await page.goto(`/quotes/${quoteId}`)
  const optionRows = (await owner.get(`/rest/v1/options?name=eq.${encodeURIComponent(OPTION)}&select=id`)) as { id: string }[]
  expect(optionRows).toHaveLength(1)
  // 견적을 다시 열면 문 카드는 접혀 있다. 펼쳐야 옵션 칸이 보인다.
  const head = page.locator('#door-0-head')
  await expect(head).toBeVisible()
  if ((await head.getAttribute('aria-expanded')) === 'false') await head.click()
  await page.getByLabel(GROUP, { exact: true }).selectOption({ label: OPTION })
  await expect.poll(() => quoteJson(owner, quoteId)).toContain(optionRows[0].id)
  await expectQuoteSaved(page)

  await page.goto(`/consults/${consultId}`)
  dialog = await openComposite(page)
  await expect.poll(() => frameStroke(dialog)).toBe(FRAME)

  // 8. 열기/닫기: 문을 고른 상태에서 연다(열린 문은 모서리 칸이 가려진다)
  await dialog.getByRole('button', { name: /문 열기$/ }).click()
  await expect(dialog.getByRole('status')).toHaveText('문이 열렸습니다.')
  await dialog.getByRole('button', { name: /문 닫기$/ }).click()
  await expect(dialog.getByRole('status')).toHaveText('문이 닫혔습니다.')

  // 9. 보여 주기: 편집 칸은 사라지고 면책 문구는 보인다
  await dialog.getByRole('button', { name: '보여 주기', exact: true }).click()
  await expect(dialog.getByRole('status')).toHaveText('보여 주기 모드입니다.')
  await expect(dialog.getByText('합성 예시 · 실제와 다를 수 있습니다', { exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: '저장', exact: true })).toHaveCount(0)
  await expect(dialog.getByRole('group', { name: '손잡이·모서리 옮기기', exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: '편집으로 돌아가기', exact: true }).click()
  await expect(dialog.getByRole('status')).toHaveText('편집 모드로 돌아왔습니다.')

  // 확인 창은 한 번도 뜨지 않아야 한다
  expect(dialogs).toEqual([])
})
