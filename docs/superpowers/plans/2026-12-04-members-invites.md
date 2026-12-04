# 재가입 차단(F1)과 구성원·초대 관리 화면 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 구성원이 제거되면 그 업체의 대기 초대를 모두 만료시키고, `/members` 화면에서 구성원과 초대를 관리한다.

**Architecture:** DB는 `0009` 마이그레이션 하나(삭제 트리거, `invite_revoke`, `member_list`, `invite_accept` 잠금 순서). 웹은 Pinia 스토어에 모든 동작과 권한 판단을 두고, 페이지는 표시와 확인 창만 맡는다. 새 npm 의존성은 없다.

**Tech Stack:** Supabase(Postgres, pgTAP), Vue 3 + TypeScript + Pinia + Vue Router, Vitest, `@munora/schema`

**Spec:** `docs/superpowers/specs/2026-12-04-invite-revocation-design.md`

## Global Constraints

- `0001`–`0008` 마이그레이션은 수정하지 않는다. `create or replace`는 기존 grant를 유지한다.
- 새 함수는 `security definer set search_path = ''`. 새 public RPC는 `public, anon`에서 revoke하고 `authenticated`에만 grant한다. 트리거 함수는 누구에게도 grant하지 않는다.
- `supabase login/link`, `--remote`/`--linked`, `db push`, `git push`, 원격 저장소 생성, 병합 금지. 로컬 DB(`pnpm db:reset`, `pnpm db:test`)만 쓴다. 서비스 키는 읽거나 출력하거나 저장하지 않는다.
- 역할 규칙: 사장은 4개 역할 전부, 관리자는 `counselor`·`staff`만, 그 밖은 없음. 서버가 최종 통제한다.
- 화면 문구는 `apps/web/src/messages.ts`에만 둔다. 터치 크기 44px 이상, 모든 입력에 label, 결과는 `role="status"`/`role="alert"`.
- 커밋 메시지 끝: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`

## Review Focus

- 제거와 초대 수락이 동시에 일어난다 → 교착 없이, 제거가 끝난 뒤의 수락은 `invalid invite` (Task 1 Step 5)
- 화면을 열어 둔 사이 권한을 잃었거나 대상이 이미 처리됐다 → 오류를 보여 주고 목록을 다시 읽는다 (Task 3)
- 버튼을 연달아 누른다 → 요청은 한 번만 간다 (Task 3)
- 중지된 업체 → 목록은 보이고 모든 변경 컨트롤이 꺼진다 (Task 3)
- 긴 이메일, 375px 폭 → 가로 스크롤 없이 줄바꿈되고, 복사 API가 안 되면 링크를 직접 선택할 수 있다 (Task 4 Step 3)

---

### Task 0: 브랜치와 기존 변경 커밋

- [ ] **Step 1:** `git switch -c feat/members-invites`
- [ ] **Step 2:** `pnpm db:reset && pnpm db:test && pnpm verify` → `Tests=417` PASS, 웹 91 passed
- [ ] **Step 3:** 두 커밋으로 나눈다.
  - `fix: 보안 스캔 지적 반영(감사 열람·권한 세트·길이·건수 상한·중지 동결·가입 안내)` — `supabase/`, `apps/web/`, `docs/environments.md`
  - `docs: 구성원·초대 관리 설계와 계획` — `docs/superpowers/`

### Task 1: DB — 제거 시 초대 만료, 잠금 순서

**Files:**
- Create: `supabase/migrations/0009_invite_revocation.sql`, `supabase/tests/database/08_invite_revocation.sql`
- Modify: `supabase/tests/database/05_invitations.sql` (6-e 뒤)

**Interfaces:**
- Produces: 트리거 함수 `private.expire_invites_on_removal()` (`after delete on public.memberships for each row`), 감사 action `invite.expire_all` (entity `invitation`, detail `{"count": n}`, 만료 건수 0이면 기록 없음). `public.invite_accept(text) returns uuid` 시그니처와 오류 문자열은 그대로.

- [ ] **Step 1: 실패하는 테스트** — `07_limits_and_suspension.sql`과 같은 틀(`begin; select no_plan(); … rollback;`, `tests.make_user`, `tests.as_user`, `tests.as_service`). 업체 `rev-co`(owner, 다른 owner 없음)와 `rev-bb`. 토큰은 `set_config('t.t1', public.invite_create(...), true)`로 잡는다.

| 상황 | 단언 |
|---|---|
| `x`에게 초대 t1·t2, `x`가 t2 수락, 사장이 `x` 제거, `x`가 t1 수락 | `throws_ok(…, 'P0001', 'invalid invite')` |
| 제거 전에 `other@rev.test`로 만든 t3 — `x`가 `auth.users.email`을 그 주소로 바꾸고 수락 | `invalid invite` |
| 제거 전에 `second@rev.test`로 만든 t4를 다른 계정이 수락 | `invalid invite` |
| 제거 뒤 `x`에게 새로 만든 초대 | `lives_ok` |
| `rev-bb`의 대기 초대 | 여전히 `expires_at > now()` |
| 수락된 초대 행의 `expires_at` | 제거 전 값 그대로 |
| `rev-co`의 `audit_log` | `invite.expire_all` 1건, `detail->>'count'`가 만료 건수 |
| 직원 계정을 `delete from auth.users`(연쇄 삭제) | 그 뒤 업체의 대기 초대 0건 |

- [ ] **Step 2:** `pnpm db:test` → `08`의 `invalid invite` 단언들이 FAIL(`caught: no exception`)
- [ ] **Step 3: `0009`에 구현** — 트리거: `update public.invitations set expires_at = now() where tenant_id = old.tenant_id and accepted_at is null and expires_at > now()`, 건수 > 0이면 `private.audit`. `invite_accept`는 `0004`의 본문을 그대로 옮기고 잠금 부분만 바꾼다: ① 토큰 해시로 `tenant_id`만 잠금 없이 조회(없으면 `invalid invite`) ② 업체 행 `for update`로 `status` 읽기 ③ 초대 행 `for update` ④ 이후 검사는 같은 순서. `0004` 본문과 `diff --strip-trailing-cr`로 비교해 잠금 부분만 다른지 확인한다.
- [ ] **Step 4: 기존 테스트 맞추기** — `05_invitations.sql` 6-e에서 관리자를 제거하면 `aa`의 대기 초대가 모두 만료된다. 6-e 단언 뒤에 `tests.as_service()`로 `tok_cost`, `tok_staff2` 행의 `expires_at`을 `now() + interval '7 days'`로 되살리고, 이유(6-i·6-j는 작성자 권한 검사를 시험)를 주석으로 남긴다. `pnpm db:reset && pnpm db:test` → 전부 PASS
- [ ] **Step 5: 동시성 확인(수동, 커밋하지 않음)** — `docker exec -i supabase_db_munora psql -U postgres` 두 세션. 로컬에 업체·구성원·대기 초대를 만들고, A가 트랜잭션에서 `member_remove` 후 `pg_sleep(5)` 뒤 commit, 그 사이 B가 `invite_accept`. 기대: B는 대기했다가 `invalid invite`, `deadlock detected` 없음. 끝나면 `pnpm db:reset`.
- [ ] **Step 6: 커밋** `feat(db): 구성원 제거 시 대기 초대 만료`

### Task 2: DB — `invite_revoke`, `member_list`

**Files:**
- Modify: `supabase/migrations/0009_invite_revocation.sql`, `supabase/tests/database/08_invite_revocation.sql`

**Interfaces:**
- Produces:
  - `public.invite_revoke(p_invitation uuid) returns void` — 오류 `forbidden`, `invalid invite`; 감사 `invite.revoke` (detail `{email, role}`)
  - `public.member_list() returns table (user_id uuid, email text, display_name text, role text, created_at timestamptz)` — `created_at, user_id` 오름차순, 오류 `forbidden`

- [ ] **Step 1: 실패하는 테스트**

| 호출 | 단언 |
|---|---|
| 관리자가 `staff` 초대 취소 → 그 토큰 수락 | `lives_ok` 후 `invalid invite`, 감사 `invite.revoke` 1건 |
| 관리자가 `owner` 초대 취소 | `forbidden` |
| `{"members": true}`만 받은 영업팀이 취소 | `forbidden` |
| 다른 업체의 초대 id, 이미 취소한 id, 수락된 id | 각각 `invalid invite` |
| 중지 업체의 사장이 취소 | `forbidden` |
| 사장의 `member_list()` | 자기 업체 인원수만큼, 이메일 일치, 다른 업체 사용자 0건 |
| `members` 없는 시공팀의 `member_list()` | `forbidden` |
| 중지 업체 사장의 `member_list()` | `lives_ok` |
| `tests.as_anon()`으로 두 RPC | `42501` |

- [ ] **Step 2:** `pnpm db:test` → FAIL (`function … does not exist`)
- [ ] **Step 3: 구현** — `invite_revoke`: `private.require_members()` → 자기 업체의 대기 행 `for update`(없으면 `invalid invite`) → `private.covers_role(role)`와 `invite_create`와 같은 `private.assert_no_escalation` → `expires_at = now()` → 감사. `member_list`: `private.current_tenant()`가 있고 `private.has_perm('members')`일 때만, `memberships` ⋈ `auth.users` ⟕ `profiles`. 반환 열 이름과 겹치므로 열은 모두 별칭으로 한정한다.
- [ ] **Step 4:** `pnpm db:reset && pnpm db:test` → 전부 PASS
- [ ] **Step 5: 커밋** `feat(db): 초대 취소와 구성원 목록 RPC`

### Task 3: 웹 — 권한, 라우트, 스토어

**Files:**
- Modify: `apps/web/src/stores/session.ts`, `session.test.ts`, `apps/web/src/router.ts`, `router.test.ts`, `apps/web/src/messages.ts`
- Create: `apps/web/src/stores/members.ts`, `members.test.ts`

**Interfaces:**
- Consumes: Task 2의 RPC 두 개, 기존 `member_set_role(p_user, p_role)`, `member_remove(p_user)`, `invite_create(p_email, p_role)`
- Produces:
  - `SessionMembership`에 `canManageMembers: boolean`, `suspended: boolean` 추가. 조회 select: `role, tenant_id, perms, tenants(name, status), perm_sets(perms)`; `effectivePerm(…, 'members')`
  - 라우트 `{ path: '/members', name: 'members', requiresAuth: true }` — 비로그인 `/login`, 소속 없음 `/no-membership`, 권한 없음 `/`
  - `assignableRoles(actor: Role): Role[]`
  - `useMembers()`: `members: Member[]` (`{userId, email, displayName: string | null, role}`), `invites: PendingInvite[]` (`{id, email, role, expiresAt}`), `loading`, `busy`, `error: string`, `inviteLink: string`, `canEdit(role: Role, userId?: string): boolean`, `load()`, `setRole(userId, role)`, `remove(userId)`, `invite(email, role)`, `revoke(id)` — 모두 `Promise<void>`

- [ ] **Step 1: 실패하는 테스트** (mock 방식은 `session.test.ts`를 따른다. 기존 `toEqual` 멤버십 단언에는 두 필드를 더한다)

```ts
// session.test.ts
it('덮어쓰기 > 권한 세트 > 역할 순으로 canManageMembers를 정한다')
//  staff + perms {members:true} → true; admin + perm_sets {perms:{members:false}} → false; owner → true
it("업체 status가 'suspended'면 suspended가 true다")
// router.test.ts
it('members 권한이 없으면 /members는 /로 보낸다')   // role 'staff' → '/'
it('members 권한이 있으면 /members를 연다')          // role 'owner' → '/members'
it('비로그인 /members는 /login으로 보낸다')
// members.test.ts
it('assignableRoles: 사장 4개, 관리자 counselor·staff, 그 밖 없음')
it('canEdit: 본인 행, 담당 밖 역할, 중지 업체는 false')
it('load는 member_list와 대기 초대(미수락·미만료)를 읽는다') // is('accepted_at', null), gt('expires_at', 지금)
it('remove 뒤에는 구성원과 초대를 모두 다시 읽는다')
it('invite는 링크를 `${location.origin}/invite/<token>`으로 만들고 목록을 다시 읽는다') // origin은 vi.stubGlobal
it('실패하면 안내 문구를 error에 넣고 목록을 다시 읽는다')   // rpc error 'forbidden' → ERROR_MESSAGES.forbidden
it('처리 중에 다시 부르면 요청이 한 번만 간다')
it("'too many pending invitations'를 안내 문구로 바꾼다")
```

- [ ] **Step 2:** `pnpm test` → 새 테스트 FAIL
- [ ] **Step 3: 구현** — `messages.ts`에 추가: `'too many pending invitations': '대기 중인 초대가 50건입니다. 필요 없는 초대를 취소해 주세요.'`, `'invalid role'`(`'bad role'`과 같은 문구), `UI.titles.members: '구성원 관리 | MUNORA'`, `UI.home.manageMembers: '구성원 관리'`. 스토어는 session 스토어처럼 안내 문구로 바꿔 보관하고, 동작은 `busy`로 한 번에 하나만 실행한다. 새 `invite`를 시작할 때 `inviteLink`를 비운다.
- [ ] **Step 4:** `pnpm verify` → PASS
- [ ] **Step 5: 커밋** `feat(web): 구성원 관리 권한·라우트·스토어`

### Task 4: 웹 — `/members` 화면

**Files:**
- Create: `apps/web/src/pages/MembersPage.vue`
- Modify: `apps/web/src/pages/HomePage.vue`, `apps/web/src/messages.ts` (`UI.members`), `apps/web/src/App.vue` (필요한 목록 행 스타일만)

**Interfaces:**
- Consumes: `useMembers()`, `assignableRoles`, `session.membership`, `ROLE_LABELS`

- [ ] **Step 1: 구현** — 설계의 화면 스케치와 "동작" 목록 그대로. `.screen`·`.card`·`.segmented`·`.field`를 재사용, 확인 창은 `window.confirm`.
  - 제목 "구성원 관리", 전환 "구성원"/"초대", 홈으로 가는 링크, 본인 행에 "(나)"
  - 확인 문구: `` `${이름}님의 역할을 ${역할}(으)로 바꿀까요?` ``, `` `${이름}님을 제거할까요? 대기 중인 초대도 모두 취소됩니다.` ``, `` `${이메일} 초대를 취소할까요?` ``. 역할 변경을 취소하면 `select` 값을 되돌린다. 이름은 `displayName ?? email`.
  - 초대: "대기 중 N / 50", "초대 링크 (지금만 볼 수 있음)" + 읽기 전용 입력 + "복사", 만료일 "M월 D일까지", 빈 목록 "대기 중인 초대가 없습니다"
  - 중지: "중지된 업체입니다. 지금은 조회만 할 수 있습니다." 모든 변경 컨트롤 `disabled`
  - 홈: `session.membership?.canManageMembers`일 때만 "구성원 관리" `RouterLink`
- [ ] **Step 2:** `pnpm verify && pnpm -F @munora/web build` → PASS
- [ ] **Step 3: 로컬 브라우저 확인** — `.claude/launch.json`이 없으면 `pnpm -F @munora/web dev`(5173)로 만들고 `preview_start`. psql에서 `select tests.as_service(); select public.tenant_create('화면 시험', 'ui-test', 'owner@ui.test');`의 토큰으로 `/invite/<token>` 가입(시험용 비밀번호는 즉석에서 만들고 보고에 적지 않는다). 확인: 초대 생성·복사·취소, 두 번째 계정 수락 → 역할 변경 → 제거 → 대기 초대 0건, 시공팀 계정의 `/members`는 `/`, 375px 폭에서 긴 이메일 줄바꿈, 키보드만으로 조작, 콘솔 오류 없음. 스크린샷을 남긴다.
- [ ] **Step 4: 커밋** `feat(web): 구성원·초대 관리 화면`

### Task 5: 최종 검증

- [ ] **Step 1:** `pnpm db:reset && pnpm db:test && pnpm verify && pnpm -F @munora/web build` → 전부 PASS
- [ ] **Step 2:** 브랜치 전체 diff를 코드·보안 리뷰(`ecc:code-review`, `ecc:security-review`)하고 화면 접근성을 점검(`ecc:accessibility`)한다. Critical·High는 고치고 다시 Step 1.
- [ ] **Step 3:** claude-security 변경분 스캔은 비용이 커서 실행 전에 사용자에게 묻는다.
- [ ] **Step 4:** `docs/superpowers/specs/2026-12-04-invite-revocation-design.md` 상태를 "구현됨"으로 바꾸고 커밋. 병합·푸시는 하지 않고 보고한다.
