import { defineConfig, devices } from '@playwright/test'
import { checkE2eEnv, webServerEnv } from './support/env.ts'

// 환경 변수가 없거나 원격 주소면 여기서 던져 실행 자체를 실패시킨다(건너뛰지 않는다).
checkE2eEnv()

const CI = (process.env.CI ?? '') !== ''
const PORT = 5173
const BASE_URL = `http://127.0.0.1:${PORT}`

// 웹은 실행마다 새로 빌드한 뒤 미리보기로 띄운다. 기존 서버는 재사용하지 않으므로 오래된 빌드를 시험하지 않는다.
// 빌드 환경은 E2E_* 값에서 만든 VITE_ 두 개뿐이고, 서버 키는 빼고 넘긴다.
export default defineConfig({
  testDir: '.',
  testMatch: '*.e2e.ts',
  // 결과 폴더는 저장소 루트에 둔다(.gitignore와 CI 업로드 경로가 같다)
  outputDir: '../test-results',
  timeout: 120_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  reporter: [
    ['list'],
    ['html', { outputFolder: '../playwright-report', open: 'never' }],
  ],
  use: {
    baseURL: BASE_URL,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
    // 로컬은 설치된 Chrome을 쓴다. CI는 워크플로가 설치한 Playwright chromium을 쓴다.
    channel: CI ? undefined : 'chrome',
  },
  webServer: {
    command: `pnpm -F @munora/web build && pnpm -F @munora/web exec vite preview --host 127.0.0.1 --port ${PORT} --strictPort`,
    url: BASE_URL,
    reuseExistingServer: false,
    timeout: 240_000,
    env: webServerEnv(),
    stdout: 'ignore',
    stderr: 'pipe',
  },
})
