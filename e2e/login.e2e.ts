// 로그인 화면의 아이디 저장
import { expect, test } from '@playwright/test'
import { prepareOwner } from './support/api.ts'

test('아이디 저장을 켜면 로그아웃 뒤에도 이메일만 채워지고, 끄면 남지 않는다', async ({ page }) => {
  const owner = await prepareOwner()
  const email = page.getByLabel('이메일')
  const password = page.getByLabel('비밀번호')
  const save = page.getByLabel('아이디 저장')
  const signInAndOut = async (checked: boolean) => {
    await email.fill(owner.email)
    await password.fill(owner.password)
    await save.setChecked(checked)
    await page.getByRole('button', { name: '로그인', exact: true }).click()
    await page.waitForURL((url) => url.pathname === '/')
    await page.goto('/more')
    await page.getByRole('button', { name: '로그아웃' }).click()
    await page.waitForURL((url) => url.pathname === '/login')
  }

  await page.goto('/login')
  await expect(save).not.toBeChecked()
  await signInAndOut(true)
  await expect(email).toHaveValue(owner.email)
  await expect(save).toBeChecked()
  await expect(password).toHaveValue('')
  await signInAndOut(false)
  await expect(email).toHaveValue('')
  await expect(save).not.toBeChecked()
})

test('저장소가 아이디 읽기·쓰기를 거부해도 로그인은 된다', async ({ page }) => {
  const owner = await prepareOwner()
  await page.addInitScript(() => {
    for (const name of ['getItem', 'setItem', 'removeItem'] as const) {
      const original = Storage.prototype[name] as (...args: string[]) => unknown
      Storage.prototype[name] = function (this: Storage, ...args: string[]) {
        if (args[0] === 'munora.loginEmail') throw new DOMException('blocked', 'SecurityError')
        return original.apply(this, args)
      } as never
    }
  })
  for (const checked of [true, false]) {
    await page.goto('/login')
    await page.getByLabel('이메일').fill(owner.email)
    await page.getByLabel('비밀번호').fill(owner.password)
    await page.getByLabel('아이디 저장').setChecked(checked)
    await page.getByRole('button', { name: '로그인', exact: true }).click()
    await page.waitForURL((url) => url.pathname === '/')
    await page.goto('/more')
    await page.getByRole('button', { name: '로그아웃' }).click()
    await page.waitForURL((url) => url.pathname === '/login')
  }
})
