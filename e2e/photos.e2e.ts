import { randomUUID } from 'node:crypto'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { prepareOwner, type Owner } from './support/api.ts'

const CUSTOMER = '김사진'
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const BUCKET = 'consult-photos'
// 시험용 작은 PNG(1x1). 앱이 올리기 전에 JPEG로 바꾼다.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
  'base64',
)
// 저장소에 올리는 본문: 앱이 보내는 것과 같은 JPEG 머리글로 시작하는 바이트
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9])

// 시험 본문에서 쓰는 URL·키 값. 출력하지 않는다.
function env(name: 'E2E_SUPABASE_URL' | 'E2E_PUBLISHABLE_KEY'): string {
  return process.env[name] ?? ''
}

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
  // 상담 자료와 사진 목록이 다 읽힌 뒤에 돌려준다(그 전에 네트워크를 끊으면 상담 자체를 못 읽는다)
  await expect(page.getByText('아직 사진이 없습니다.', { exact: true })).toBeVisible()
  return new URL(page.url()).pathname.split('/')[2]
}

// 고른 파일을 사진 선택 칸으로 넣는다(입력 칸은 화면에서 숨겨져 있다)
async function pickPhotos(page: Page, count: number): Promise<void> {
  const files = Array.from({ length: count }, (_, i) => ({ name: `현장-${i + 1}.png`, mimeType: 'image/png', buffer: PNG }))
  await page.getByLabel('사진 선택', { exact: true }).setInputFiles(files)
}

// 그림이 실제로 디코드됐는지 본다. 깨진 그림도 complete는 참이므로 naturalWidth가 0보다 커질 때까지 기다린다.
async function expectDecoded(img: Locator): Promise<void> {
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth), { timeout: 30_000 }).toBeGreaterThan(0)
}

// 썸네일이 n장 보일 때까지 기다린다(그림이 실제로 뜬 것까지 본다)
async function expectTiles(page: Page, n: number): Promise<void> {
  const tiles = page.getByRole('button', { name: new RegExp(`^${todayTitle().replace(/\./g, '\\.')} 현장 사진 \\d+$`) })
  await expect(tiles).toHaveCount(n, { timeout: 60_000 })
  for (let i = 1; i <= n; i += 1) {
    await expectDecoded(page.getByRole('button', { name: tileName(i), exact: true }).locator('img'))
  }
}

// 사진 올리기를 한 장 끝내고 썸네일이 보일 때까지 기다린다
async function uploadOne(page: Page): Promise<void> {
  await pickPhotos(page, 1)
  await expectTiles(page, 1)
}

// 상담 행과 업체 식별자를 사장 권한으로 읽는다
async function photoRows(owner: Owner, consultId: string): Promise<{ id: string; tenant_id: string; day: string }[]> {
  const rows = (await owner.get(`/rest/v1/consult_photos?consult_id=eq.${consultId}&select=id,tenant_id,day`)) as {
    id: string
    tenant_id: string
    day: string
  }[]
  return rows
}

// 저장소 본문 호출(사장 토큰 또는 다른 업체 토큰). 상태 코드만 돌려준다.
async function storageGet(token: string, path: string): Promise<number> {
  const res = await fetch(`${env('E2E_SUPABASE_URL')}/storage/v1/object/${BUCKET}/${path}`, {
    headers: { apikey: env('E2E_PUBLISHABLE_KEY'), authorization: `Bearer ${token}` },
  })
  await res.arrayBuffer()
  return res.status
}

// 행 없이 파일을 바로 올린다(업로드 주소). 상태 코드만 돌려준다.
async function storagePut(token: string, path: string): Promise<number> {
  const res = await fetch(`${env('E2E_SUPABASE_URL')}/storage/v1/object/${BUCKET}/${path}`, {
    method: 'POST',
    headers: { apikey: env('E2E_PUBLISHABLE_KEY'), authorization: `Bearer ${token}`, 'content-type': 'image/jpeg' },
    body: new Uint8Array(JPEG),
  })
  await res.arrayBuffer()
  return res.status
}

// 이어 올리기(TUS) 주소로 한 장 올린다. 앱이 큰 그림을 올릴 때 쓰는 주소와 같다.
async function storageTusPut(token: string, path: string): Promise<number> {
  const base = env('E2E_SUPABASE_URL')
  const b64 = (s: string) => Buffer.from(s).toString('base64')
  const headers = { apikey: env('E2E_PUBLISHABLE_KEY'), authorization: `Bearer ${token}`, 'tus-resumable': '1.0.0' }
  const metadata = [
    `bucketName ${b64(BUCKET)}`,
    `objectName ${b64(path)}`,
    `contentType ${b64('image/jpeg')}`,
    `cacheControl ${b64('3600')}`,
  ].join(',')
  const created = await fetch(`${base}/storage/v1/upload/resumable`, {
    method: 'POST',
    headers: { ...headers, 'upload-length': String(JPEG.length), 'upload-metadata': metadata, 'x-upsert': 'false' },
  })
  const createdText = await created.text()
  if (created.status !== 201) throw new Error(`TUS 만들기 실패: HTTP ${created.status} ${createdText.slice(0, 200)}`)
  const location = new URL(created.headers.get('location') ?? '', base).toString()
  const patched = await fetch(location, {
    method: 'PATCH',
    // 앱의 tus-js-client와 같은 PATCH 머리글(octet-stream)
    headers: { ...headers, 'upload-offset': '0', 'content-type': 'application/offset+octet-stream' },
    body: new Uint8Array(JPEG),
  })
  const patchedText = await patched.text()
  if (patched.status >= 300) throw new Error(`TUS 올리기 실패: HTTP ${patched.status} ${patchedText.slice(0, 200)}`)
  return patched.status
}

// 저장소 지우기 호출(Storage API remove). 상태 코드만 돌려준다.
async function storageRemove(token: string, paths: string[]): Promise<number> {
  const res = await fetch(`${env('E2E_SUPABASE_URL')}/storage/v1/object/${BUCKET}`, {
    method: 'DELETE',
    headers: { apikey: env('E2E_PUBLISHABLE_KEY'), authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ prefixes: paths }),
  })
  await res.arrayBuffer()
  return res.status
}

// 사진 한 장의 큰 그림과 작은 그림 경로
function paths(tenant: string, consult: string, id: string): { full: string; thumb: string } {
  return { full: `${tenant}/${consult}/${id}.jpg`, thumb: `${tenant}/${consult}/${id}.thumb.jpg` }
}

// 1. 상담을 만들고 사진 2장을 고른다 → 썸네일 2개, 오늘 날짜 제목
test('현장 사진: 상담에서 2장 고르면 썸네일 2개와 오늘 날짜 제목이 보인다', async ({ page }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  await newConsult(page)

  await pickPhotos(page, 2)
  await expectTiles(page, 2)
  await expect(page.getByRole('heading', { name: todayTitle(), exact: true })).toBeVisible()
})

// 2. 메모 저장 → 새로고침 뒤에도 보인다. 적다가 다른 화면으로 가면 확인 창이 뜨고, 취소하면 남는다.
test('현장 사진: 메모는 새로고침 뒤에도 남고, 적던 중 나가려 하면 확인 창이 뜬다', async ({ page }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  const consultId = await newConsult(page)
  await uploadOne(page)

  const label = `${todayTitle()} 메모`
  await page.getByRole('button', { name: '메모 쓰기', exact: true }).click()
  await expect(page.getByRole('textbox', { name: / 메모$/ })).toBeFocused()
  await page.getByLabel(label, { exact: true }).fill('현관 문틀 손상 확인')
  await page.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByText('현관 문틀 손상 확인', { exact: true })).toBeVisible()

  await page.reload()
  await expect(page.getByText('현관 문틀 손상 확인', { exact: true })).toBeVisible()

  // 고치다가 다른 화면으로: 취소하면 그대로 남는다
  await page.getByRole('button', { name: '고치기', exact: true }).click()
  await page.getByLabel(label, { exact: true }).fill('고치는 중인 글')
  page.once('dialog', (dialog) => dialog.dismiss())
  await page.getByRole('link', { name: '손님 목록', exact: true }).click()
  await expect(page.getByLabel(label, { exact: true })).toHaveValue('고치는 중인 글')
  expect(page.url()).toContain(`/consults/${consultId}`)

  // 확인하면 나간다
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('link', { name: '손님 목록', exact: true }).click()
  await page.waitForURL((url) => url.pathname === '/consults')
})

// 3. 썸네일 그림 한 장의 첫 요청(그림 주소 GET)을 400으로 막으면, 누르지 않아도 주소를 다시 받아 그림이 보인다
test('현장 사진: 그림 주소 한 장이 한 번 실패해도 주소를 다시 받아 그림이 보인다', async ({ page }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  await newConsult(page)
  await uploadOne(page)

  // 그림 GET만 막는다(서명 POST는 막지 않는다). 첫 그림 요청 하나만 400이다.
  let imageBlocked = 0
  let signPosts = 0
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().includes('/storage/v1/object/sign/consult-photos')) signPosts += 1
  })
  await page.route('**/storage/v1/object/sign/consult-photos/**', (route) => {
    if (route.request().method() !== 'GET' || imageBlocked > 0) return route.fallback()
    imageBlocked += 1
    return route.fulfill({ status: 400, contentType: 'application/json', body: '{"statusCode":"400","error":"Bad Request","message":"blocked"}' })
  })
  await page.reload()
  const img = page.getByRole('button', { name: tileName(1), exact: true }).locator('img')
  await expect.poll(() => imageBlocked).toBe(1)
  // 목록 서명 한 번 + 그림 실패 뒤 다시 서명 한 번
  await expect.poll(() => signPosts).toBeGreaterThanOrEqual(2)
  await expectDecoded(img)
  expect(imageBlocked).toBe(1)
  await page.unroute('**/storage/v1/object/sign/consult-photos/**')
})

// 4. 오프라인에서 1장 고르면 실패 또는 올리는 중이 보이고, 온라인이 되면 누르지 않아도 끝난다
test('현장 사진: 오프라인에서 고른 사진은 온라인이 되면 다시 누르지 않아도 올라간다', async ({ page, context }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  await newConsult(page)

  await context.setOffline(true)
  await pickPhotos(page, 1)
  await expect(page.getByText(/올리는 중|올리지 못함|장 실패/).first()).toBeVisible({ timeout: 30_000 })
  await context.setOffline(false)
  await expectTiles(page, 1)
})

// 5. 다른 업체 사장: 사진 목록은 빈 목록, 그림 주소는 400대
test('현장 사진: 다른 업체 사장은 사진 목록과 그림을 보지 못한다', async ({ page }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  const consultId = await newConsult(page)
  await uploadOne(page)
  const [row] = await photoRows(owner, consultId)
  const { full } = paths(row.tenant_id, consultId, row.id)
  // 양성 대조: 같은 경로를 사장은 읽을 수 있어야 한다(아래의 400대가 경로 오류 때문이 아님을 본다)
  expect(await storageGet(owner.token, full)).toBe(200)

  const other = await prepareOwner()
  expect(await other.get(`/rest/v1/consult_photos?consult_id=eq.${consultId}&select=id`)).toEqual([])
  const status = await storageGet(other.token, full)
  expect(status).toBeGreaterThanOrEqual(400)
  expect(status).toBeLessThan(500)
})

// 6. 1장 지우기 → 목록에서 사라지고 그 경로는 400대. 마지막 장을 지우면 메모도 사라진다.
test('현장 사진: 지우면 목록과 저장소에서 사라지고, 날짜의 마지막 장을 지우면 메모도 사라진다', async ({ page }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  const consultId = await newConsult(page)
  await pickPhotos(page, 2)
  await expectTiles(page, 2)

  await page.getByRole('button', { name: '메모 쓰기', exact: true }).click()
  await page.getByLabel(`${todayTitle()} 메모`, { exact: true }).fill('지울 메모')
  await page.getByRole('button', { name: '저장', exact: true }).click()
  await expect(page.getByText('지울 메모', { exact: true })).toBeVisible()

  const before = await photoRows(owner, consultId)
  // 양성 대조: 지우기 전에는 사장이 두 장의 큰 그림과 작은 그림을 모두 읽을 수 있어야 한다
  for (const r of before) {
    expect(await storageGet(owner.token, paths(r.tenant_id, consultId, r.id).full)).toBe(200)
    expect(await storageGet(owner.token, paths(r.tenant_id, consultId, r.id).thumb)).toBe(200)
  }
  const dialog = page.getByRole('dialog')
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: tileName(1), exact: true }).click()
  await dialog.getByRole('button', { name: '지우기', exact: true }).click()
  await expectTiles(page, 1)
  // 앞 장이 남아 있으면 크게 보기는 그 장으로 옮겨 열려 있다. 닫고 다음 지우기를 한다.
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
  // 사라진 행의 파일 두 개는 저장소에서도 사라진다
  const after = await photoRows(owner, consultId)
  const gone = before.find((r) => !after.some((a) => a.id === r.id))
  expect(gone).toBeDefined()
  if (gone === undefined) return
  expect(await storageGet(owner.token, paths(gone.tenant_id, consultId, gone.id).full)).toBeGreaterThanOrEqual(400)
  expect(await storageGet(owner.token, paths(gone.tenant_id, consultId, gone.id).thumb)).toBeGreaterThanOrEqual(400)

  // 남은 한 장이 마지막 장: 지우면 메모도 사라진다
  const [last] = after
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: tileName(1), exact: true }).click()
  await dialog.getByRole('button', { name: '지우기', exact: true }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('button', { name: tileName(1), exact: true })).toHaveCount(0)
  await expect(page.getByText('지울 메모', { exact: true })).toHaveCount(0)
  expect(await owner.get(`/rest/v1/consult_photo_notes?consult_id=eq.${consultId}&select=day`)).toEqual([])
  expect(await storageGet(owner.token, paths(last.tenant_id, consultId, last.id).full)).toBeGreaterThanOrEqual(400)
})

// 7. 상담 종료 → 올리기·메모·지우기 버튼이 없고 사진은 보인다
test('현장 사진: 종료된 상담은 올리기·메모·지우기가 없고 사진은 보인다', async ({ page }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  await newConsult(page)
  await uploadOne(page)

  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: '종료', exact: true }).click()
  await expect(page.getByLabel('사진 선택', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('사진 촬영', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '메모 쓰기', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '고치기', exact: true })).toHaveCount(0)
  await expectDecoded(page.getByRole('button', { name: tileName(1), exact: true }).locator('img'))

  await page.getByRole('button', { name: tileName(1), exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('button', { name: '지우기', exact: true })).toHaveCount(0)
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
})

// 8. 실제 저장소 정리: 행 없는 파일 3개(직접 올리기 2 + 이어 올리기 1)를 종료 뒤 지우면 사라지고,
// 행이 있는 사진의 지우기 요청은 파일을 남긴다.
test('현장 사진: 행 없는 파일은 상담 종료 뒤 지울 수 있고, 행 있는 파일은 남는다', async ({ page }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  const consultId = await newConsult(page)
  await uploadOne(page)
  const [row] = await photoRows(owner, consultId)
  const tenant = row.tenant_id
  const withRow = paths(tenant, consultId, row.id)

  const orphan = [randomUUID(), randomUUID()].map((id) => paths(tenant, consultId, id).full)
  const resumable = paths(tenant, consultId, randomUUID()).full
  for (const p of orphan) expect(await storagePut(owner.token, p)).toBe(200)
  // 이어 올리기 마지막 조각은 204
  expect(await storageTusPut(owner.token, resumable)).toBe(204)

  // 상담 종료 뒤에는 새 파일을 올릴 수 없고, 지우기는 행 없는 파일만 된다
  const [c] = (await owner.get(`/rest/v1/consults?id=eq.${consultId}&select=version`)) as { version: number }[]
  await owner.rpc('consult_close', { p_id: consultId, p_version: c.version })

  for (const p of [...orphan, resumable]) {
    expect(await storageRemove(owner.token, [p])).toBeLessThan(500)
    expect(await storageGet(owner.token, p)).toBeGreaterThanOrEqual(400)
  }
  // 행이 있는 사진은 지워도 파일이 남는다
  await storageRemove(owner.token, [withRow.full])
  expect(await storageGet(owner.token, withRow.full)).toBe(200)
})

// 추가: 상담이 읽기 전용이 되어도 적던 메모 글은 남고, 취소만 보이고 저장은 숨는다
test('현장 사진: 메모를 적는 중 상담이 종료되면 적던 글은 남고 저장은 숨는다', async ({ page }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  await newConsult(page)
  await uploadOne(page)

  await page.getByRole('button', { name: '메모 쓰기', exact: true }).click()
  const label = `${todayTitle()} 메모`
  await page.getByLabel(label, { exact: true }).fill('종료 전에 적던 글')

  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: '종료', exact: true }).click()

  const memo = page.getByLabel(label, { exact: true })
  await expect(memo).toHaveValue('종료 전에 적던 글')
  await expect(memo).toHaveAttribute('readonly', '')
  await expect(page.getByRole('button', { name: '취소', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '저장', exact: true })).toHaveCount(0)
})

// 추가: 크게 보기를 닫으면 그 썸네일로 돌아간다
test('현장 사진: 크게 보기를 닫으면 연 썸네일에 초점이 돌아간다', async ({ page }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  await newConsult(page)
  await pickPhotos(page, 2)
  await expectTiles(page, 2)

  await page.getByRole('button', { name: tileName(2), exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '닫기', exact: true }).click()
  await expect(page.getByRole('button', { name: tileName(2), exact: true })).toBeFocused()
})

// 추가: 크게 보기에서 마지막 장을 지우면 그 날짜 제목으로, 날짜도 없으면 섹션 제목으로 초점이 간다
test('현장 사진: 크게 보기에서 날짜의 마지막 장을 지우면 섹션 제목에 초점이 간다', async ({ page }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  await newConsult(page)
  await uploadOne(page)

  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: tileName(1), exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: '지우기', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await expect(page.getByRole('heading', { name: '사진', exact: true })).toBeFocused()
})

// 추가: 두 번째 장을 지우면 앞 장이 보이고, 닫으면 날짜 제목(남은 날짜)으로 초점이 간다
test('현장 사진: 지운 장이 날짜에 남은 장이 있으면 그 날짜 제목에 초점이 간다', async ({ page }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  await newConsult(page)
  await pickPhotos(page, 2)
  await expectTiles(page, 2)

  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: tileName(2), exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '지우기', exact: true }).click()
  // 앞 장으로 옮겨 가서 창은 그대로 열려 있다. 닫으면 지운 장의 썸네일이 없으므로 날짜 제목으로 간다.
  // 삭제가 끝난 뒤(남은 장 1 / 1)에 닫는다. 끝나기 전에 닫는 경우는 아래 시험이 본다
  await expect(dialog.getByRole('heading', { name: `${todayTitle()} 현장 사진 1 / 1`, exact: true })).toBeVisible()
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(page.getByRole('heading', { name: todayTitle(), exact: true })).toBeFocused()
})

// 삭제가 끝나기 전에 닫으면 초점은 아직 남은 썸네일로 갔다가, 그 썸네일이 사라질 때 날짜 제목으로 옮겨야 한다
test('현장 사진: 삭제가 끝나기 전에 닫아도 날짜 제목에 초점이 간다', async ({ page }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  await newConsult(page)
  await pickPhotos(page, 2)
  await expectTiles(page, 2)

  // 파일 지우기 요청을 붙잡아 삭제가 끝나지 않게 한다
  let release = (): void => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/storage/v1/object/consult-photos', async (route) => {
    if (route.request().method() === 'DELETE') await held
    await route.continue()
  })

  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: tileName(2), exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: '지우기', exact: true }).click()
  await dialog.getByRole('button', { name: '닫기', exact: true }).click()
  await expect(page.getByRole('button', { name: tileName(2), exact: true })).toBeFocused()

  release()
  await expect(page.getByRole('button', { name: tileName(2), exact: true })).toHaveCount(0)
  await expect(page.getByRole('heading', { name: todayTitle(), exact: true })).toBeFocused()
})

// 추가: 안내 줄은 글이 없을 때 자리를 차지하지 않는다
test('현장 사진: 안내 줄은 비어 있을 때 높이가 0이다', async ({ page }) => {
  const owner = await prepareOwner()
  await signIn(page, owner)
  await newConsult(page)

  const announce = page.locator('p.announce')
  await expect(announce).toBeEmpty()
  const box = await announce.boundingBox()
  expect(box?.height ?? 0).toBe(0)
})
