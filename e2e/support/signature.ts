import { expect, type Page } from '@playwright/test'

// 획 세 개를 서명 칸 안에 그린다(칸 크기의 비율로 좌표를 잡는다)
export async function drawSignature(page: Page): Promise<void> {
  const pad = page.getByRole('application', { name: '서명 칸' })
  await expect(pad).toBeVisible()
  const box = await pad.boundingBox()
  if (box === null) throw new Error('서명 칸의 위치를 알 수 없다')
  for (const ratio of [0.3, 0.5, 0.7]) {
    const y = box.y + box.height * ratio
    await page.mouse.move(box.x + box.width * 0.2, y)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width * 0.8, y, { steps: 12 })
    await page.mouse.up()
  }
}

// 마우스 없이 서명한다: 초점 → 스페이스로 펜을 대고 화살표로 긋고 다시 뗀다(WCAG 2.1.1)
export async function signWithKeyboard(page: Page): Promise<void> {
  const pad = page.getByRole('application', { name: '서명 칸' })
  await expect(pad).toBeVisible()
  await pad.focus()
  await page.keyboard.press(' ')
  await expect(page.getByText('펜을 댔습니다', { exact: true })).toBeAttached()
  for (const key of [...Array(12).fill('ArrowRight'), ...Array(5).fill('ArrowUp'), ' ']) await page.keyboard.press(key)
  await expect(page.getByText('펜을 뗐습니다', { exact: true })).toBeAttached()
}
