// 여러 시험이 함께 쓰는 화면 조작
import { expect, type Page } from '@playwright/test'
import type { Owner } from './api.ts'

export const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'

// 직원 로그인
export async function signIn(page: Page, owner: Pick<Owner, 'email' | 'password'>): Promise<void> {
  await page.goto('/login')
  await page.getByLabel('이메일').fill(owner.email)
  await page.getByLabel('비밀번호').fill(owner.password)
  await page.getByRole('button', { name: '로그인', exact: true }).click()
  await page.waitForURL((url) => url.pathname === '/')
}

// 상담 한 건을 만들고 상담 상세 화면에 머문다. 상담 id를 돌려준다.
export async function newConsult(page: Page, customer: string): Promise<string> {
  await page.goto('/consults')
  await page.getByRole('button', { name: '새 상담', exact: true }).click()
  await page.getByLabel('고객 이름').fill(customer)
  await page.getByLabel('연락처').fill('010-0000-0000')
  await page.getByRole('button', { name: '만들기', exact: true }).click()
  await page.waitForURL(new RegExp(`/consults/${UUID}$`))
  await expect(page.getByText('아직 사진이 없습니다.', { exact: true })).toBeVisible()
  return new URL(page.url()).pathname.split('/')[2]
}

// 문 추가에서 시험 상품을 고른다. 시트가 닫히면 앱이 새 문의 위치 이름 칸으로 초점을 옮기는데, 닫힘 이벤트는 늦게(다음 화면 갱신 때) 온다.
// 그 전에 폭을 채우면 글자가 위치 이름 칸에 들어가 견적이 계산되지 않으므로, 초점이 옮겨진 뒤에 돌아온다.
export async function addDoor(page: Page): Promise<void> {
  await page.getByRole('button', { name: '문 추가', exact: true }).click()
  await page.getByRole('button', { name: /^E2E 시험 문 [\d,]+원$/ }).click()
  await expect(page.getByLabel('위치 이름', { exact: true })).toBeFocused()
}

// 상담에서 새 견적안을 만들고 문 1개를 넣는다. 견적 id를 돌려준다. 상담 화면에서 시작해 견적 화면에서 끝난다.
export async function newQuoteWithDoor(page: Page, owner: Owner): Promise<string> {
  await page.getByRole('button', { name: '새 견적안', exact: true }).click()
  await page.waitForURL(new RegExp(`/quotes/${UUID}$`))
  const quoteId = new URL(page.url()).pathname.split('/')[2]
  await addDoor(page)
  await page.getByLabel('가로 실측', { exact: true }).fill('900')
  await page.getByLabel('세로 실측', { exact: true }).fill('2100')
  await expect.poll(() => quoteJson(owner, quoteId)).toContain(owner.productId)
  await expectQuoteSaved(page)
  return quoteId
}

// 견적 화면은 저장이 끝나기 전에 나가면 확인 창(beforeunload)을 띄운다. 서명 받기 단추가 켜지면 저장이 끝난 것이다.
export async function expectQuoteSaved(page: Page): Promise<void> {
  await expect(page.getByRole('button', { name: '지금 서명받기', exact: true })).toBeEnabled()
}

export async function quoteJson(owner: Owner, quoteId: string): Promise<string> {
  const rows = (await owner.get(`/rest/v1/quotes?id=eq.${quoteId}&select=input`)) as { input: unknown }[]
  return JSON.stringify(rows[0]?.input ?? null)
}

// 견적을 다시 열면 문 카드는 접혀 있다. 펼쳐야 입력 칸이 보인다.
export async function expandDoor(page: Page): Promise<void> {
  const head = page.locator('#door-0-head')
  await expect(head).toBeVisible()
  if ((await head.getAttribute('aria-expanded')) === 'false') await head.click()
}
