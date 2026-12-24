# PWA 설치 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** MUNORA를 홈 화면에 설치해 주소창 없이 쓰고, 모든 화면에서 홈으로 돌아올 수 있게 한다.

**Architecture:** 정적 manifest와 PNG 아이콘을 `apps/web/public/`에 두고 `index.html`에서 연결한다. 홈 링크는 `HomeLink.vue` 하나를 만들어 링크가 없는 다섯 화면에 넣는다.

**Tech Stack:** Vue 3, vue-router, Vite, Playwright(이미 있음).

**Spec:** `docs/superpowers/specs/2026-12-24-p5-pwa-install-design.md`

## Global Constraints

- 새 의존성, 빌드 플러그인, 서비스 워커를 넣지 않는다.
- `apps/web/public/_headers`는 바꾸지 않는다(`default-src 'self'`가 manifest를 허용한다).
- manifest 값: `id`·`start_url`·`scope` `/`, `name`·`short_name` `MUNORA`, `lang` `ko`, `display` `standalone`, `background_color`·`theme_color` `#ffffff`.
- 안내에 오프라인에서 열린다고 쓰지 않는다.
- 커밋은 사용자가 승인한 때만 한다. push·PR·병합·배포는 각각 따로 승인받는다.

## Review Focus

- 아이콘 경로를 잘못 적으면 SPA 폴백이 200 `text/html`을 돌려줘 조용히 깨진다 → 형식과 PNG 폭을 확인한다(Task 1).
- 설치한 앱을 처음 열 때 로그아웃 상태면 로그인 화면이 나와야 한다(Task 1).
- 표시 이름이 없는 사용자의 프로필 화면에서 홈 링크는 제자리로 돌아온다 → 링크를 숨긴다(Task 2).
- 휴대폰 폭에서 링크를 누를 수 있어야 한다(높이 44px 이상, Task 2).
- 업체 정보에서 저장 전에 홈을 누르면 입력이 사라진다. 설계에서 받아들였으므로 시험하지 않는다.

## 시험 실행 방법

로컬 DB `munora`는 원래 폴더와 다른 세션이 같이 쓰므로 건드리지 않는다(`db reset` 금지). 이름과 포트를 바꾼 별도 스택에서 돌린다. 이 시험은 Edge 함수가 필요 없다.

1. Docker Desktop을 켜고 `pnpm install`.
2. `supabase/config.toml`을 시험 동안만 바꾼다: `project_id = "munora-e2e"`, `[api] port = 54521`, `[db] port = 54522`, `shadow_port = 54520`.
3. `pnpm exec supabase start`
4. 같은 셸에서 `pnpm exec supabase status -o env`의 `API_URL`·`PUBLISHABLE_KEY`·`SECRET_KEY`를 `E2E_SUPABASE_URL`·`E2E_PUBLISHABLE_KEY`·`E2E_SECRET_KEY`에 넣는다. 값은 출력하지 않는다.
5. `pnpm exec playwright test -c e2e/playwright.config.ts "pwa\.e2e\.ts"` (`pwa`만 쓰면 작업 폴더 이름 `p5-pwa`에 걸려 전부 돈다)
6. 끝나면 `pnpm exec supabase stop --no-backup`을 **먼저** 하고, 그다음 `git restore supabase/config.toml`. 순서가 바뀌면 `stop --no-backup`이 기존 `munora` 스택의 데이터를 지운다.

---

### Task 1: manifest와 아이콘

**Files:**
- Create: `scripts/make-icons.ts`, `apps/web/public/manifest.webmanifest`, `apps/web/public/icons/{icon-192,icon-512,icon-maskable-512,apple-touch-icon}.png`
- Modify: `apps/web/index.html`(`<head>`), `docs/superpowers/plans/2026-12-23-p5-data-migration.md`(Task 2), `docs/superpowers/plans/2026-12-03-saas-roadmap.md`(5단계 행)
- Test: `e2e/pwa.e2e.ts`

**Interfaces:**
- Produces: `e2e/pwa.e2e.ts`(Task 2가 시험을 덧붙인다).

- [ ] **Step 0: 설계·계획 커밋(승인된 경우)** — `docs/superpowers/specs/2026-12-24-p5-pwa-install-design.md`와 이 파일. `docs: PWA 설치 설계와 구현 계획`
- [ ] **Step 1: 실패하는 시험 작성**

```ts
import { expect, test } from '@playwright/test'

test('manifest가 연결되고 아이콘이 모두 PNG로 받아진다', async ({ page, request }) => {
  await page.goto('/login')
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest')
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#ffffff')

  const manifest = await (await request.get('/manifest.webmanifest')).json()
  expect(manifest).toMatchObject({
    id: '/', name: 'MUNORA', short_name: 'MUNORA', lang: 'ko', start_url: '/', scope: '/',
    display: 'standalone', background_color: '#ffffff', theme_color: '#ffffff',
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
```

- [ ] **Step 2: 실패 확인** — 위 "시험 실행 방법". 기대: `link[rel="manifest"]`를 찾지 못해 FAIL.
- [ ] **Step 3: `scripts/make-icons.ts` 작성 후 실행** — `@playwright/test`의 `chromium.launch({ channel: 'chrome' })`로 `apps/web/public/munora-symbol.svg`를 흰 바탕 가운데에 그려 스크린샷으로 저장한다. 로고 폭 / 캔버스 폭: `icon-192`·`icon-512` 0.78, `icon-maskable-512` 0.56(안전 영역), `apple-touch-icon`(180) 0.72. 실행: `pnpm exec tsx scripts/make-icons.ts`. 네 파일을 열어 로고가 잘리지 않았는지 본다.
- [ ] **Step 4: manifest와 `index.html` 태그** — manifest의 `icons[].src`는 `/icons/…`, `type`은 `image/png`. `index.html`에 `<link rel="manifest" href="/manifest.webmanifest">`, `<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">`, `<meta name="theme-color" content="#ffffff">`.
- [ ] **Step 5: 통과 확인** — 같은 명령. 기대: 1 passed.
- [ ] **Step 6: 직원 안내** — 데이터 이전 체크리스트 Task 2의 **권한** 항목 아래에 추가한다.

```markdown
- [ ] **설치(직원 각자):** `https://munora-eei.pages.dev`를 연다. Android Chrome은 메뉴의 `앱 설치`(또는 `홈 화면에 추가`), iPhone Safari는 공유 → `홈 화면에 추가`. iPhone 홈 화면 앱은 Safari와 저장 공간이 달라 한 번 더 로그인한다. **확인:** MUNORA 아이콘으로 열면 주소창 없이 홈이 보인다.
- [ ] **설치한 앱 확인(사장):** 서명 견적서 `인쇄`와 정산 `CSV 받기`를 해 본다. 안 되면 기기와 증상을 적어 둔다.
```

- [ ] **Step 7: 로드맵** — 5단계 행에 PWA 설치의 설계·계획 파일 이름과 상태(설계 승인, 구현 중)를 적는다.
- [ ] **Step 8: 커밋(승인된 경우)** — `git status`에 `supabase/config.toml`이 없는지 확인한 뒤 `feat(web): 홈 화면 설치용 manifest와 아이콘`

### Task 2: 홈 링크

**Files:**
- Create: `apps/web/src/components/HomeLink.vue`
- Modify: `apps/web/src/messages.ts`(`UI.common`), `apps/web/src/pages/{ConsultsPage,SchedulePage,PricingPage,CompanyPage,ProfilePage}.vue`
- Test: `e2e/pwa.e2e.ts`

**Interfaces:**
- Produces: `HomeLink.vue`(props 없음), `UI.common.home: '홈'`.

- [ ] **Step 1: 실패하는 시험 덧붙이기** — import에 `addMember, prepareOwner`(`./support/api.ts`), `signIn`(`./support/ui.ts`)을 더한다.

```ts
test('링크로 홈에 돌아간다(375px)', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const owner = await prepareOwner()
  await signIn(page, owner)
  for (const path of ['/consults', '/schedule', '/settings/pricing', '/settings/company', '/profile']) {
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
```

- [ ] **Step 2: 실패 확인** — 기대: 첫 시험이 `/consults`에서 링크를 찾지 못해 FAIL. 둘째는 지금도 통과한다(회귀 방지용).
- [ ] **Step 3: `HomeLink.vue`** — `VendorsPage.vue`의 `.back` 링크(`to="/"`, `←`는 `aria-hidden`)와 스타일을 따르고 `min-width: 44px`를 둔다. 글자는 `UI.common.home`.
- [ ] **Step 4: 다섯 화면에 넣기** — `<main>`의 첫 자식으로 둔다. `ProfilePage.vue`는 `section.card` 앞에 두고 `session.membership?.displayName`이 있을 때만 보인다. 거래처·정산·구성원 화면의 기존 링크는 그대로 둔다.
- [ ] **Step 5: 통과 확인** — `pwa` 시험 3 passed. 이어서 `pnpm verify`와 `pnpm -F @munora/web build`가 오류 없이 끝난다.
- [ ] **Step 6: 커밋(승인된 경우)** — `git status`에 `supabase/config.toml`이 없는지 확인한 뒤 `feat(web): 설치한 앱에서 홈으로 돌아가는 링크`

## PR 전 마지막 확인

- [ ] `ecc:code-review`로 브랜치 변경분을 검토하고 지적을 처리한다.
- [ ] `claude-security` 변경분 스캔. 시간과 토큰이 들므로 사용자가 동의한 뒤에 한다.

## 배포 뒤 (구현 범위 밖)

PR의 CI(E2E 전체 포함) 통과 → 병합 승인 → 운영 화면 확인(Claude) → 실기기 설치·인쇄·CSV(사용자, 체크리스트 Task 2).
