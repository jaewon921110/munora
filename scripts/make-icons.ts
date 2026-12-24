// 홈 화면 아이콘 PNG를 로고에서 만든다. 로고를 바꿨을 때만: pnpm exec tsx scripts/make-icons.ts
import { mkdir, readFile } from 'node:fs/promises'
import { chromium } from '@playwright/test'

// [파일, 한 변(px), 로고 폭 / 캔버스 폭]. maskable은 기기가 가장자리를 잘라내므로 더 작게 그린다.
const ICONS: [string, number, number][] = [
  ['icon-192', 192, 0.78],
  ['icon-512', 512, 0.78],
  ['icon-maskable-512', 512, 0.56],
  ['apple-touch-icon', 180, 0.72],
]

const logo = `data:image/svg+xml;base64,${(await readFile('apps/web/public/munora-symbol.svg')).toString('base64')}`
await mkdir('apps/web/public/icons', { recursive: true })

const browser = await chromium.launch({ channel: 'chrome' })
const page = await browser.newPage()
for (const [name, size, ratio] of ICONS) {
  await page.setViewportSize({ width: size, height: size })
  await page.setContent(
    `<body style="margin:0;height:100vh;display:grid;place-items:center;background:#fff"><img src="${logo}" style="width:${ratio * 100}vw"></body>`,
  )
  await page.screenshot({ path: `apps/web/public/icons/${name}.png` })
}
await browser.close()
