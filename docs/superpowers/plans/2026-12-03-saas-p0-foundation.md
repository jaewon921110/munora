# 단계 0 기반 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 새 저장소에 업체(테넌트) 구조·멤버십·권한 틀·감사 기록·초대 가입·로그인 화면을 만들고, **업체 격리를 모든 표에 자동으로 증명하는 시험 틀**과 CI를 갖춘다.

**Architecture:** pnpm 워크스페이스(`apps/web` Vue 3 화면, `packages/schema` 공용 타입). 서버는 Supabase(Postgres) 마이그레이션 + pgTAP 시험. 모든 업무 표에 `tenant_id`를 두고 RLS와 복합 외래키로 격리한다. 현재 업체·역할·권한은 JWT가 아니라 **멤버십 조회 함수**로 구해 변경이 즉시 반영된다.

**Tech Stack:** pnpm, TypeScript(strict), Vue 3 + Vite + Pinia + Vue Router, Vitest + @vue/test-utils, ESLint, Supabase CLI(개발 의존성), Postgres + pgTAP, GitHub Actions, Cloudflare Pages.

**Spec:** `docs/superpowers/specs/2026-12-03-saas-redesign-design.md` (§5, §6, §9, §12, §14, §15, §16 단계 0). 로드맵: `docs/superpowers/plans/2026-12-03-saas-roadmap.md`.

## Global Constraints

- 새 저장소(제품명 MUNORA(무노라), 폴더 경로 `D:\git_workspace\doorflow`는 그대로 둔다)에서 작업한다. 기존 `jungmun-studio` 저장소는 건드리지 않는다. 경로는 사용자가 바꿀 수 있다.
- TypeScript `strict: true`. 화면에서 `v-html` 금지(ESLint 규칙 `vue/no-v-html: error`).
- 역할 값은 정확히 `owner`, `admin`, `counselor`, `staff`.
- 권한 키(초기 14개, 순서 고정): `cost, sign, end_consult, end_done, reopen, delete, delete_signed, crew, view_all, edit_all, members, settings, stats, finance`.
- 역할 기본 권한: `cost, sign, end_consult, reopen, delete, crew` → owner·admin·counselor. `view_all, edit_all, end_done, delete_signed, members, settings, stats, finance` → owner·admin. staff는 전부 거짓.
- 유효 권한 우선순위: 사장 항상 참 → 사람별 `memberships.perms` 덮어쓰기 → `perm_sets.perms` → 역할 기본값.
- 모든 `public` 업무 표는 `tenant_id uuid not null`, RLS 사용, 다른 업무 표를 가리키는 외래키는 `(tenant_id, id)` 복합키.
- DB 도우미 함수는 `private` 스키마, `security definer`, `set search_path = ''`. 정책에서는 `(select auth.uid())` 형태로 호출.
- 오픈 때 사용자는 업체 1곳만: `memberships(user_id)` 유니크 인덱스(주석에 "다중 업체 지원 시 제거").
- 업체 타임존 기본 `Asia/Seoul`, 화면 문구는 한국어만(문구는 `apps/web/src/messages.ts`에 모은다).
- 비밀값은 화면 코드에 두지 않는다(공개 URL·anon 키만 `VITE_` 변수). 서비스 키는 저장소에 넣지 않는다.
- **원격 작업은 사용자 승인 뒤에만**: GitHub 저장소 생성·푸시, 스테이징 Supabase 프로젝트에 마이그레이션 반영, Cloudflare Pages 연결. 계정 생성·로그인·약관 동의는 사용자가 직접 한다.

## Review Focus

1. **다른 업체의 초대를 이미 받은 사용자가 또 수락**: 거부하고 "이미 다른 업체에 속해 있습니다"를 보여 준다(Task 7 시험).
2. **초대 토큰 만료·재사용·다른 이메일로 수락**: 모두 거부, 토큰은 해시로만 저장(Task 7 시험).
3. **업체에서 제거된 사용자가 이전 로그인 상태로 조회**: 즉시 0건(JWT 만료를 기다리지 않음)(Task 3 시험).
4. **사장이 1명뿐인 업체에서 사장 강등·제거**: 거부(사장 없는 업체 방지)(Task 5 시험).
5. **업체 이름·slug 이상값**: 빈 이름, 61자 이름, 대문자·공백·예약어(`admin`, `api`, `www`) slug는 거부(Task 3 시험).

---

## 파일 구조

```
doorflow/
├─ package.json, pnpm-workspace.yaml, tsconfig.base.json, eslint.config.js, .gitignore, .env.example
├─ .github/workflows/ci.yml
├─ scripts/check-perm-keys.ts            # TS 권한 키와 마이그레이션 키 목록 일치 검사
├─ packages/schema/src/{roles,permissions,index}.ts (+ *.test.ts)
├─ apps/web/                              # Vue 3 화면
│  └─ src/{main.ts,router.ts,messages.ts,lib/supabase.ts,stores/session.ts,pages/*.vue}
└─ supabase/
   ├─ config.toml
   ├─ migrations/{0001_tenants,0002_permissions,0003_audit,0004_invitations}.sql
   ├─ seed/{00_test_helpers.sql,10_isolation_fixtures.sql}
   └─ tests/database/{00_isolation_guard,01_isolation_behavior,02_tenants,03_permissions,04_audit,05_invitations}.sql
```

---

### Task 1: 저장소와 워크스페이스 뼈대

**Files:**
- Create: `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `eslint.config.js`, `.gitignore`, `.env.example`
- Create: `packages/schema/package.json`, `packages/schema/tsconfig.json`, `packages/schema/src/index.ts`
- Create: `apps/web/package.json`, `apps/web/tsconfig.json`, `apps/web/vite.config.ts`, `apps/web/index.html`, `apps/web/src/main.ts`, `apps/web/src/App.vue`

**Interfaces:**
- Produces: 루트 스크립트 `pnpm lint`, `pnpm typecheck`, `pnpm test`(전 워크스페이스 Vitest), `pnpm -F @munora/web dev`, `pnpm -F @munora/web build`. 패키지 이름 `@munora/schema`, `@munora/web`.

- [ ] **Step 1: 준비 확인** — `node -v`(22 이상), `docker --version`을 확인하고 `npm i -g pnpm`(또는 `corepack enable`)로 pnpm을 설치한다. 기본 경로의 새 폴더에서 `git init -b main`.
- [ ] **Step 2: 실패하는 시험** — `packages/schema/src/index.test.ts`: `import { ROLES } from './index'` 후 `expect(ROLES).toEqual(['owner','admin','counselor','staff'])`. `pnpm test`가 모듈 없음으로 실패하는지 확인.
- [ ] **Step 3: 구현** — 워크스페이스 설정과 두 패키지를 만들고, `packages/schema/src/roles.ts`에 `export const ROLES = ['owner','admin','counselor','staff'] as const; export type Role = typeof ROLES[number];`를 두고 `index.ts`에서 내보낸다. `apps/web`은 Vue 3 + Vite 최소 화면(`App.vue`가 "MUNORA" 텍스트 표시). ESLint는 `typescript-eslint`, `eslint-plugin-vue`, `vue/no-v-html: error`. `.env.example`에 `VITE_SUPABASE_URL=`, `VITE_SUPABASE_ANON_KEY=`(빈 값).
- [ ] **Step 4: 통과 확인** — `pnpm install && pnpm lint && pnpm typecheck && pnpm test`가 모두 성공하고, `pnpm -F @munora/web build`가 `apps/web/dist`를 만든다.
- [ ] **Step 5: 커밋** — `git add -A && git commit -m "chore: pnpm 워크스페이스·schema·web 뼈대"`

---

### Task 2: 로컬 Supabase와 DB 시험 환경

**Files:**
- Create: `supabase/config.toml`(`supabase init`), `supabase/seed/00_test_helpers.sql`, `supabase/tests/database/00_smoke.sql`
- Modify: `package.json`(스크립트·개발 의존성 `supabase`), `supabase/config.toml`(`[db.seed] sql_paths = ["./seed/*.sql"]`, `[auth.email] enable_confirmations = false`는 로컬만)

**Interfaces:**
- Produces: 스크립트 `pnpm db:start`(`supabase start`), `pnpm db:reset`(`supabase db reset`), `pnpm db:test`(`supabase test db`).
- Produces(시험 전용 SQL, `tests` 스키마, 시드 파일에서만 정의): `tests.make_user(p_email text) returns uuid`(auth.users에 최소 행 삽입 + profiles 행), `tests.as_user(p_user uuid) returns void`(`set local role authenticated`와 `request.jwt.claims`의 `sub` 설정), `tests.as_anon() returns void`, `tests.as_service() returns void`(역할 되돌림).

- [ ] **Step 1: 실패하는 시험** — `supabase/tests/database/00_smoke.sql`: `select plan(2); select has_table('auth','users'); select ok(tests.make_user('smoke@example.com') is not null, '시험용 사용자 생성'); select * from finish();`
- [ ] **Step 2: 실패 확인** — `pnpm db:start && pnpm db:test` → `tests.make_user` 없음으로 FAIL.
- [ ] **Step 3: 구현** — `00_test_helpers.sql`에 `create schema if not exists tests;`와 위 4개 함수. `make_user`는 `auth.users`에 `id, email, aud='authenticated', role='authenticated', instance_id`를 넣고 같은 id로 `public.profiles`가 있으면(Task 3 이후) 함께 만든다(그 전에는 profiles 부분 생략하도록 `to_regclass('public.profiles')` 확인).
- [ ] **Step 4: 통과 확인** — `pnpm db:reset && pnpm db:test`가 PASS.
- [ ] **Step 5: 커밋** — `git commit -m "chore: 로컬 Supabase·pgTAP 시험 환경과 시험 도우미"`

---

### Task 3: 테넌트 핵심 스키마와 현재 업체 함수

**Files:**
- Create: `supabase/migrations/0001_tenants.sql`, `supabase/tests/database/02_tenants.sql`

**Interfaces:**
- Produces(표): `public.tenants(id uuid pk default gen_random_uuid(), name text not null, slug text not null unique, status text not null default 'trial', trial_ends_at timestamptz, timezone text not null default 'Asia/Seoul', created_at timestamptz default now())`; `public.profiles(id uuid pk references auth.users on delete cascade, display_name text, created_at timestamptz default now())`; `public.memberships(tenant_id uuid references tenants, user_id uuid references auth.users on delete cascade, role text not null, perm_set_id uuid, perms jsonb not null default '{}', created_at timestamptz default now(), primary key (tenant_id, user_id))` + `unique (user_id)`; `public.platform_admins(user_id uuid pk references auth.users)`.
- Produces(함수, `private` 스키마): `private.current_tenant() returns uuid`, `private.my_role() returns text`, `private.is_platform_admin() returns boolean`(모두 `memberships`·`platform_admins`를 직접 조회, `stable`).
- 제약: `name` 길이 1~60, `slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'`이고 예약어(`admin, api, app, www, auth, static, assets, support, status`) 제외, `status in ('trial','active','suspended')`, `role in ('owner','admin','counselor','staff')`.
- RLS: `tenants` select = 자기 업체 또는 플랫폼 운영자, 쓰기 정책 없음(쓰기는 RPC로만). `memberships` select = 같은 업체. `profiles` select = 본인 또는 같은 업체 구성원, update = 본인만.

- [ ] **Step 1: 실패하는 시험** — `02_tenants.sql`에서 `tests.make_user`로 사용자 4명과 `service` 역할로 업체 2개(`aa-co`, `bb-co`)·멤버십을 만들고 다음을 단언한다.
  - 사용자 A(aa-co)로 `select count(*) from tenants` = 1, `from memberships` = A의 업체 구성원 수.
  - 사용자 B(bb-co)가 aa-co의 `memberships`를 조회하면 0건, aa-co id로 `insert into memberships` 시도는 `throws_ok`(42501).
  - **(Review Focus 3)** A의 멤버십 행을 service로 삭제한 직후, 같은 A 세션에서 `select count(*) from tenants` = 0.
  - **(Review Focus 5)** `throws_ok`: 이름 `''`, 이름 61자, slug `'AA'`, slug `'a b'`, slug `'admin'`, slug `'api'`.
  - `private.current_tenant()`는 멤버십 없는 사용자에게 `null`.
  - 같은 사용자에게 두 번째 멤버십 추가는 unique 위반(`throws_ok` 23505).
- [ ] **Step 2: 실패 확인** — `pnpm db:test` → 표 없음으로 FAIL.
- [ ] **Step 3: 구현** — 위 표·제약·함수·RLS를 `0001_tenants.sql`에 작성. 정책은 `private.current_tenant()`를 `(select …)`로 감싸 호출. `anon`에서 모든 표 권한 회수, `authenticated`에는 select만 부여(쓰기는 이후 RPC).
- [ ] **Step 4: 통과 확인** — `pnpm db:reset && pnpm db:test`가 PASS.
- [ ] **Step 5: 커밋** — `git commit -m "feat(db): tenants·profiles·memberships와 현재 업체 함수, RLS"`

---

### Task 4: 격리 시험 틀(모든 업무 표 자동 검사)

**Files:**
- Create: `supabase/seed/10_isolation_fixtures.sql`, `supabase/tests/database/00_isolation_guard.sql`, `supabase/tests/database/01_isolation_behavior.sql`

**Interfaces:**
- Produces(시험 전용, `tests` 스키마): 표 `tests.fixtures(table_name text primary key, insert_sql text not null)`. `insert_sql`은 `format()` 서식이며 `%1$L`에 업체 id가 들어가 해당 업체의 행 1개를 만든다. 이후 단계에서 새 업무 표를 만들 때 **반드시 이 표에 행을 추가해야** 가드 시험이 통과한다.
- Produces(가드가 강제하는 규칙, 이후 모든 마이그레이션이 지킴): `tenant_id` 열이 있는 `public` 표는 (a) RLS가 켜져 있고 (b) `tests.fixtures`에 등록돼 있고 (c) 다른 `tenant_id` 표를 가리키는 외래키는 `tenant_id`를 포함한다.

- [ ] **Step 1: 실패하는 시험(가드)** — `00_isolation_guard.sql`(`no_plan`): `information_schema.columns`에서 `tenant_id` 열을 가진 모든 `public` 표를 돌며 ① `relrowsecurity` 참, ② `tests.fixtures`에 등록, ③ `pg_constraint`의 외래키 중 대상 표도 `tenant_id`를 갖는 경우 키 열에 `tenant_id` 포함을 `ok()`로 단언. 이 시점에 표가 `memberships`뿐(`tenants`는 `tenant_id` 열 없음)이므로 `memberships` 등록 누락으로 실패한다.
- [ ] **Step 2: 실패하는 시험(동작)** — `01_isolation_behavior.sql`(`no_plan`): 업체 2개와 사용자 2명을 만들고, 등록된 표마다 service 역할로 업체 A·B의 행을 `tests.fixtures`로 삽입한 뒤, 사용자 B로 (1) `select count(*) from t where tenant_id = A` = 0, (2) A 업체 id로 같은 fixture 삽입 시 `42501` 또는 RLS 위반, (3) `update t set tenant_id = tenant_id where tenant_id = A` 영향 행 0, (4) `delete from t where tenant_id = A` 영향 행 0을 `ok()`로 단언. 동적 SQL은 `plpgsql` `do`/함수로 반복한다.
- [ ] **Step 3: 실패 확인** — `pnpm db:test` → 가드가 `memberships` 미등록으로 FAIL.
- [ ] **Step 4: 구현** — `10_isolation_fixtures.sql`에서 `tests.fixtures` 표를 만들고 `memberships`의 fixture(새 사용자를 `tests.make_user`로 만들어 `insert into memberships(tenant_id,user_id,role) values (%1$L, …, 'staff')`)를 등록. 이후 Task 3·5·6·7의 표는 만들 때마다 같은 파일에 fixture를 추가한다.
- [ ] **Step 5: 통과 확인** — `pnpm db:reset && pnpm db:test` PASS. 임시로 `tenant_id` 열이 있는 표를 RLS 없이 하나 만들어 가드가 **실패하는지** 확인하고 되돌린다(가드가 실제로 잡는다는 증거).
- [ ] **Step 6: 커밋** — `git commit -m "test(db): 업체 격리 가드·동작 시험 틀"`

---

### Task 5: 권한 틀과 구성원 관리 함수

**Files:**
- Create: `supabase/migrations/0002_permissions.sql`, `supabase/tests/database/03_permissions.sql`, `packages/schema/src/permissions.ts`, `packages/schema/src/permissions.test.ts`, `scripts/check-perm-keys.ts`
- Modify: `packages/schema/src/index.ts`, `package.json`(스크립트 `check:keys`), `supabase/seed/10_isolation_fixtures.sql`(`perm_sets` fixture 추가)

**Interfaces:**
- Produces(표): `public.perm_sets(tenant_id uuid not null, id uuid default gen_random_uuid(), name text not null, perms jsonb not null default '{}', primary key (tenant_id, id), unique (tenant_id, name))`. `memberships`에 `(tenant_id, perm_set_id)` → `perm_sets(tenant_id, id)` 복합 외래키 추가.
- Produces(`private`): `perm_keys() returns text[]`(마이그레이션 안에 `-- perm-keys:begin` … `-- perm-keys:end` 주석으로 키 14개 나열), `role_perm(p_role text, p_key text) returns boolean`, `has_perm(p_key text) returns boolean`(Global Constraints의 우선순위), `covers_role(p_target text) returns boolean`(내 역할이 대상 역할을 바꿀 자격이 있는지: owner는 전부, admin은 counselor·staff만, 그 외 거짓).
- Produces(RPC, `public`, security definer): `member_set_role(p_user uuid, p_role text) returns void`, `member_set_perms(p_user uuid, p_perms jsonb) returns void`, `member_remove(p_user uuid) returns void`, `perm_set_save(p_id uuid, p_name text, p_perms jsonb) returns uuid`, `perm_set_delete(p_id uuid) returns void`. 모두 `has_perm('members')` 필요, 위험 변경은 `covers_role`로 상승 차단, 사장이 1명뿐일 때 사장 강등·제거는 예외 `'last owner'`.
- Produces(TS): `PERMISSION_KEYS`(위 14개 `as const`), `type PermissionKey`, `rolePerm(role: Role, key: PermissionKey): boolean`, `effectivePerm(input: { role: Role; override?: Partial<Record<PermissionKey, boolean>>; set?: Partial<Record<PermissionKey, boolean>> }, key: PermissionKey): boolean`.

- [ ] **Step 1: 실패하는 시험(TS)** — `permissions.test.ts`: `PERMISSION_KEYS`가 Global Constraints 순서와 일치, `rolePerm('counselor','cost') === true`, `rolePerm('counselor','finance') === false`, `rolePerm('staff','crew') === false`, `effectivePerm({ role:'staff', set:{ crew:true } }, 'crew') === true`, 덮어쓰기가 세트보다 우선(`override:{crew:false}` + `set:{crew:true}` → false), `effectivePerm({ role:'owner', override:{ settings:false } }, 'settings') === true`.
- [ ] **Step 2: 실패하는 시험(DB)** — `03_permissions.sql`: ① `private.perm_keys()` 길이 14. ② 역할×키 기본값 표 전체를 `is(private.role_perm(r,k), expected)`로. ③ counselor에 `member_set_perms('{"finance":true}')` 후 `has_perm('finance')` 참, 사장은 덮어쓰기 거짓이어도 참. ④ 관리자가 사장을 강등 시도 → `throws_ok 'forbidden'`, 영업팀이 구성원 변경 시도 → `forbidden`. ⑤ 관리자가 자기에게 없는 권한을 다른 사람에게 부여 → `forbidden`(`has_perm` 없는 키는 거부). ⑥ **(Review Focus 4)** 사장 1명뿐인 업체에서 `member_set_role(owner→admin)`과 `member_remove(owner)` 모두 `'last owner'`. ⑦ 다른 업체 사용자의 `perm_set_save/delete` 영향 없음.
- [ ] **Step 3: 실패 확인** — `pnpm test`, `pnpm db:test` 모두 FAIL.
- [ ] **Step 4: 구현** — TS 모듈과 마이그레이션 작성. `scripts/check-perm-keys.ts`는 `0002_permissions.sql`의 marker 구간 키 목록을 읽어 `PERMISSION_KEYS`와 순서까지 비교하고 다르면 종료 코드 1. `perm_sets` fixture를 격리 시험 등록에 추가.
- [ ] **Step 5: 통과 확인** — `pnpm test && pnpm check:keys && pnpm db:reset && pnpm db:test` 모두 PASS(격리 시험이 `perm_sets`도 검사).
- [ ] **Step 6: 커밋** — `git commit -m "feat: 권한 틀(역할 기본값·사람별 덮어쓰기·권한 세트)과 구성원 관리 함수"`

---

### Task 6: 감사 기록(수정·삭제 불가)

**Files:**
- Create: `supabase/migrations/0003_audit.sql`, `supabase/tests/database/04_audit.sql`
- Modify: `supabase/migrations/0002_permissions.sql`은 **수정하지 말고** `0003`에서 `create or replace`로 구성원 RPC에 감사 호출을 추가, `supabase/seed/10_isolation_fixtures.sql`(`audit_log` fixture)

**Interfaces:**
- Produces(표): `public.audit_log(id bigint generated always as identity primary key, tenant_id uuid not null references tenants, actor uuid, action text not null, entity text not null, entity_id text, detail jsonb not null default '{}', at timestamptz not null default now())`.
- Produces: `private.audit(p_tenant uuid, p_action text, p_entity text, p_entity_id text, p_detail jsonb) returns void`(actor는 `auth.uid()`). 표에는 UPDATE·DELETE·TRUNCATE를 막는 트리거(예외 `'audit log is append-only'`)와 권한 회수. select 정책 = `has_perm('settings')`이고 같은 업체.
- 감사 대상(이 단계): `member_set_role`(action `member.role`), `member_set_perms`(`member.perms`), `member_remove`(`member.remove`), `perm_set_save`(`perm_set.save`), `perm_set_delete`(`perm_set.delete`).

- [ ] **Step 1: 실패하는 시험** — `04_audit.sql`: 구성원 역할 변경 한 번 뒤 `audit_log`에 해당 업체 행 1개(`action = 'member.role'`, `detail`에 이전·이후 역할), service 역할로도 `update`·`delete`·`truncate` 모두 예외 `audit log is append-only`, 다른 업체 사용자는 0건 조회, `settings` 권한 없는 영업팀은 0건 조회.
- [ ] **Step 2: 실패 확인** — FAIL(표 없음).
- [ ] **Step 3: 구현** — 마이그레이션과 fixture 추가. 감사 호출은 RPC 본문 끝(성공 직후)에서.
- [ ] **Step 4: 통과 확인** — `pnpm db:reset && pnpm db:test` PASS.
- [ ] **Step 5: 커밋** — `git commit -m "feat(db): 추가 전용 감사 기록과 구성원·권한 변경 기록"`

---

### Task 7: 업체 생성과 초대 가입

**Files:**
- Create: `supabase/migrations/0004_invitations.sql`, `supabase/tests/database/05_invitations.sql`, `scripts/tenant-create.ts`
- Modify: `supabase/seed/10_isolation_fixtures.sql`(`invitations` fixture), `package.json`(스크립트 `tenant:create`)

**Interfaces:**
- Produces(표): `public.invitations(tenant_id uuid not null, id uuid default gen_random_uuid(), email text not null, role text not null, token_hash text not null unique, expires_at timestamptz not null, accepted_at timestamptz, accepted_by uuid, created_by uuid, created_at timestamptz default now(), primary key (tenant_id, id))`. email은 소문자로 저장. 평문 토큰은 저장하지 않는다(sha256 해시).
- Produces(RPC): `public.invite_create(p_email text, p_role text) returns text` — `has_perm('members')`와 `covers_role(p_role)` 필요, 유효 7일, **평문 토큰을 한 번만 반환**. `public.invite_accept(p_token text) returns uuid`(업체 id) — 로그인한 사용자의 `auth.users.email`(소문자)과 초대 email이 같아야 하고 미만료·미사용이어야 하며, 성공 시 멤버십 생성·`accepted_at` 기록·감사 기록(`invite.accept`). `public.tenant_create(p_name text, p_slug text, p_owner_email text) returns text` — **플랫폼 운영자만**, 업체와 사장 초대를 만들고 평문 토큰 반환(`invite.create` 감사).
- 오류 문자열(화면이 한국어 문구로 매핑): `'forbidden'`, `'invalid invite'`(없음·만료·재사용·이메일 불일치를 구분하지 않고 동일), `'already member'`, `'bad role'`.
- Produces(스크립트): `pnpm tenant:create -- --name <이름> --slug <slug> --owner <이메일>`: 로컬에서 서비스 키로 `tenant_create`를 호출해 가입 링크 `…/invite/<token>`을 출력한다(서비스 키는 환경 변수 `SUPABASE_SERVICE_ROLE_KEY`로만 받고 저장·출력하지 않는다).

- [ ] **Step 1: 실패하는 시험** — `05_invitations.sql`:
  - 플랫폼 운영자만 `tenant_create` 성공, 일반 사용자는 `forbidden`.
  - 토큰으로 수락 → 멤버십 생성, 같은 토큰 재사용 → `invalid invite`(**Review Focus 2**).
  - 만료된 초대(`expires_at`을 과거로 갱신)와 다른 이메일 사용자의 수락 → `invalid invite`. DB에 평문 토큰이 없음(`token_hash <> token`).
  - **(Review Focus 1)** 이미 aa-co 구성원인 사용자가 bb-co 초대를 수락 → `already member`, 멤버십은 그대로.
  - `invite_create`: 영업팀은 `forbidden`, 관리자가 `owner` 초대 → `forbidden`(`covers_role`), 이메일은 소문자로 저장.
  - 다른 업체 사용자는 `invitations`를 조회 못함, 초대 목록 select는 `has_perm('members')` 필요.
- [ ] **Step 2: 실패 확인** — FAIL.
- [ ] **Step 3: 구현** — 마이그레이션 + 스크립트. 토큰은 `gen_random_bytes(32)`를 base64url로, 해시는 `encode(digest(token,'sha256'),'hex')`(`pgcrypto`는 `extensions` 스키마 함수 사용). `tests.make_user`로 플랫폼 운영자 시험 사용자를 만들 때는 `platform_admins`에 service 역할로 삽입.
- [ ] **Step 4: 통과 확인** — `pnpm db:reset && pnpm db:test` PASS(격리 시험이 `invitations`도 검사). 로컬에서 `pnpm tenant:create -- --name 시험업체 --slug test-co --owner owner@example.com`이 링크를 출력한다.
- [ ] **Step 5: 커밋** — `git commit -m "feat: 업체 생성과 초대 가입(토큰 해시·만료·재사용 방지)"`

---

### Task 8: 웹 앱 — 로그인·초대 수락·세션

**Files:**
- Create: `apps/web/src/lib/supabase.ts`, `apps/web/src/messages.ts`, `apps/web/src/router.ts`, `apps/web/src/stores/session.ts`, `apps/web/src/stores/session.test.ts`, `apps/web/src/router.test.ts`, `apps/web/src/pages/{LoginPage,InviteAcceptPage,NoMembershipPage,HomePage}.vue`
- Modify: `apps/web/src/main.ts`(Pinia·Router 등록), `apps/web/src/App.vue`(`<RouterView />`)

**Interfaces:**
- Consumes: `@munora/schema`의 `Role`, DB RPC `invite_accept`와 표 `memberships`·`tenants`.
- Produces: `supabase`(`createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY)`), `useSession()`(Pinia) — 상태 `user: { id: string; email: string } | null`, `membership: { tenantId: string; tenantName: string; role: Role } | null`, `ready: boolean`; 동작 `init(): Promise<void>`, `signIn(email: string, password: string): Promise<void>`, `signUp(email: string, password: string): Promise<void>`, `signOut(): Promise<void>`, `acceptInvite(token: string): Promise<void>`. 라우트 `/login`, `/invite/:token`, `/no-membership`, `/`(로그인+멤버십 필요). 가드: 세션 준비 전 대기, 비로그인은 `/login`, 로그인했지만 멤버십 없으면 `/no-membership`.
- `messages.ts`는 `ERROR_MESSAGES: Record<string, string>`에 `'invalid invite'` → "초대가 만료됐거나 이미 사용됐거나 다른 이메일로 보낸 초대입니다.", `'already member'` → "이미 다른 업체에 속해 있습니다." 등을 둔다.

- [ ] **Step 1: 실패하는 시험** — `session.test.ts`(supabase 클라이언트를 `vi.mock`): `init()`이 세션·멤버십을 채움, 멤버십 없으면 `membership === null`, `acceptInvite('t')`가 `rpc('invite_accept', { p_token: 't' })`를 호출하고 성공 후 멤버십을 다시 불러옴, 오류 `'invalid invite'`는 `ERROR_MESSAGES`의 문구로 던져짐, `signOut()`이 상태를 비움. `router.test.ts`: 비로그인 `/` → `/login`, 로그인+멤버십 없음 `/` → `/no-membership`, 로그인+멤버십 있음 `/` 통과.
- [ ] **Step 2: 실패 확인** — `pnpm test` FAIL.
- [ ] **Step 3: 구현** — 위 인터페이스대로. 페이지는 폼 라벨·오류 문구를 `messages.ts`에서 가져오고, 비밀번호 입력은 `type="password"`, 제출 중 버튼 비활성화, 오류는 `role="alert"`로 표시, 키보드로 모두 조작 가능. 초대 수락 페이지는 로그인 안 된 경우 같은 화면에서 가입/로그인 후 `acceptInvite` 호출.
- [ ] **Step 4: 통과 확인** — `pnpm lint && pnpm typecheck && pnpm test`와 `pnpm -F @munora/web build` 성공. 로컬 Supabase를 켠 뒤 `pnpm -F @munora/web dev`에서 Task 7의 링크로 초대 수락 → 홈에 업체 이름과 역할이 보이는 것을 직접 확인(Claude 쪽 브라우저 도구 사용 가능).
- [ ] **Step 5: 커밋** — `git commit -m "feat(web): 로그인·초대 수락·세션 스토어와 라우트 가드"`

---

### Task 9: CI와 배포 설정

**Files:**
- Create: `.github/workflows/ci.yml`, `docs/environments.md`, `apps/web/public/_headers`(기본 보안 헤더)
- Modify: `package.json`(`verify` 스크립트가 lint·typecheck·test·check:keys를 한 번에)

**Interfaces:**
- Produces: GitHub Actions 작업 2개 — `web`(pnpm install, `pnpm verify`, `pnpm -F @munora/web build`)와 `db`(`supabase/setup-cli` + `supabase start` + `supabase db reset` + `pnpm db:test`). 병합 조건: 두 작업 통과.
- Produces: `docs/environments.md` — 로컬·스테이징·운영 3환경 표(프로젝트 이름, 반영 방법, 승인 규칙), 스테이징·운영에 마이그레이션 반영 절차(`supabase link` → `supabase db push --dry-run` 결과를 사용자에게 보여 주고 승인 후 `supabase db push`).
- `_headers`: `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Content-Security-Policy`(기본 `default-src 'self'`, `connect-src 'self' https://*.supabase.co wss://*.supabase.co`, `img-src 'self' data: blob: https://*.supabase.co`, `style-src 'self' 'unsafe-inline'`).

- [ ] **Step 1: 실패하는 시험** — 워크플로가 의존하는 `pnpm verify`가 아직 없으므로 `pnpm verify`를 실행해 "스크립트 없음"으로 실패하는 것을 확인한다.
- [ ] **Step 2: 구현** — 스크립트·워크플로·문서·헤더 작성. 워크플로는 `pnpm/action-setup`, Node 22, 의존성 캐시 사용.
- [ ] **Step 3: 통과 확인** — 로컬에서 `pnpm verify`와 `pnpm db:reset && pnpm db:test`가 모두 PASS. `actionlint`가 있으면 워크플로 문법 검사.
- [ ] **Step 4: 커밋** — `git commit -m "ci: GitHub Actions와 환경 문서, 보안 헤더"`
- [ ] **Step 5: 사용자 승인 필요(원격)** — 사용자에게 다음을 요청한다. 승인되면 진행: ① GitHub 저장소 생성과 첫 푸시(`gh repo create`), ② CI 첫 실행 통과 확인.

---

### Task 10: 스테이징 배포와 단계 0 완료 확인

**Files:**
- Modify: `docs/environments.md`(실제 프로젝트 이름·URL 기록, 비밀값 제외)

**Interfaces:**
- Consumes: Task 9의 CI, 마이그레이션 4개, 웹 빌드.
- Produces: 스테이징에서 동작하는 로그인·초대 가입. 완료 보고서(통과한 시험 수, 스테이징 URL).

- [ ] **Step 1: 사용자 작업** — 사용자에게 안내: Supabase 스테이징 프로젝트 생성, Cloudflare Pages 프로젝트 생성(Git 연동, 빌드 `pnpm -F @munora/web build`, 출력 `apps/web/dist`, 환경 변수 `VITE_SUPABASE_URL`·`VITE_SUPABASE_ANON_KEY`). 비밀번호·키는 사용자가 직접 입력하고 저에게 전달하지 않는다(공개 URL과 anon 키만 필요).
- [ ] **Step 2: 승인 요청** — `supabase link` 후 `supabase db push --dry-run` 출력을 보여 주고, 승인을 받은 뒤 `supabase db push`(스테이징).
- [ ] **Step 3: 플랫폼 운영자 등록** — 사용자가 스테이징에서 본인 계정을 가입한 뒤, 승인 하에 그 사용자 id를 `platform_admins`에 넣는 SQL 한 줄을 사용자가 SQL 에디터에서 실행(저는 로그인하지 않는다).
- [ ] **Step 4: 종단 확인** — 사용자의 로그인된 브라우저에서 `tenant:create`로 만든 링크로 가입 → 홈에 업체 이름·역할 표시 → 같은 링크 재사용이 거부되는 것을 확인.
- [ ] **Step 5: 완료 기준 점검** — 격리 시험 자동 통과(CI 초록), 스테이징 배포 확인, 독립 리뷰(코드·보안) 결과 반영 후 병합. 병합·운영 반영은 사용자 승인 뒤.
