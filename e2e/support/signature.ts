import { expect, type Page } from '@playwright/test'

// 획 세 개를 서명 칸 안에 그린다(칸 크기의 비율로 좌표를 잡는다)
export async function drawSignature(page: Page): Promise<void> {
  const pad = page.getByRole('img', { name: '서명 칸' })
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
