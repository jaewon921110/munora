// 홈 화면 설치: manifest·아이콘, 주소창이 없어도 홈으로 돌아가는 링크
import { expect, test } from '@playwright/test'
import { addMember, prepareOwner } from './support/api.ts'
import { signIn } from './support/ui.ts'

test('manifest가 연결되고 아이콘이 모두 PNG로 받아진다', async ({ page, request }) => {
  await page.goto('/login')
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest')
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#fdf3e4')

  const manifest = await (await request.get('/manifest.webmanifest')).json()
  expect(manifest).toMatchObject({
    id: '/', name: 'MUNORA', short_name: 'MUNORA', lang: 'ko', start_url: '/', scope: '/',
    display: 'standalone', background_color: '#fdf3e4', theme_color: '#fdf3e4',
  })
  const listed = manifest.icons as { src: string; sizes: string; purpose?: string }[]
  expect(listed.map((i) => `${i.sizes} ${i.purpose ?? 'any'}`)).toEqual(['192x192 any', '512x512 any', '512x512 maskable'])

  const apple = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href')
  const icons: [string, number][] = [...listed.map((i): [string, number] => [i.src, Number(i.sizes.split('x')[0])]), [apple ?? '', 180]]
  for (const [src, width] of icons) {
    const res = await request.get(src)
    expect(res.headers()['content-type']).toBe('image/png')
    expect((await res.body()).readUInt32BE(16)).toBe(width)
  }

  await page.goto(manifest.start_url)
  await page.waitForURL('**/login')
})

test('링크로 홈에 돌아간다(375px)', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const owner = await prepareOwner()
  await signIn(page, owner)
  for (const path of ['/settings/pricing', '/settings/company', '/profile', '/vendors', '/settlement', '/members']) {
    await page.goto(path)
    const home = page.getByRole('main').getByRole('link', { name: '홈', exact: true })
    await expect(home).toBeVisible()
    expect((await home.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await home.click()
    await page.waitForURL((url) => url.pathname === '/')
  }
})

test('이름이 없는 사용자의 내 이름 화면에는 홈 링크가 없다', async ({ page }) => {
  const owner = await prepareOwner()
  const member = await addMember(owner, 'staff', '')
  await page.goto('/login')
  await page.getByLabel('이메일').fill(member.email)
  await page.getByLabel('비밀번호').fill(member.password)
  await page.getByRole('button', { name: '로그인', exact: true }).click()
  await page.waitForURL('**/profile')
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible()
  await expect(page.getByRole('link', { name: '홈', exact: true })).toHaveCount(0)
})
