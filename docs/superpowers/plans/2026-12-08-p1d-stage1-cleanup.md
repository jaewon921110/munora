# p1d 단계 1 미룬 항목 정리 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** p1c 리뷰에서 미룬 항목 중 사용자가 믿는 값과 실제 동작이 어긋나는 것을 고쳐, 단계 2 전에 가격 설정 화면을 믿을 수 있게 한다.

**Architecture:** DB 마이그레이션 `0013` 하나(빈 any 조건 거부, 경고 기준 ≤ 상한)와 웹 앱 두 묶음(스토어의 알림·설정 저장, 화면의 정액↔정률 전환·설정 칸 검사)이다. 서버 제약이 진실이고, 화면 검사는 같은 규칙을 먼저 보여 주는 안내다.

**Tech Stack:** Supabase Postgres(pgTAP), Vue 3 `<script setup>`, Pinia, vitest. 브랜치 `feat/p1d-cleanup`.

**Spec:** `docs/superpowers/specs/2026-12-07-catalog-pricing-design.md` §3·§7. 근거 목록은 PR #3 본문(https://github.com/jaewon921110/munora/pull/3)의 Rulings·deferred minors와 최종 리뷰 지적이다. 사용자가 2026-12-08 범위를 "미룬 항목 정리"로 골랐다.

> **변경(2026-12-08, 최종 리뷰 뒤 사용자 결정):** "할인 경고 기준 ≤ 상한" 규칙은 뺐다. 엔진의 경고는 프로모션+상담자 할인 합계 기준이고 상한은 상담자 할인만 자르므로 두 값은 서로 독립이다. 아래 Task 1의 `pricing_settings_warn_le_max`와 Task 3의 `settingsError`·`settingsWarnOverMax`는 구현했다가 제거됐다. Review Focus 4도 해당 없다.

## Global Constraints

- 문구는 `apps/web/src/messages.ts`의 `UI`·`ERROR_MESSAGES`에 둔다. 오류는 `messageFor` 방식이다.
- 마이그레이션은 새 파일 `supabase/migrations/0013_stage1_cleanup.sql`만 추가한다. 0011·0012는 고치지 않는다(이미 스테이징에 반영됨).
- 스테이징 DB 반영(`db push --remote`)은 사용자 승인 뒤에만 한다. `--include-seed`는 원격에 쓰지 않는다.
- `pnpm verify`(lint, vue-tsc, vitest, check:keys)와 `pnpm db:test`(pgTAP)가 모두 통과해야 한다.
- 커밋 꼬리말은 실제 작성 모델을 적는다(`Co-Authored-By: Claude <Model> <noreply@anthropic.com>`).

## Review Focus

1. 스테이징에 이미 규칙을 어기는 행(빈 any, 경고 > 상한)이 있으면 마이그레이션이 실패하면 안 된다. 먼저 고치고 나서 제약을 건다(Task 1).
2. 같은 실패가 두 번 연달아 나면 낭독기가 두 번 읽어야 한다(Task 2, `alert` 재낭독 시험).
3. 실패 바로 뒤 다른 칸의 저장 성공이 실패 알림을 지우면 안 된다(Task 2).
4. 상한을 현재 경고 기준보다 낮게 바꿀 때도 막아야 한다. 경고 기준을 올릴 때만이 아니다(Task 3, 두 방향 시험).
5. 설정을 읽지 못했는데 행은 있는 업체에서 저장하면 "이미 있는 항목" 대신 저장되고, 화면 값이 DB 행과 같아야 한다(Task 2).

---

### Task 1: DB — 빈 any 조건 거부, 경고 기준 ≤ 상한

**Files:**
- Create: `supabase/migrations/0013_stage1_cleanup.sql`
- Create: `supabase/tests/database/13_stage1_cleanup.sql`

**Interfaces:**
- Produces: `private.valid_when(jsonb, boolean)`가 `{"match":"any","conds":[]}`를 거짓으로 본다. 제약 이름은 `pricing_settings_warn_le_max`(`discount_warn_pct <= max_discount_pct`)이고 위반 시 SQLSTATE `23514`이다.

- [ ] **Step 1: pgTAP 시험 작성** (`10_catalog.sql`의 준비 방식: `tests.make_user`, `tests.as_user`, 업체·멤버십 insert를 그대로 따른다)
  - `throws_ok(insert promo_rules ... "when" = '{"match":"any","conds":[]}', '23514', ...)`: 빈 any 프로모션 거부
  - `throws_ok(insert auto_items ... 빈 any ..., '23514', ...)`: 빈 any 자동 항목 거부
  - `lives_ok(insert promo_rules ... '{"match":"all","conds":[]}')`: 빈 all은 그대로 허용
  - `lives_ok(insert promo_rules ... '{"match":"any","conds":[{"type":"always"}]}')`: 줄이 있는 any 허용
  - `throws_ok(insert pricing_settings (max_discount_pct, discount_warn_pct) values (30, 40), '23514', ...)`
  - 행을 (50, 20)으로 넣은 뒤 `throws_ok(update ... set max_discount_pct = 10, '23514', ...)`: 상한을 낮추는 방향도 막힌다
  - `lives_ok(update ... set discount_warn_pct = 50)`: 같으면 허용
- [ ] **Step 2: 실패 확인.** Run: `pnpm db:reset; pnpm db:test`. Expected: 새 파일의 빈 any·경고>상한 항목 FAIL.
- [ ] **Step 3: `0013_stage1_cleanup.sql` 작성.** 순서는 다음과 같다.
  1. 기존 행 정리: `auto_items`·`promo_rules`에서 `"when"->>'match' = 'any' and jsonb_array_length("when"->'conds') = 0`인 행을 `jsonb_set("when", '{match}', '"all"')`로 바꾼다(화면이 보여 주던 "항상 적용"과 같은 뜻). `pricing_settings`는 `discount_warn_pct > max_discount_pct`이면 `discount_warn_pct = max_discount_pct`로 둔다.
  2. `create or replace function private.valid_when`: 0011 본문과 같고, `match = 'any'`이면서 `conds`가 빈 배열일 때 false를 내는 줄 하나만 더한다. 서명·`immutable`·`search_path`·권한은 0011과 같게 둔다.
  3. `alter table public.pricing_settings add constraint pricing_settings_warn_le_max check (discount_warn_pct <= max_discount_pct)`.
  - 파일 머리 주석에 이유(엔진 `some([])`은 거짓, 화면은 "항상 적용")와 PR #3 근거를 한 줄씩 적는다.
- [ ] **Step 4: 통과 확인.** Run: `pnpm db:reset; pnpm db:test`. Expected: 모든 pgTAP 파일 PASS(0011·0012 기존 시험 포함).
- [ ] **Step 5: Commit** `fix(db): 빈 any 조건 거부·할인 경고 기준은 상한 이하`

### Task 2: 스토어 — 실패 알림 분리, 적용 실패 알림 지우기, 설정 저장 복구

**Files:**
- Modify: `apps/web/src/stores/pricing.ts` (`tell`·`say` 근처 119-142, `queued` 319-350, `saveSettings` 507-524)
- Modify: `apps/web/src/pages/PricingPage.vue` (status 줄 117-122 옆)
- Test: `apps/web/src/stores/pricing.test.ts`

**Interfaces:**
- Produces: 스토어 반환값에 `alertText: Ref<string>`이 생긴다. `tell(text)`는 이제 `announce`가 아니라 `alertText`에 적는다. `say`는 `announce`만 다룬다. `reset`(업체 전환)은 두 값을 모두 비운다.

- [ ] **Step 1: 실패하는 시험 작성** (`pricing.test.ts`의 기존 가짜 supabase와 `vi.useFakeTimers` 방식을 따른다. 끝에 `vi.useRealTimers()`를 부른다)
  - `'실패 알림은 alertText로 가고 뒤이은 성공이 지우지 않는다'`: 쓰기 A 실패 → `alertText === '입력값이 허용 범위를 벗어났습니다.'`. 쓰기 B 성공 후 100ms 진행 → `announce === '저장했습니다.'`, `alertText`는 그대로다.
  - `'같은 실패가 두 번이면 alertText를 비웠다가 다시 적는다'`: 같은 실패 두 번 → 두 번째 직후 `alertText === ''`, 100ms 뒤 같은 문구.
  - `'쓰기가 성공하면 적용 실패 알림이 사라진다'`: `publish` 실패로 `publishError`가 채워진 뒤 `update` 성공 → `publishError === ''`. 쓰기 실패이면 `publishError`는 남는다.
  - `'설정 행이 이미 있으면 insert 23505 뒤 update하고 다시 읽는다'`: `settings`가 null이고 insert가 `{code:'23505'}`를 돌려줌 → update 호출, 다시 읽은 행(예: `max_discount_pct: 40`)이 `store.settings`에 들어감, 결과 true, `alertText === ''`.
  - 기존 시험 174행(`announce`가 실패 문구)은 `alertText`로 바꾼다.
- [ ] **Step 2: 실패 확인.** Run: `pnpm --filter ./apps/web exec vitest run src/stores/pricing.test.ts`. Expected: 새 시험 FAIL.
- [ ] **Step 3: 구현**
  - `alertText` ref를 추가하고 `tell`은 `say`와 같은 비웠다-다시-적기(100ms, 자기 타이머)로 바꾼다. 성공 `say`가 실패 타이머를 취소하지 않게 타이머를 따로 둔다.
  - `queued`: `changed && mine === epoch`이면 `publishError.value = ''`로 둔다.
  - `saveSettings`: insert 오류의 `code === '23505'`이면 같은 patch로 update하고, `select('*').eq('tenant_id', tenantId).single()`로 다시 읽어 `settings.value`를 채운다. 다른 오류는 지금처럼 throw한다.
  - `PricingPage.vue`: status 줄 바로 뒤에 `<div role="alert" class="sr-only">{{ store.alertText }}</div>`를 둔다(`sr-only`는 이미 있는 클래스).
- [ ] **Step 4: 통과 확인.** Run: `pnpm verify`. Expected: PASS.
- [ ] **Step 5: Commit** `fix(web): 실패 알림을 따로 알리고, 적용 실패 알림 지우기, 설정 저장 복구`

### Task 3: 화면 — 정액↔정률 전환 값 초기화, 경고 기준·상한 검사

**Files:**
- Modify: `apps/web/src/lib/pricing.ts` (`SettingsRow` 근처에 함수 추가)
- Modify: `apps/web/src/components/pricing/RuleCell.vue` (`onKind` 76-86)
- Modify: `apps/web/src/components/pricing/SettingsTab.vue` (머리 주석 8-9, 칸 저장 함수)
- Modify: `apps/web/src/messages.ts` (`UI.pricing`)
- Test: `apps/web/src/lib/pricing.test.ts`

**Interfaces:**
- Consumes: Task 1의 `pricing_settings_warn_le_max`(서버가 최종 판단, 거절은 `23514` → 기존 문구).
- Produces: `settingsError(row: SettingsRow): string | null`. `discount_warn_pct > max_discount_pct`이면 `UI.pricing.settingsWarnOverMax`, 아니면 null이다.

- [ ] **Step 1: 실패하는 시험 작성** (`lib/pricing.test.ts`)
  - `settingsError({...DEFAULT_SETTINGS, max_discount_pct: 30, discount_warn_pct: 40})` → `'할인 경고 기준은 상담자 할인율 상한보다 클 수 없습니다.'`
  - `settingsError({...DEFAULT_SETTINGS, max_discount_pct: 30, discount_warn_pct: 30})` → `null`
  - `settingsError(DEFAULT_SETTINGS)` → `null`
- [ ] **Step 2: 실패 확인.** Run: `pnpm --filter ./apps/web exec vitest run src/lib/pricing.test.ts`. Expected: FAIL (`settingsError` 없음).
- [ ] **Step 3: 구현**
  - `messages.ts`: `UI.pricing.settingsWarnOverMax: '할인 경고 기준은 상담자 할인율 상한보다 클 수 없습니다.'`
  - `lib/pricing.ts`: `settingsError`.
  - `SettingsTab.vue`: 칸 하나를 저장하기 전에 `settingsError({...current, [k]: v})`를 본다. 문구가 있으면 저장하지 않고, 그 칸에 기존 칸 오류 방식(`aria-invalid` + `aria-describedby` 오류 문구)으로 보인 뒤 `revert(k)`한다. 다른 칸을 고쳐 규칙을 다시 만족하면 오류를 지운다. 머리 주석의 "교차 규칙은 서버가 판단"을 "화면이 먼저 막고 서버 제약(0013)이 최종 판단"으로 고친다.
  - `RuleCell.vue` `onKind`: 정액↔정률을 바꾸면 값은 항상 0이다(`promoKindPatch(kind, 0)`). 주석을 "단위가 바뀌면 값의 뜻이 바뀌므로 0으로 둔다(p1c 판정 3을 p1d에서 바꿈, 자동 항목 percent 경계 처리와 같음)"로 고친다.
- [ ] **Step 4: 통과 확인.** Run: `pnpm verify`. Expected: PASS.
- [ ] **Step 5: 브라우저 확인**(로컬 Supabase, p1c Task 8과 같은 준비, 끝나면 임시 env 파일 삭제):
  - 상한 30, 경고 40 입력 → 저장 안 됨, 칸 오류 문구, 요청 0건.
  - 정액 30,000 → 정률 전환 → 값 0%.
  - `role=alert` 영역이 하나 있고 평소에는 비어 있다(실패·성공 순서는 Task 2 단위 시험이 맡는다. 화면에서 -1은 요청 전에 막혀 서버 실패를 만들 수 없다).
- [ ] **Step 6: Commit** `fix(web): 정액·정률 전환 시 값 0, 할인 경고 기준·상한 검사`
