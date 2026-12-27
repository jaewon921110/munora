// 비밀번호 재설정: 인증번호는 메일 대신 서버 API(generate_link)로 받는다
import { expect, test } from '@playwright/test'
import { prepareOwner } from './support/api.ts'
import { signIn } from './support/ui.ts'

test('인증번호로 비밀번호를 바꾸고 새 비밀번호로 로그인한다', async ({ page }) => {
  const owner = await prepareOwner()
  const password = `new-${owner.password}`
  // 화면의 메일 요청은 가로챈다. 진짜로 보내면 방금 만든 인증번호가 바뀐다
  await page.route('**/auth/v1/recover*', (route) => route.fulfill({ json: {} }))

  await page.goto('/login')
  await page.getByRole('link', { name: '비밀번호를 잊으셨나요?' }).click()
  // 로그인 화면에도 이메일 칸이 있어, 화면이 넘어간 뒤에 채운다
  await expect(page.getByRole('heading', { level: 1, name: '비밀번호 재설정' })).toBeVisible()
  await page.getByLabel('이메일').fill(owner.email)
  await page.getByRole('button', { name: '인증번호 받기' }).click()
  await expect(page.getByLabel('인증번호')).toBeVisible()

  const key = process.env.E2E_SECRET_KEY ?? ''
  const res = await fetch(`${process.env.E2E_SUPABASE_URL}/auth/v1/admin/generate_link`, {
    method: 'POST',
    headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'recovery', email: owner.email }),
  })
  const { email_otp: code } = (await res.json()) as { email_otp: string }

  await page.getByLabel('인증번호').fill('000000')
  await page.getByLabel(/^새 비밀번호/).fill(password)
  await page.getByRole('button', { name: '비밀번호 바꾸기' }).click()
  await expect(page.getByRole('alert')).toContainText('인증번호가 틀렸거나 만료됐습니다')

  await page.getByLabel('인증번호').fill(code)
  await page.getByRole('button', { name: '비밀번호 바꾸기' }).click()
  await page.waitForURL((url) => url.pathname === '/')

  await page.context().clearCookies()
  await page.evaluate(() => localStorage.clear())
  await signIn(page, { email: owner.email, password })
})

test('약관과 처리방침은 로그인 없이 열린다', async ({ page }) => {
  await page.goto('/privacy')
  await expect(page.getByRole('heading', { level: 1, name: '개인정보 처리방침' })).toBeVisible()
  await page.goto('/terms')
  await expect(page.getByRole('heading', { level: 1, name: '이용약관' })).toBeVisible()
})
