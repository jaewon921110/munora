# 초대 링크 미리 확인과 오류 안내 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 쓸 수 없는 초대 링크는 열자마자 안내하고, 오류 문구를 눈에 띄게 하고, 확인 메일 링크 오류를 로그인 화면에서 설명한다.

**Architecture:** 로그인 전 호출 가능한 읽기 전용 RPC `invite_check`(마이그레이션 `0010`)를 세션 스토어가 감싸고, 초대 화면이 열릴 때 부른다. 인증 오류 해시는 Supabase 클라이언트 생성 전에 순수 함수로 읽어 한 번만 꺼내 쓰는 모듈 변수에 둔다. 스타일은 `App.vue` 공통 `.alert`만 고친다.

**Tech Stack:** Supabase Postgres + pgTAP, Vue 3 + Pinia + vue-router, Vitest(노드 환경, DOM 없음).

**Spec:** `docs/superpowers/specs/2026-12-07-invite-precheck-design.md`

## Global Constraints

- RPC: `public.invite_check(p_token text) returns boolean`, `security definer`, `set search_path = ''`, `anon`·`authenticated`에 실행 권한. 예외를 던지지 않는다. 이메일·업체·역할을 돌려주지 않는다. 잠금 없음.
- 참 조건: 토큰 해시 일치 초대 존재 + `accepted_at is null` + `expires_at > now()` + 업체 `status`가 `'suspended'` 아님.
- 원문 `error_description`은 화면에 넣지 않는다. 토큰은 로그·제목·문구에 넣지 않는다(기존 규칙).
- 확인 호출 실패 시 입력칸을 보인다(안전한 쪽으로 열림, 최종 판단은 `invite_accept`).
- 화면 문구는 `messages.ts`의 `UI`·`ERROR_MESSAGES` 객체에만 둔다.
- 글자색 대비 WCAG AA 4.5:1 이상.
- 원격(스테이징) 반영은 사용자 승인 뒤 `supabase db push --remote`.

## Review Focus

- 앞뒤 공백·아주 긴 문자열·`null` 토큰 → 거짓, 오류 없음 (Task 1 테스트에 포함).
- 확인 RPC가 오류를 돌려주거나 던짐 → `checkInvite`가 `null`, 화면은 입력칸 (Task 2 테스트).
- 로그인한 상태로 쓸 수 없는 링크를 염 → 안내와 함께 로그인 링크 대신 홈 링크 (Task 2 화면 단계).
- 정상 로그인 해시(`#access_token=…`)·`error_code` 없는 `#error=…` → 성공 해시는 건드리지 않고, 코드 없는 오류는 일반 문구 (Task 3 테스트).
- 오류가 없을 때 빈 경고 상자가 보임 → `.alert:empty` 숨김 (Task 4).

---

### Task 1: `invite_check` RPC (마이그레이션 0010)

**Files:**
- Create: `supabase/migrations/0010_invite_check.sql`
- Test: `supabase/tests/database/09_invite_check.sql`

**Interfaces:**
- Produces: `public.invite_check(p_token text) returns boolean` — 웹에서 `supabase.rpc('invite_check', { p_token })`.

- [ ] **Step 1: pgTAP 테스트 작성** — 08 파일 방식(`tests.make_user`, `tests.as_user`, `tests.as_anon`, `tests.as_service`, `set_config('t.*')`)을 따른다. 시험 데이터: 업체 `chk-co`(사장 1명), 업체 `chk-sus`(사장 1명). 사장이 `invite_create`로 토큰 4개(t_pending, t_accept, t_expire, t_sus)를 만든다. 피초대자가 t_accept를 수락한다. service로 t_expire의 `expires_at = now() - interval '1 second'`, `chk-sus`의 `status = 'suspended'`로 바꾼다. 그 뒤 `tests.as_anon()`에서:
  - `is(public.invite_check(t_pending), true, '대기 초대는 참')`
  - `is(public.invite_check(t_accept), false, '수락한 초대는 거짓')`
  - `is(public.invite_check(t_expire), false, '만료·취소한 초대는 거짓')`
  - `is(public.invite_check(t_sus), false, '정지 업체 초대는 거짓')`
  - `is(public.invite_check('없는토큰'), false, ...)`, `is(public.invite_check(''), false, ...)`, `is(public.invite_check(null), false, ...)`, `is(public.invite_check(' ' || t_pending), false, '앞에 공백이 있으면 거짓')`, `is(public.invite_check(repeat('a', 10000)), false, ...)`
  - `function_returns('public', 'invite_check', array['text'], 'boolean')`
  - `tests.as_user(사장)` 상태에서도 `invite_check(t_pending)`이 참 (authenticated 권한).

- [ ] **Step 2: 실패 확인** — Run: `pnpm db:test` (로컬 Docker 필요. 없으면 CI의 `db` 작업). Expected: `invite_check` 함수 없음으로 FAIL.

- [ ] **Step 3: `0010_invite_check.sql` 작성** — 위 Global Constraints의 시그니처와 참 조건. 해시는 기존 `private.invite_hash(p_token)`을 쓴다. `p_token`이 `null`이거나 빈 문자열이면 바로 거짓. 기존 마이그레이션처럼 `revoke all ... from public` 뒤 `grant execute ... to anon, authenticated`. 파일 머리에 목적 한 줄 주석.

- [ ] **Step 4: 통과 확인** — Run: `pnpm db:reset` 후 `pnpm db:test`. Expected: 모든 파일 PASS(기존 00~08 포함).

- [ ] **Step 5: Commit** — `feat(db): 로그인 전 초대 확인 RPC invite_check`

### Task 2: 초대 화면이 열릴 때 확인

**Files:**
- Modify: `apps/web/src/stores/session.ts` (`checkInvite` 추가, return 객체에 노출)
- Modify: `apps/web/src/pages/InviteAcceptPage.vue`
- Modify: `apps/web/src/messages.ts` (`UI.invite`에 문구 추가)
- Test: `apps/web/src/stores/session.test.ts`

**Interfaces:**
- Consumes: Task 1의 `invite_check` RPC.
- Produces: `useSession().checkInvite(token: string): Promise<boolean | null>` — 참/거짓은 RPC 결과, 호출 오류나 예외·불리언 아닌 응답은 `null`. 로그인 여부와 무관하게 부른다.

- [ ] **Step 1: 스토어 테스트 작성** (`describe('checkInvite')`, 기존 `h.rpc` 목 사용)
  - `h.rpc`가 `{ data: true, error: null }` → `true`, 호출 인자 `('invite_check', { p_token: 'tok' })`
  - `{ data: false, error: null }` → `false`
  - `{ data: null, error: { message: 'x' } }` → `null`
  - `h.rpc`가 reject → `null`
  - `{ data: 'yes', error: null }` → `null`
- [ ] **Step 2: 실패 확인** — Run: `pnpm test apps/web/src/stores/session.test.ts`. Expected: `checkInvite is not a function`으로 FAIL.
- [ ] **Step 3: `checkInvite` 구현** — 위 Interfaces 규칙 그대로.
- [ ] **Step 4: 통과 확인** — 같은 명령, PASS.
- [ ] **Step 5: 문구 추가** — `UI.invite`에 다음을 정확히 넣는다.
  - `checking: '초대를 확인하는 중…'`
  - `unusable: '이 초대는 사용할 수 없습니다. 이미 사용됐거나 만료·취소된 초대입니다. 초대한 사람에게 새 링크를 요청해 주세요.'`
  - `toLogin: '로그인 화면으로'`, `toHome: '홈으로'`
- [ ] **Step 6: 화면 연결** — `InviteAcceptPage.vue`에 `status = ref<'checking' | 'usable' | 'unusable'>('checking')`. `onMounted`에서 `checkInvite(token)`이 `false`면 `'unusable'`, 그 밖(`true`·`null`)은 `'usable'`. `'checking'`: 제목·힌트 아래 `<p role="status">{{ UI.invite.checking }}</p>`만. `'unusable'`: 제목 아래 `<p role="alert" class="alert">{{ UI.invite.unusable }}</p>`와 `RouterLink` 하나(로그인 상태면 `/`·`toHome`, 아니면 `/login`·`toLogin`). 입력칸·수락 버튼·기존 alert/status 문단은 `'usable'`일 때만.
- [ ] **Step 7: 전체 확인** — Run: `pnpm verify`. Expected: lint·typecheck·test·check:keys 모두 통과.
- [ ] **Step 8: Commit** — `feat(web): 초대 화면을 열 때 사용 가능 여부 확인`

### Task 3: 확인 메일 링크 오류 안내

**Files:**
- Create: `apps/web/src/lib/authRedirect.ts`
- Create: `apps/web/src/lib/authRedirect.test.ts`
- Modify: `apps/web/src/lib/supabase.ts` (클라이언트 생성 전에 해시 읽기)
- Modify: `apps/web/src/messages.ts` (`AUTH_REDIRECT_MESSAGES`, 기본 문구)
- Modify: `apps/web/src/pages/LoginPage.vue`

**Interfaces:**
- Produces:
  - `parseAuthRedirectError(hash: string): string | null` — 해시에 `error` 또는 `error_code`가 있으면 `error_code`(없으면 `'unknown'`), 아니면 `null`.
  - `captureAuthRedirectError(): void` — `location.hash`를 파싱해 코드가 있으면 모듈 변수에 두고 `history.replaceState`로 해시를 지운다. `window`가 없으면 아무것도 안 함.
  - `takeAuthRedirectMessage(): string` — 저장된 코드의 문구를 돌려주고 비운다. 없으면 `''`.
  - `messages.ts`: `AUTH_REDIRECT_MESSAGES: Record<string, string>`, `AUTH_REDIRECT_DEFAULT: string`.

- [ ] **Step 1: 테스트 작성** (`authRedirect.test.ts`)
  - `parseAuthRedirectError('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid')` → `'otp_expired'`
  - `parseAuthRedirectError('#error=access_denied')` → `'unknown'`
  - `parseAuthRedirectError('#access_token=abc&type=signup')` → `null`
  - `parseAuthRedirectError('')` → `null`
  - 문구 선택: `otp_expired` → `AUTH_REDIRECT_MESSAGES.otp_expired`, 모르는 코드 → `AUTH_REDIRECT_DEFAULT`, 두 번째 `takeAuthRedirectMessage()`는 `''` (전역 `location`·`history`를 `vi.stubGlobal`로 흉내).
- [ ] **Step 2: 실패 확인** — Run: `pnpm test apps/web/src/lib/authRedirect.test.ts`. Expected: 모듈 없음으로 FAIL.
- [ ] **Step 3: 구현** — 문구는 정확히:
  - `AUTH_REDIRECT_MESSAGES = { otp_expired: '확인 링크가 만료됐거나 이미 사용됐습니다. 이미 확인했다면 로그인해 주세요.' }`
  - `AUTH_REDIRECT_DEFAULT = '인증 링크를 처리하지 못했습니다. 다시 로그인해 주세요.'`
  `supabase.ts`에서 `createClient` 호출 **앞에** `captureAuthRedirectError()`.
- [ ] **Step 4: 통과 확인** — 같은 명령, PASS.
- [ ] **Step 5: 로그인 화면 연결** — `LoginPage.vue`의 `const error = ref(takeAuthRedirectMessage())`. 제출하면 기존처럼 비워진다.
- [ ] **Step 6: 전체 확인** — Run: `pnpm verify`. PASS.
- [ ] **Step 7: Commit** — `feat(web): 확인 메일 링크 오류를 로그인 화면에 안내`

### Task 4: 오류 문구 강조

**Files:**
- Modify: `apps/web/src/App.vue` (`.alert` 블록)

- [ ] **Step 1: 스타일 변경** — `.alert`: 글자 `#b42318`, 배경 `#fef3f2`, 테두리 `1px solid #b42318`, `border-radius: 8px`, `padding: 10px 12px`, 굵기 600 유지. `.alert:empty { display: none; }`. (`#b42318` on `#fef3f2` 대비 약 6:1.)
- [ ] **Step 2: 전체 확인** — Run: `pnpm verify`, `pnpm -F @munora/web build`. PASS.
- [ ] **Step 3: Commit** — `style(web): 오류 문구를 상자로 강조`

### Task 5: 마무리 확인

- [ ] **Step 1:** 로컬 Supabase가 켜지면 `pnpm db:reset` → `pnpm db:test`, `pnpm dev`로 브라우저 확인(쓸 수 없는 초대, 확인 실패 시 입력칸, `/#error=access_denied&error_code=otp_expired` 진입 시 로그인 화면 문구, 오류 상자, 모바일 폭). 로컬 Docker가 없으면 이 단계는 CI와 스테이징 확인으로 대신하고 그렇게 기록한다.
- [ ] **Step 2:** 설계 문서 상태를 "구현됨"으로 바꾸고 커밋.
- [ ] **Step 3:** 병합·푸시·스테이징 반영(`0010`)은 각각 사용자 승인 뒤.
