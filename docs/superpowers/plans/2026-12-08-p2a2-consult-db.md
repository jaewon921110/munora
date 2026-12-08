# p2a-2 상담·견적·서명 DB 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 업체 정보·상담·견적안·서명본을 DB에 만들어, p2a-3(서명 Edge Function)과 p2a-4(화면)가 읽고 쓸 수 있게 한다.

**Architecture:** 상담·견적안 편집은 RLS 직접 쓰기(단계 1 카탈로그와 같은 방식), 상태 전이(종료·재개·삭제·재견적)는 RPC, 서명 저장은 **서버 키 전용** DB 함수 `quote_sign_commit`(authenticated·anon 실행 불가)이 사용자 id를 인자로 받아 권한을 다시 계산한다. 보기·쓰기 범위는 한 함수(`private.consult_access`)에 모으고, 견적안·원가·서명본의 RLS는 "그 상담이 보이는가"를 따른다. 원가는 견적안 입력과 서명본에서 떼어 `cost` 권한자만 읽는 별도 표에 둔다.

**Tech Stack:** Supabase Postgres 17(마이그레이션, RLS, plpgsql), pgTAP(`pnpm db:test`).

**Spec:** `docs/superpowers/specs/2026-12-08-p2a-consult-quote-sign-design.md`(§5 데이터, §7 서명 흐름 4단계, §10 pgTAP). 앞 계획 인계: `docs/superpowers/plans/2026-12-08-p2a1-quote-engine.md` 끝 "실행 결과". 같은 종류 선례: `docs/superpowers/plans/2026-12-07-p1b-catalog-db.md`.

## Global Constraints

- 0001~0013은 고치지 않는다(함수는 새 마이그레이션에서 `create or replace`). 새 파일은 Task 순서대로 `0014_consults.sql`, `0015_quotes.sql`, `0016_quote_costs_requote.sql`, `0017_quote_signing.sql`, `0018_consult_state.sql`.
- 함수는 `security definer set search_path = ''`, 이름은 모두 스키마를 붙인다. 만든 뒤 `revoke all on function ... from public, anon, authenticated`, 필요한 것만 `grant`. **서명 저장 함수만 `service_role`에 grant.**
- 모든 public 업무 표: `tenant_id uuid not null default private.current_tenant()`, 기본키 `(tenant_id, id)`(`tenant_profiles`·비용 표는 예외로 아래에 적음), 업무 표 사이 외래키는 `(tenant_id, x) references parent (tenant_id, …)`(`00_isolation_guard` (c)). 표마다 `supabase/seed/10_isolation_fixtures.sql`에 등록.
- 작성자·서명자 열(`created_by`, `signed_by`)은 **외래키 없는 uuid**. 담당자 `assignee_id`만 `(tenant_id, assignee_id) references public.memberships (tenant_id, user_id) on delete set null (assignee_id)`.
- 텍스트 상한(`char_length`): 고객 이름 1~60(btrim 기준), 연락처 ≤30, 현장 주소 ≤200, 메모 ≤2000, 업체 정보 상호 ≤60·대표자 ≤30·사업자번호 ≤20·주소 ≤200·전화 ≤30·하단 문구 ≤500, 서명 고객 이름 1~60(btrim 기준).
- 견적안 입력 상한은 `QUOTE_LIMITS`와 같다: 문 ≤30, 직접 입력 ≤30, `discountPct` 정수 0~100. JSON 깊은 검증은 `parseQuoteInput`(앱·Edge) 몫이고 DB는 모양 CHECK만.
- 서명 이미지: `^data:image/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$`, `char_length ≤ 273090`(PNG 200KB = 204800바이트 → base64 273068자 + 접두어 22자).
- 오류: 함수는 짧은 영문 코드(`'forbidden'`, `'not_found'`, `'conflict'`, `'consult_closed'`, `'quote_signed'`, `'invalid_input'`)를 `raise exception`(SQLSTATE P0001). 표 CHECK 위반은 그대로 23514.
- 시험 역할: `tests.as_service()`는 **postgres(슈퍼유저)** 라 함수 실행 권한을 증명하지 못한다. 권한은 `has_function_privilege('service_role'|'authenticated'|'anon', …)`와 `tests.as_user`로 부른 결과로 시험한다.
- 원격(스테이징) `db push`는 이 계획의 단계가 아니다. 사용자 승인 뒤 따로, `--include-seed`는 원격에 절대 쓰지 않는다.
- 완료 조건: Task마다 `pnpm db:reset && pnpm db:test` 통과, 마지막에 `pnpm verify`도 통과.

## 판정(실행 전 장부에 그대로 옮긴다)

1. **원가 분리.** `quotes.input`에는 `cost` 키를 금지(CHECK)하고, 직접 입력 항목의 원가는 `quote_costs`에 둔다. 서명본의 원가는 `quote_signature_costs`. 둘 다 `cost` 권한 + 그 상담이 보일 때만 읽힌다. 스펙 §11 "원가 분리 방식"은 빌더 몫. — `CustomItem.cost`가 입력 JSON에 있으면 `view_all`만 있는 구성원이 select로 원가를 읽는다(반목표).
2. **`quote_costs.custom`은 `input.custom`과 같은 길이의 배열(`number|null`)** 이고 순서로 짝짓는다. 견적안의 `input->'custom'`이 바뀌면 트리거가 그 견적안의 원가 행을 지운다(원가 권한자는 저장 후 원가를 다시 넣는다). — 직접 입력 항목에는 id가 없어(엔진 `strictObject`) 이름·순서가 바뀌면 원가가 엇갈리기 때문이다. 원가 권한 없는 사람이 직접 입력을 고치면 원가가 비는 것이 대가.
3. **보기·쓰기 범위는 `private.consult_access` 하나.** 상담 RLS는 행의 열 값으로 부르고(새 행 RETURNING에서도 동작), 견적안·서명본 RLS는 "그 상담이 select로 보이는가"(상담 RLS를 그대로 탄다), 서명 함수는 같은 함수를 넘겨받은 사용자 id로 부른다.
4. **상담 상태·삭제는 RPC만.** `status`, `signed_quote_id`, `deleted_at`, `created_by`에는 쓰기 권한을 주지 않는다. 소프트 삭제된 상담은 RLS에서 안 보이고, 그 견적안·서명본도 따라서 안 보인다(행은 남는다).
5. **종료된 상담 잠금은 견적안에만 건다**(스펙: "종료된 상담에는 견적안을 만들거나 고칠 수 없다"). 상담 행 자체에는 잠금 트리거를 두지 않는다. — 구성원 제거 때 `assignee_id`의 `set null`이 잠금 트리거에 막히지 않게.
6. **재견적은 RPC `quote_requote`.** 원본은 `signed`만, 입력·가격표 버전·원가 행을 서버가 복사한다. `source_quote_id`에는 쓰기 권한을 주지 않는다.
7. **견적 번호 카운터는 `private.quote_counters`**(API 비노출, 격리 등록 대상 아님). 동시성은 `insert … on conflict do update … returning`의 행 잠금과 `unique (tenant_id, quote_no)`로 보장한다. pgTAP은 진짜 동시 실행을 못 하므로 제약 존재와 순차 증가만 시험한다. 번호가 9999를 넘으면 자릿수를 늘린다(`2026-10000`).
8. **서명 함수는 업체를 인자로 받지 않는다.** 사용자의 멤버십(사용자당 업체 1개)에서 업체를 정한다. 감사 기록은 새 `private.audit_as(p_actor, …)`로 실제 사용자를 남긴다(서버 키에서는 `auth.uid()`가 null).
9. **서명 스냅샷 계약(p2a-3이 따른다):** `p_snapshot = { "input": 원가 뺀 QuoteInput, "result": 모든 cost 키를 뺀 QuoteResult }`, `p_costs = { "total": number, "custom": (number|null)[], "doors": … }` 같은 원가 객체(모양은 p2a-3이 정하고 DB는 객체·크기만 본다). 스냅샷 어디에도 `cost` 키가 있으면 CHECK가 거부한다.
10. **`quote_signatures`에 가격표 버전 열을 두지 않는다.** 서명된 견적안 행이 고정되므로 거기서 읽는다.

## Review Focus

1. 구성원 제거: 서명한 적 있고 종료된 상담의 담당자인 구성원을 지우면 `member_remove`가 성공하고, 서명본의 `signed_by`는 남고, 상담의 담당자는 비어야 한다 → Task 5 시험.
2. BEFORE 트리거와 RLS 순서: 다른 업체 사용자가 견적안을 넣으면 번호 매기기·상담 상태 트리거가 아니라 RLS(42501)로 거부돼야 한다(트리거는 실제 상태 위반에만 오류) → Task 2·3·4의 격리 등록(probe)과 Task 2 시험.
3. 업체 타임존 연도 경계: 2026-12-31 15:00 UTC(서울 2027-01-01 00:00)에 만든 견적은 `2027-0001`이어야 한다 → Task 2 시험.
4. 원가 누출: `view_all`은 있고 `cost`는 없는 구성원이 견적안 입력·원가 표·서명본·서명 원가 표·고정 가격표 버전 어디서도 원가를 못 읽어야 한다 → Task 2·3·4 시험.
5. 같은 견적안 두 번 서명(두 번 누름): 두 번째는 `'conflict'`, 서명본은 1개 → Task 4 시험.

---

### Task 1: 업체 정보, 상담, 보기·쓰기 범위

**Files:**
- Create: `supabase/migrations/0014_consults.sql`
- Modify: `supabase/seed/00_test_helpers.sql`(`tests.make_consult` 추가), `supabase/seed/10_isolation_fixtures.sql`(2개 등록)
- Test: `supabase/tests/database/14_consults.sql`

**Interfaces:**
- Produces:
  - `public.tenant_profiles(tenant_id uuid primary key default private.current_tenant() references public.tenants on delete cascade, name, owner_name, biz_no, address, phone, footer)`: 모두 `text not null default ''` + 위 상한. RLS select = 같은 업체 구성원, insert/update = 같은 업체 + `has_perm('settings')` + 중지 아님. 권한: `select`, `insert`·`update`는 여섯 텍스트 열만. delete 없음.
  - `public.consults(tenant_id, id uuid default gen_random_uuid(), customer_name, customer_phone default '', site_address default '', memo default '', assignee_id uuid null, created_by uuid not null default auth.uid(), status text not null default 'open' check in ('open','signed','closed'), signed_quote_id uuid null, version integer not null default 1, created_at, updated_at, deleted_at timestamptz null)`, 기본키 `(tenant_id, id)`, 인덱스 `(tenant_id, created_at desc)`. 권한: `select`, `insert`·`update`는 `customer_name, customer_phone, site_address, memo, assignee_id`만. delete 없음.
  - `private.user_has_perm(p_user uuid, p_tenant uuid, p_key text) returns boolean`: `memberships (p_tenant, p_user)` 행으로 `private.eff_perm(role, perms, private.set_perms(tenant, perm_set_id), key)`, 행 없으면 false. stable. **authenticated에 실행 권한 없음.**
  - `private.consult_access(p_user uuid, p_tenant uuid, p_created_by uuid, p_assignee uuid, p_write boolean) returns boolean`: p_user가 p_tenant 구성원이고 (`p_created_by = p_user` 또는 `p_assignee = p_user` 또는 `user_has_perm(…, case when p_write then 'edit_all' else 'view_all' end)`), 그리고 `p_write`이면 업체가 `suspended`가 아님. null 입력은 false. **authenticated에 실행 권한 없음.**
  - `private.my_consult_access(p_tenant uuid, p_created_by uuid, p_assignee uuid, p_write boolean) returns boolean` = `consult_access(auth.uid(), …)`. authenticated에 execute(RLS가 호출자 권한으로 돈다).
  - `private.bump_version() returns trigger`: BEFORE UPDATE에서 `new.version := old.version + 1; new.updated_at := now()`. Task 2가 견적안에도 쓴다.
  - 상담 RLS: select `using (tenant_id = (select private.current_tenant()) and deleted_at is null and private.my_consult_access(tenant_id, created_by, assignee_id, false))`. insert `with check (tenant_id = (select private.current_tenant()) and created_by = (select auth.uid()) and private.my_consult_access(tenant_id, created_by, assignee_id, true))`. update는 using·with check 모두 select 조건의 `false`를 `true`로.
  - `tests.make_consult(p_tenant uuid, p_created_by uuid default gen_random_uuid()) returns uuid`: postgres 역할로 `open` 상담 하나(`customer_name 'iso'`)를 만들고 id를 돌려준다.

- [ ] **Step 1: 등록부 2개와 시험 도우미 추가**

`tests.make_consult`를 `00_test_helpers.sql` 끝에 둔다(시드는 마이그레이션 뒤에 돈다). 등록부:

```sql
-- tenant_profiles: 업체당 1행(pricing_settings와 같음)
('tenant_profiles', null, $i$insert into public.tenant_profiles (tenant_id, name) values (%1$L, 'iso')$i$),
-- consults: postgres 역할에서는 auth.uid()가 null이라 작성자를 직접 준다
('consults', null, $i$insert into public.consults (tenant_id, customer_name, created_by) values (%1$L, 'iso', gen_random_uuid())$i$)
```

- [ ] **Step 2: 실패하는 시험 `14_consults.sql` 작성**

시험 데이터: 업체 `co`(사장 `owner`, 영업팀 `c1`·`c2`, 시공팀 `staff`, 시공팀 `viewer`는 `perms = '{"view_all": true}'`), 업체 `other`(사장 1명). 단언(각각 `tests.as_user`로 전환):

```sql
-- 누구나 상담을 만든다, 기본값
select lives_ok($$insert into public.consults (customer_name) values ('김고객')$$, '시공팀도 상담을 만든다');   -- as staff
select is((select created_by from public.consults where customer_name = '김고객'), current_setting('t.staff')::uuid, '작성자는 호출자');
select is((select status from public.consults where customer_name = '김고객'), 'open', '새 상담은 open');
select throws_ok($$insert into public.consults (customer_name, created_by) values ('x', gen_random_uuid())$$, '42501', null, '작성자는 지정할 수 없다');
select throws_ok($$insert into public.consults (customer_name) values ('   ')$$, '23514', null, '빈 고객 이름 거부');

-- 보기 범위: c1이 만든 상담 X, c2가 담당인 상담 Y(작성자 owner)
select is((select count(*) from public.consults where id = :X), 1::bigint, '작성자는 본다');           -- as c1
select is((select count(*) from public.consults where id = :Y), 0::bigint, '영업팀은 남의 상담을 못 본다'); -- as c1
select is((select count(*) from public.consults where id = :Y), 1::bigint, '담당자는 본다');            -- as c2
select is((select count(*) from public.consults where id in (:X, :Y)), 2::bigint, 'view_all은 전부 본다'); -- as viewer
select is((select count(*) from public.consults where id in (:X, :Y)), 2::bigint, '사장은 전부 본다');     -- as owner

-- 쓰기 범위와 version
select is((select version from public.consults where id = :X), 1, '처음 version 1');
update public.consults set memo = 'm' where id = :X;                                                    -- as c1
select is((select version from public.consults where id = :X), 2, '수정하면 version이 오른다');
update public.consults set memo = 'm' where id = :X;                                                    -- as viewer(view_all, edit_all 없음)
select is((select memo from public.consults where id = :X), 'm', 'view_all만 있으면 남의 상담을 못 고친다(0행)');  -- 확인은 owner로
select throws_ok($$update public.consults set status = 'closed'$$, '42501', null, '상태는 직접 못 바꾼다');
select throws_ok($$update public.consults set deleted_at = now()$$, '42501', null, '삭제 표시는 직접 못 한다');

-- 담당자는 같은 업체 구성원만
select throws_ok(format($$insert into public.consults (customer_name, assignee_id) values ('x', %L)$$, current_setting('t.other_owner')), '23503', null, '다른 업체 사람은 담당자가 될 수 없다');

-- 중지 업체: 읽기만
update public.tenants set status = 'suspended' where id = :co;                                         -- as service
select is((select count(*) from public.consults where id = :X), 1::bigint, '중지 업체도 읽는다');      -- as c1
select throws_ok($$insert into public.consults (customer_name) values ('x')$$, '42501', null, '중지 업체는 상담을 못 만든다');
-- update는 0행(memo 그대로)

-- 업체 정보
select lives_ok($$insert into public.tenant_profiles (name, biz_no) values ('아네모네', '123-45-67890')$$, '사장은 업체 정보를 넣는다');
select is((select count(*) from public.tenant_profiles), 1::bigint, '구성원은 업체 정보를 읽는다');   -- as staff
update public.tenant_profiles set name = 'x';                                                          -- as staff: settings 없음 → 0행
select is((select name from public.tenant_profiles), '아네모네', '설정 권한 없으면 업체 정보를 못 고친다');
select throws_ok($$insert into public.tenant_profiles (name) values (repeat('가', 61))$$, '23514', null, '상호 61자 거부');

-- 함수 권한
select ok(not has_function_privilege('authenticated', 'private.consult_access(uuid,uuid,uuid,uuid,boolean)', 'execute'), '사용자 id를 받는 범위 함수는 authenticated가 못 부른다');
select ok(not has_function_privilege('authenticated', 'private.user_has_perm(uuid,uuid,text)', 'execute'), 'user_has_perm도 마찬가지');
```

(`:X`·`:co` 같은 자리는 `current_setting('t.x')::uuid`로 쓴다. 0행 update는 owner로 바꿔 값이 그대로인지 `is`로 확인한다.)

- [ ] **Step 3: 시험이 실패하는지 확인**

Run: `pnpm db:reset && pnpm db:test`
Expected: FAIL — `relation "public.consults" does not exist`(그리고 격리 가드의 등록부 시험).

- [ ] **Step 4: `0014_consults.sql` 구현**

위 Interfaces 그대로. 정책·권한은 표마다 적는다(카탈로그의 반복문은 쓰지 않아도 된다). `bump_version` 트리거는 `consults`에 건다. 상담에는 상태 잠금 트리거를 두지 않는다(판정 5).

- [ ] **Step 5: 통과 확인**

Run: `pnpm db:reset && pnpm db:test`
Expected: PASS(기존 시험 포함 전부).

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/0014_consults.sql supabase/seed supabase/tests/database/14_consults.sql
git commit -m "feat(db): 업체 정보·상담 표와 보기·쓰기 범위"
```

---

### Task 2: 견적안, 견적 번호, 고정 가격표 버전 읽기

**Files:**
- Create: `supabase/migrations/0015_quotes.sql`
- Modify: `supabase/seed/00_test_helpers.sql`(`tests.make_quote`), `supabase/seed/10_isolation_fixtures.sql`(1개)
- Test: `supabase/tests/database/15_quotes.sql`

**Interfaces:**
- Consumes: Task 1의 `consults`, `private.my_consult_access`, `private.bump_version`.
- Produces:
  - `public.quotes(tenant_id, id uuid default gen_random_uuid(), consult_id uuid not null, quote_no text not null, price_list_version_id uuid not null, input jsonb not null check (private.valid_quote_input(input)), status text not null default 'draft' check in ('draft','sent','revision_requested','signed'), source_quote_id uuid null, version integer not null default 1, created_by uuid not null default auth.uid(), created_at, updated_at)`. 기본키 `(tenant_id, id)`, `unique (tenant_id, quote_no)`, 외래키 `(tenant_id, consult_id) → consults`, `(tenant_id, price_list_version_id) → price_list_versions (tenant_id, id)`, `(tenant_id, source_quote_id) → quotes (tenant_id, id)`. 인덱스 `(tenant_id, consult_id)`.
  - `consults`에 외래키 `(tenant_id, signed_quote_id) → quotes (tenant_id, id)` 추가.
  - 권한: `select`, `delete`, `insert (consult_id, price_list_version_id, input)`, `update (input, price_list_version_id)`.
  - `private.my_consult_writable(p_tenant uuid, p_consult uuid) returns boolean`: 그 상담 행(삭제 안 됨)을 찾아 `consult_access(auth.uid(), …, true)`. authenticated에 execute.
  - 견적안 RLS: select `using (tenant_id = (select private.current_tenant()) and exists (select 1 from public.consults c where c.tenant_id = quotes.tenant_id and c.id = quotes.consult_id))`. insert `with check (tenant_id = (select private.current_tenant()) and created_by = (select auth.uid()) and private.my_consult_writable(tenant_id, consult_id))`. update using·with check, delete using: `private.my_consult_writable(tenant_id, consult_id)`.
  - `private.valid_quote_input(p jsonb) returns boolean`(immutable, authenticated에 execute): 객체, 키가 정확히 `doors, areaId, custom, discountPct`, `doors`·`custom`은 배열이고 길이 ≤30, `areaId`는 null 또는 문자열, `discountPct`는 0~100 정수, `not jsonb_path_exists(p, 'lax $.**.cost')`, `octet_length(p::text) <= 65536`. 문 0개는 허용(초안).
  - `private.quote_counters(tenant_id uuid references public.tenants on delete cascade, year integer, last integer not null, primary key (tenant_id, year))`: 모든 API 역할 권한 회수.
  - `private.next_quote_no(p_tenant uuid, p_at timestamptz) returns text`: 연도 = `extract(year from p_at at time zone tenants.timezone)`, 판정 7의 upsert, `year || '-' || lpad(n::text, greatest(4, length(n::text)), '0')`.
  - 트리거(모두 definer 함수):
    - BEFORE INSERT `quotes_number`: `new.quote_no := private.next_quote_no(new.tenant_id, now())`.
    - BEFORE INSERT OR UPDATE `quotes_consult_open`: 그 상담이 `closed`이거나 `deleted_at`이 있으면 `'consult_closed'`. 상담을 못 찾으면 통과(외래키가 거부).
    - BEFORE UPDATE OR DELETE `quotes_signed_lock`: `old.status = 'signed'`이면 `'quote_signed'`(모든 역할). BEFORE TRUNCATE(문장)도 거부.
    - BEFORE UPDATE `bump_version`.
  - `private.strip_doc_cost(p_doc jsonb) returns jsonb`(immutable): `price_list_current`의 `products`·`options`·`autoItems` 원가 제거 반복문을 옮긴 것. `public.price_list_current()`를 `create or replace`해 이 함수를 쓰게 한다(결과 동일).
  - `public.price_list_version_for_quote(p_quote_id uuid) returns jsonb`: 현재 업체의 그 견적안이 있고 그 상담이 보이면(`my_consult_access(…, false)`, 삭제 안 됨) `{id, seq, doc}`, `has_perm('cost')`가 아니면 `doc`은 `strip_doc_cost`. 없거나 안 보이면 `'not_found'`. authenticated에 execute.
  - `tests.make_quote(p_tenant uuid) returns uuid`: 그 업체에 가격표 버전이 없으면 `seq` 다음 값·`'{}'` 문서로 하나 만들고, `tests.make_consult`로 상담, 빈 초안 견적안(`{"doors":[],"areaId":null,"custom":[],"discountPct":0}`, `created_by` 임의 uuid)을 만들어 견적안 id를 돌려준다.

- [ ] **Step 1: 등록부 1개와 도우미 추가**

도우미 `tests.ensure_price_version(p_tenant uuid) returns uuid`(그 업체의 최신 가격표 버전 id, 없으면 `seq` 다음 값·`'{}'` 문서로 만든다)를 `tests.make_quote`와 함께 둔다. 등록부:

```sql
('quotes',
 $p$select tests.make_consult(%1$L)$p$,
 $i$insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by) values (%1$L, %2$L, tests.ensure_price_version(%1$L), '{"doors":[],"areaId":null,"custom":[],"discountPct":0}', gen_random_uuid())$i$)
```

B의 A 업체 삽입은 번호·상태 트리거를 지나 **RLS 42501**로 거부돼야 한다(Review Focus 2). `tests.ensure_price_version`은 B가 A 업체로 넣을 때도 불리므로 **`security definer`** 로 만들고 `authenticated`에 execute를 준다. 그렇지 않으면 B의 권한으로 `price_list_versions`를 읽거나 넣다가 그 표의 오류가 나서, probe가 기대하는 `quotes` 대상 42501과 달라진다(시험 스키마·로컬 시드 전용이라 운영 영향 없음).

- [ ] **Step 2: 실패하는 시험 `15_quotes.sql` 작성**

시험 데이터: Task 1과 같은 구성 + 업체 `co`·`other`에 가격표 버전 각 1개(원가가 든 문서: `{"products":[{"id":"p1","cost":100,…}],"options":[],"autoItems":[]}` 정도), `co`의 c1 상담 X. 단언:

```sql
-- 번호: 업체별·연도별 증가
select lives_ok($$insert into public.quotes (consult_id, price_list_version_id, input) values (:X, :v, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')$$, '작성자는 견적안을 만든다'); -- as c1
select matches((select quote_no from public.quotes order by created_at limit 1), '^\d{4}-0001$', '첫 번호는 0001');
-- 두 번째 → '-0002', other 업체 첫 견적 → '-0001'
select is(private.next_quote_no(:co2, '2026-12-31 14:59:59+00'), '2026-0001', '서울 12-31 23:59는 2026');   -- as service, 새 업체 co2
select is(private.next_quote_no(:co2, '2026-12-31 15:00:00+00'), '2027-0001', '서울 01-01 00:00은 2027');
update private.quote_counters set last = 9999 where tenant_id = :co2 and year = 2027;
select is(private.next_quote_no(:co2, '2027-06-01 00:00:00+00'), '2027-10000', '9999 다음은 자릿수를 늘린다');
select ok(exists (select 1 from pg_constraint where conrelid = 'public.quotes'::regclass and contype = 'u'
  and conkey = array[(select attnum from pg_attribute where attrelid = 'public.quotes'::regclass and attname = 'tenant_id'),
                     (select attnum from pg_attribute where attrelid = 'public.quotes'::regclass and attname = 'quote_no')]::smallint[]),
  '견적 번호는 업체 안에서 유일하다');
select throws_ok($$insert into public.quotes (consult_id, price_list_version_id, input, quote_no) values (:X, :v, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}', '2026-9999')$$, '42501', null, '번호는 지정할 수 없다');

-- 입력 모양 CHECK (23514)
-- 문 31개, 키 하나 더('x'), discountPct 101, discountPct 1.5, custom[0]에 "cost": 1000 → 각각 throws_ok '23514'

-- 보기·쓰기는 상담을 따른다
select is((select count(*) from public.quotes where consult_id = :X), 0::bigint, '남의 상담 견적안은 안 보인다');   -- as c2
select is((select count(*) from public.quotes where consult_id = :X), 1::bigint, 'view_all은 본다');               -- as viewer
-- viewer의 update → 0행, owner의 update → version 2

-- 종료된 상담
update public.consults set status = 'closed' where id = :X;                                                       -- as service
select throws_ok($$insert into public.quotes … (:X …)$$, 'P0001', 'consult_closed', '종료된 상담에는 견적안을 못 만든다'); -- as c1
select throws_ok($$update public.quotes set input = input where consult_id = :X$$, 'P0001', 'consult_closed', '종료된 상담의 견적안은 못 고친다');
-- 다시 open으로 되돌린다(as service)

-- 서명된 견적안 고정
update public.quotes set status = 'signed' where id = :Q;                                                         -- as service(draft→signed는 허용)
select throws_ok($$update public.quotes set input = input where id = :Q$$, 'P0001', 'quote_signed', '사장도 서명된 견적안을 못 고친다'); -- as owner
select throws_ok($$delete from public.quotes where id = :Q$$, 'P0001', 'quote_signed', '사장도 못 지운다');
select throws_ok($$update public.quotes set status = 'draft' where id = :Q$$, 'P0001', 'quote_signed', '서버 역할도 못 고친다');          -- as service
select throws_ok($$truncate public.quotes cascade$$, 'P0001', null, 'TRUNCATE 거부');
select lives_ok($$delete from public.quotes where id = :draft$$, '초안은 지울 수 있다');                          -- as c1

-- 중지 업체: 견적안 insert 42501

-- 고정 가격표 버전 읽기
select ok(not jsonb_path_exists(public.price_list_version_for_quote(:Q2) -> 'doc', 'lax $.**.cost'), 'cost 없는 구성원은 원가 없이 읽는다'); -- as viewer
select ok(jsonb_path_exists(public.price_list_version_for_quote(:Q2) -> 'doc', 'lax $.**.cost'), 'cost 권한자는 원가까지 읽는다');          -- as owner
select throws_ok(format('select public.price_list_version_for_quote(%L)', :Q2), 'P0001', 'not_found', '안 보이는 견적안의 버전은 못 읽는다'); -- as c2
select throws_ok(..., 'P0001', 'not_found', '다른 업체 견적안의 버전은 못 읽는다');                                 -- as other_owner
```

- [ ] **Step 3: 실패 확인**

Run: `pnpm db:reset && pnpm db:test`
Expected: FAIL — `relation "public.quotes" does not exist`.

- [ ] **Step 4: `0015_quotes.sql` 구현**

위 Interfaces 그대로. `price_list_current`는 동작이 같아야 한다(`12_price_list_read.sql`이 그대로 통과).

- [ ] **Step 5: 통과 확인**

Run: `pnpm db:reset && pnpm db:test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/0015_quotes.sql supabase/seed supabase/tests/database/15_quotes.sql
git commit -m "feat(db): 견적안·견적 번호·고정 가격표 버전 읽기"
```

---

### Task 3: 견적안 원가, 재견적

**Files:**
- Create: `supabase/migrations/0016_quote_costs_requote.sql`
- Modify: `supabase/seed/10_isolation_fixtures.sql`(1개)
- Test: `supabase/tests/database/16_quote_costs_requote.sql`

**Interfaces:**
- Consumes: Task 2의 `quotes`, `private.my_consult_writable`, `tests.make_quote`. Task 1의 `private.consult_access`.
- Produces:
  - `public.quote_costs(tenant_id, quote_id uuid, custom jsonb not null, updated_at)`, 기본키 `(tenant_id, quote_id)`, 외래키 `(tenant_id, quote_id) → quotes on delete cascade`. CHECK: `custom`은 배열이고 원소는 모두 null 또는 0~1000000000000 정수(`jsonb_path_exists`나 도우미 함수로).
  - 권한: `select`, `insert (quote_id, custom)`, `update (custom)`. RLS select `using (tenant_id = (select private.current_tenant()) and (select private.has_perm('cost')) and exists (select 1 from public.quotes q where q.tenant_id = quote_costs.tenant_id and q.id = quote_costs.quote_id))`. insert·update: 같은 업체 + `has_perm('cost')` + 그 견적안의 상담이 `my_consult_writable`.
  - 트리거:
    - BEFORE INSERT OR UPDATE on `quote_costs`: 견적안이 `draft`가 아니면 `'quote_signed'`, `jsonb_array_length(custom) <> jsonb_array_length(quotes.input->'custom')`이면 `'invalid_input'`.
    - AFTER UPDATE on `quotes`: `new.input->'custom' is distinct from old.input->'custom'`이면 그 견적안의 `quote_costs` 행을 지운다(판정 2).
  - `public.quote_requote(p_quote_id uuid) returns uuid`(authenticated): 현재 업체의 견적안·상담(삭제 안 됨)을 찾고, 안 보이면 `'not_found'`, 쓸 수 없으면 `'forbidden'`, 원본이 `signed`가 아니면 `'conflict'`. 새 `draft` 견적안(같은 상담·가격표 버전·입력, `source_quote_id = 원본`, `created_by = auth.uid()`)을 넣고(번호는 트리거, 종료 상담은 트리거가 `'consult_closed'`), 원본 `quote_costs`가 있으면 복사, `private.audit(…, 'quote.requote', 'quote', 새 id, {"source": 원본 id})`. 새 id를 돌려준다.

- [ ] **Step 1: 등록부 1개**

`quote_costs`: `prepare_sql` = `select tests.make_quote(%1$L)`, `insert_sql` = `insert into public.quote_costs (tenant_id, quote_id, custom) values (%1$L, %2$L, '[]')`.

- [ ] **Step 2: 실패하는 시험 `16_quote_costs_requote.sql` 작성**

시험 데이터: Task 2 구성. c1의 상담 X, 직접 입력 2개(`[{"name":"철거","qty":1,"price":50000},{"name":"폐기","qty":1,"price":30000}]`)인 초안 Q. 단언:

```sql
select lives_ok($$insert into public.quote_costs (quote_id, custom) values (:Q, '[30000, null]')$$, '원가 권한자는 직접 입력 원가를 넣는다'); -- as c1(counselor는 cost 있음)
select is((select count(*) from public.quote_costs where quote_id = :Q), 0::bigint, 'cost 없는 view_all은 원가 행을 못 본다');      -- as viewer
select throws_ok($$insert into public.quote_costs (quote_id, custom) values (:Q, '[1]')$$, …);   -- 기존 행이 있으니 길이 불일치는 update로:
select throws_ok($$update public.quote_costs set custom = '[1]' where quote_id = :Q$$, 'P0001', 'invalid_input', '길이가 다르면 거부');
select throws_ok($$update public.quote_costs set custom = '[-1, null]' where quote_id = :Q$$, '23514', null, '음수 원가 거부');
-- viewer(edit_all 없음, cost 없음)·staff의 insert는 42501

-- 직접 입력이 바뀌면 원가가 지워진다
update public.quotes set input = jsonb_set(input, '{custom,0,price}', '60000') where id = :Q;                  -- as c1
select is((select count(*) from public.quote_costs where quote_id = :Q), 0::bigint, '직접 입력을 고치면 원가 행이 지워진다');   -- as owner
-- 문만 바꾸면(직접 입력 그대로) 원가 행이 남는다

-- 재견적
update public.quotes set status = 'signed' where id = :Q;                                                      -- as service
select isnt(public.quote_requote(:Q), null, '서명된 견적안으로 재견적');                                       -- as c1, 결과를 t.R로
select is((select status from public.quotes where id = :R), 'draft', '새 안은 draft');
select is((select source_quote_id from public.quotes where id = :R), :Q, '원본 표시');
select is((select price_list_version_id from public.quotes where id = :R), (select price_list_version_id from public.quotes where id = :Q), '같은 가격표 버전');
select is((select input from public.quotes where id = :R), (select input from public.quotes where id = :Q), '같은 입력');
select isnt((select quote_no from public.quotes where id = :R), (select quote_no from public.quotes where id = :Q), '새 번호');
select is((select custom from public.quote_costs where quote_id = :R), (select custom from public.quote_costs where quote_id = :Q), '원가 행도 복사');
select throws_ok(format('select public.quote_requote(%L)', :R), 'P0001', 'conflict', '초안으로는 재견적하지 않는다');
select throws_ok(format('select public.quote_requote(%L)', :Q), 'P0001', 'not_found', '안 보이는 상담');      -- as c2
select throws_ok(format('select public.quote_requote(%L)', :Q), 'P0001', 'forbidden', 'view_all만으로는 재견적 못 한다'); -- as viewer
-- 상담 종료 후 → 'consult_closed'
-- 서명된 견적안의 원가 행 update → 'quote_signed'
```

(위 원가 복사 시험을 위해 Q에 원가 행을 다시 넣은 뒤 서명 상태로 바꾼다.)

- [ ] **Step 3: 실패 확인**

Run: `pnpm db:reset && pnpm db:test`
Expected: FAIL — `relation "public.quote_costs" does not exist`.

- [ ] **Step 4: `0016_quote_costs_requote.sql` 구현**

- [ ] **Step 5: 통과 확인**

Run: `pnpm db:reset && pnpm db:test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/0016_quote_costs_requote.sql supabase/seed supabase/tests/database/16_quote_costs_requote.sql
git commit -m "feat(db): 견적안 원가 분리와 재견적"
```

---

### Task 4: 서명본과 서버 전용 서명 함수

**Files:**
- Create: `supabase/migrations/0017_quote_signing.sql`
- Modify: `supabase/seed/10_isolation_fixtures.sql`(2개)
- Test: `supabase/tests/database/17_quote_signing.sql`

**Interfaces:**
- Consumes: Task 1 `private.user_has_perm`, `private.consult_access`. Task 2 `quotes`, `tests.make_quote`.
- Produces:
  - `public.quote_signatures(tenant_id, id uuid default gen_random_uuid(), quote_id uuid not null, signed_at timestamptz not null default now(), signed_by uuid not null, signer_name text, signature_png text, agreed boolean not null default true check (agreed), snapshot jsonb not null, doc_html text not null, supplier jsonb not null)`. 기본키 `(tenant_id, id)`, `unique (tenant_id, quote_id)`, 외래키 `(tenant_id, quote_id) → quotes`. CHECK: 서명 고객 이름 btrim 1~60, 서명 이미지 Global Constraints 정규식·길이, `jsonb_typeof(snapshot) = 'object' and not jsonb_path_exists(snapshot, 'lax $.**.cost') and octet_length(snapshot::text) <= 262144`, `octet_length(doc_html) <= 1048576`, `jsonb_typeof(supplier) = 'object' and octet_length(supplier::text) <= 8192`.
  - `public.quote_signature_costs(tenant_id, signature_id uuid, costs jsonb not null check (jsonb_typeof(costs) = 'object' and octet_length(costs::text) <= 262144))`, 기본키 `(tenant_id, signature_id)`, 외래키 `(tenant_id, signature_id) → quote_signatures`.
  - 두 표: 권한 `select`만. RLS select — 서명본: 같은 업체 + `exists` 보이는 견적안(`quotes` RLS). 서명 원가: 같은 업체 + `has_perm('cost')` + `exists` 보이는 서명본. BEFORE UPDATE OR DELETE(행)·BEFORE TRUNCATE(문장) 거부 트리거: `'quote signatures are append-only'`(가격표 버전 표와 같은 방식, 모든 역할).
  - `private.audit_as(p_actor uuid, p_tenant uuid, p_action text, p_entity text, p_entity_id text, p_detail jsonb) returns void`: `private.audit`와 같되 `actor = p_actor`. API 역할 실행 권한 없음.
  - `public.quote_sign_commit(p_user uuid, p_quote_id uuid, p_quote_version integer, p_signer_name text, p_signature_png text, p_snapshot jsonb, p_costs jsonb, p_doc_html text, p_supplier jsonb) returns uuid`: `revoke all … from public, anon, authenticated; grant execute … to service_role`. 한 트랜잭션에서 이 순서로 확인한다:
    1. `p_user`의 멤버십 → 업체. 없으면 `'forbidden'`.
    2. 업체 `suspended` → `'forbidden'`.
    3. `user_has_perm(p_user, 업체, 'sign')`가 아니면 `'forbidden'`.
    4. 그 업체의 견적안 `for update`. 없으면 `'not_found'`.
    5. 상담 `for update`. 삭제됐거나 `consult_access(p_user, …, false)`가 아니면 `'not_found'`. `closed`면 `'consult_closed'`.
    6. 견적안이 `draft`가 아니거나 `version <> p_quote_version`이면 `'conflict'`.
    7. `jsonb_array_length(input->'doors') < 1`이면 `'invalid_input'`. `p_costs`가 null이면 `'invalid_input'`. 나머지 모양은 표 CHECK(23514).
    8. 서명본·서명 원가 행 추가(`signed_by = p_user`), 견적안 `status = 'signed'`, 상담 `status = 'signed', signed_quote_id = 견적안`, `private.audit_as(p_user, 업체, 'quote.sign', 'quote', 견적안 id, {"quote_no": …, "signature_id": …})`. 서명본 id를 돌려준다.

- [ ] **Step 1: 등록부 2개**

`quote_signatures`: `prepare_sql` = `select tests.make_quote(%1$L)`(probe가 부를 때마다 새 견적안), `insert_sql`은 `signed_by gen_random_uuid()`, 이름 `'iso'`, 서명 이미지 `'data:image/png;base64,iVBORw0KGgo='`, `'{}'` 스냅샷·공급자, `''` 문서로 넣는다. `quote_signature_costs`: `prepare_sql` = `select tests.make_signature(%1$L)`, `insert_sql` = `insert into public.quote_signature_costs (tenant_id, signature_id, costs) values (%1$L, %2$L, '{}')`. 도우미 `tests.make_signature(p_tenant uuid) returns uuid`(`tests.make_quote` + 위와 같은 값의 서명본 행, 서명본 id 반환)를 `00_test_helpers.sql`에 둔다.

- [ ] **Step 2: 실패하는 시험 `17_quote_signing.sql` 작성**

시험 데이터: Task 2 구성 + 업체 `other`의 견적안. c1의 상담 X에 문 1개인 초안 Q(`version` 1). 서명 인자 기본값은 `t.png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='`, 스냅샷 `{"input":{…},"result":{"total":1000}}`, 원가 `{"total":600}`, 문서 `'<html></html>'`, 공급자 `{"name":"아네모네"}`. 단언:

```sql
-- 실행 권한
select ok(not has_function_privilege('authenticated', 'public.quote_sign_commit(uuid,uuid,integer,text,text,jsonb,jsonb,text,jsonb)', 'execute'), 'authenticated는 서명 함수를 못 부른다');
select ok(not has_function_privilege('anon', …, 'execute'), 'anon도 못 부른다');
select ok(has_function_privilege('service_role', …, 'execute'), 'service_role은 부른다');
select throws_ok(format('select public.quote_sign_commit(%L, %L, 1, …)', :c1, :Q), '42501', null, '사용자로 부르면 거부');   -- as c1

-- 거부 경우(as service)
select throws_ok(<staff로 서명>, 'P0001', 'forbidden', 'sign 권한 없음');
select throws_ok(<다른 업체 사장으로 Q 서명>, 'P0001', 'not_found', '다른 업체 견적안');
select throws_ok(<c2로 Q 서명(sign 있음, 안 보임)>, 'P0001', 'not_found', '안 보이는 상담');
select throws_ok(<version 2로 서명>, 'P0001', 'conflict', '오래된 version');
select throws_ok(<문 0개 견적안 서명>, 'P0001', 'invalid_input', '문 없는 견적안');
select throws_ok(<스냅샷 result.doors[0].items[0].cost 포함>, '23514', null, '스냅샷에 원가가 있으면 거부');
select throws_ok(<서명 이미지 'data:image/jpeg;base64,…'>, '23514', null, 'PNG가 아니면 거부');
select throws_ok(<서명 이미지 273091자>, '23514', null, '200KB 초과 거부');
select throws_ok(<고객 이름 '  '>, '23514', null, '빈 고객 이름 거부');
-- 업체 중지 → 'forbidden', 상담 종료 → 'consult_closed' (각각 되돌림)

-- 성공
select isnt(public.quote_sign_commit(:c1, :Q, 1, '김고객', :png, :snap, :costs, '<html></html>', '{"name":"아네모네"}'), null, '서명 저장');  -- t.S
select is((select status from public.quotes where id = :Q), 'signed', '견적안 signed');
select is((select status from public.consults where id = :X), 'signed', '상담 signed');
select is((select signed_quote_id from public.consults where id = :X), :Q, '상담이 유효 서명본의 견적안을 가리킨다');
select is((select signed_by from public.quote_signatures where id = :S), :c1, '서명자는 넘겨받은 사용자');
select is((select actor from public.audit_log where action = 'quote.sign'), :c1, '감사 기록 actor는 사용자');
select throws_ok(<같은 인자로 다시 서명>, 'P0001', 'conflict', '두 번 서명 거부');
select is((select count(*) from public.quote_signatures where quote_id = :Q), 1::bigint, '서명본은 하나');

-- 서명본 고정
select throws_ok($$update public.quote_signatures set signer_name = 'x'$$, '42501', null, '사장은 update 권한이 없다');   -- as owner
select throws_ok($$update public.quote_signatures set signer_name = 'x'$$, 'P0001', 'quote signatures are append-only', '서버 역할도 못 고친다'); -- as service
select throws_ok($$delete from public.quote_signatures$$, 'P0001', 'quote signatures are append-only', '서버 역할도 못 지운다');
select throws_ok($$truncate public.quote_signatures cascade$$, 'P0001', null, 'TRUNCATE 거부');
-- quote_signature_costs도 update·delete·truncate 같은 세 시험

-- 읽기와 원가
select is((select count(*) from public.quote_signatures where id = :S), 1::bigint, 'view_all은 서명본을 본다');      -- as viewer
select is((select count(*) from public.quote_signature_costs where signature_id = :S), 0::bigint, 'cost 없으면 서명 원가를 못 본다'); -- as viewer
select is((select count(*) from public.quote_signature_costs where signature_id = :S), 1::bigint, '사장은 서명 원가를 본다');   -- as owner
select is((select count(*) from public.quote_signatures where id = :S), 0::bigint, '안 보이는 상담의 서명본은 안 보인다');   -- as c2

-- 재견적 후 새 안 서명 → 유효 서명본 교체, 예전 서명본 그대로
select set_config('t.R', public.quote_requote(:Q)::text, true);                                               -- as c1
-- 새 안 R에 문 1개 넣고, as service로 서명
select is((select signed_quote_id from public.consults where id = :X), :R, '유효 서명본이 새 안으로 바뀐다');
select is((select count(*) from public.quote_signatures where quote_id = :Q), 1::bigint, '예전 서명본은 남는다');
```

- [ ] **Step 3: 실패 확인**

Run: `pnpm db:reset && pnpm db:test`
Expected: FAIL — `relation "public.quote_signatures" does not exist`.

- [ ] **Step 4: `0017_quote_signing.sql` 구현**

- [ ] **Step 5: 통과 확인**

Run: `pnpm db:reset && pnpm db:test`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/0017_quote_signing.sql supabase/seed supabase/tests/database/17_quote_signing.sql
git commit -m "feat(db): 서명본(추가 전용)과 서버 전용 서명 함수"
```

---

### Task 5: 상담 종료·재개·삭제

**Files:**
- Create: `supabase/migrations/0018_consult_state.sql`
- Modify: `docs/superpowers/plans/2026-12-03-saas-roadmap.md`(단계 2 행 진행 표시)
- Test: `supabase/tests/database/18_consult_state.sql`

**Interfaces:**
- Consumes: Task 1 `consults`, `private.consult_access`. Task 4의 서명 흐름(시험 준비용).
- Produces:
  - `private.consult_for_action(p_id uuid, p_version integer, p_perm text) returns public.consults`: 현재 업체의 상담 `for update`(삭제 안 됨). 없거나 `my_consult_access(…, false)`가 아니면 `'not_found'`, `my_consult_access(…, true)`가 아니거나 `has_perm(p_perm)`이 아니면 `'forbidden'`, `version <> p_version`이면 `'conflict'`. 행을 돌려준다.
  - `public.consult_close(p_id uuid, p_version integer) returns void`: 권한 `end_consult`. 이미 `closed`면 `'conflict'`. `status = 'closed'`, 감사 `'consult.close'`.
  - `public.consult_reopen(p_id uuid, p_version integer) returns void`: 권한 `reopen`. `closed`가 아니면 `'conflict'`. `status = case when signed_quote_id is not null then 'signed' else 'open' end`, 감사 `'consult.reopen'`.
  - `public.consult_delete(p_id uuid, p_version integer) returns void`: 권한 `delete`, 그리고 `signed_quote_id is not null`이면 `delete_signed`도(없으면 `'forbidden'`). `deleted_at = now()`, 감사 `'consult.delete'`.
  - 세 공개 함수는 authenticated에 execute. 오류가 나면 아무것도 바뀌지 않는다.

- [ ] **Step 1: 실패하는 시험 `18_consult_state.sql` 작성**

시험 데이터: Task 4 구성. c1의 상담 X(open), c1의 상담 Z(서명 완료, `signed_quote_id` 있음). 단언:

```sql
-- 종료·재개
select lives_ok(format('select public.consult_close(%L, %s)', :X, :Xver), '영업팀은 본인 상담을 종료한다');   -- as c1
select is((select status from public.consults where id = :X), 'closed', '종료됨');
select throws_ok(format('select public.consult_close(%L, %s)', :X, :Xver), 'P0001', 'conflict', '오래된 version');
select throws_ok(<staff가 본인 상담 종료>, 'P0001', 'forbidden', 'end_consult 없음');
select throws_ok(<c2가 X 종료>, 'P0001', 'not_found', '안 보이는 상담');
select lives_ok(<c1이 X 재개>, '재개');
select is((select status from public.consults where id = :X), 'open', '서명본 없으면 open으로');
-- Z 종료 후 재개 → 'signed'
-- 중지 업체 → 'forbidden'
select is((select count(*) from public.audit_log where action in ('consult.close', 'consult.reopen')), <횟수>, '감사 기록');   -- as owner

-- 삭제
select lives_ok(<c1이 X 삭제>, 'delete 권한으로 서명 없는 상담 삭제');
select is((select count(*) from public.consults where id = :X), 0::bigint, '삭제한 상담은 안 보인다');
select is((select count(*) from public.quotes where consult_id = :X), 0::bigint, '그 견적안도 안 보인다');
select throws_ok(<c1이 Z 삭제>, 'P0001', 'forbidden', '서명 확정 상담은 delete_signed가 필요하다');
select lives_ok(<owner가 Z 삭제>, '사장은 서명 확정 상담을 지운다');
select is((select count(*) from public.quote_signatures where quote_id = :Zq), 1::bigint, '서명본 행은 남는다');   -- as service

-- 구성원 제거(Review Focus 1): c3가 담당인 종료된 상담 W, c3가 서명한 서명본
select lives_ok(format('select public.member_remove(%L)', :c3), '서명자·종료 상담 담당자도 제거된다');            -- as owner
select is((select assignee_id from public.consults where id = :W), null, '담당자가 비워진다');                    -- as service
select is((select signed_by from public.quote_signatures where id = :Sc3), :c3, '서명자 기록은 남는다');
```

- [ ] **Step 2: 실패 확인**

Run: `pnpm db:reset && pnpm db:test`
Expected: FAIL — `function public.consult_close(uuid, integer) does not exist`.

- [ ] **Step 3: `0018_consult_state.sql` 구현**

- [ ] **Step 4: 통과 확인과 전체 검증**

Run: `pnpm db:reset && pnpm db:test` 그리고 `pnpm verify`
Expected: 둘 다 PASS.

- [ ] **Step 5: 로드맵 갱신과 Commit**

로드맵 단계 2 행의 상태 칸을 "p2a-1 완료, p2a-2 완료(로컬)"로 바꾼다.

```bash
git add supabase/migrations/0018_consult_state.sql supabase/tests/database/18_consult_state.sql docs/superpowers/plans/2026-12-03-saas-roadmap.md
git commit -m "feat(db): 상담 종료·재개·삭제 RPC"
```

---

## 다음 계획으로 넘길 것

- p2a-3: 서명 Edge Function은 서버 키로 `quotes`·`quote_costs`·`price_list_versions`(원가 포함)·`tenant_profiles`를 읽고, `quote_costs.custom`을 순서대로 `input.custom[i].cost`에 넣어 `priceQuote`를 계산한다(길이가 다르면 원가 없이). 사용자 권한·보기 범위는 사용자 JWT로 먼저 확인한 뒤 `quote_sign_commit`이 다시 확인한다. 오류 코드 → HTTP: `forbidden` 403, `not_found` 404, `conflict`·`consult_closed` 409, `invalid_input`·23514 400.
- p2a-4: 견적안·상담 수정은 `.eq('version', v)`로 보내고 0행이면 "다른 사람이 먼저 고쳤습니다". 직접 입력을 고친 뒤 원가 권한자는 `quote_costs`를 다시 저장한다. 고정 가격표 버전은 `price_list_version_for_quote`, 최신은 `price_list_current`.
- 견적서 HTML(doc_html)에는 원가가 절대 들어가면 안 된다(서명본은 view_all 구성원도 읽는다). Edge 시험으로 확인.
- quote_costs 행이 없거나 길이가 input.custom과 다르면 서명을 거부할지(원가 없이 서명할지) p2a-3에서 정하고, 거부라면 오류 코드 'costs_missing'을 쓴다. quote_sign_commit이 quote_costs를 직접 읽어 p_costs와 맞출지도 p2a-3에서 판단(최종 리뷰 I3).
- 원가 권한 없는 구성원에게는 가격표 문서의 costEstimatePct가 0으로 온다(추정 원가 0). 원가 권한 없는 화면은 원가·마진을 표시하지 않는다.
- p2a-4: 닫힌 상담의 견적안은 삭제도 `consult_closed`로 막힌다(0020, 보안 스캔 F1). 화면은 닫힌 상담에서 삭제 버튼을 숨긴다.
- 스테이징 반영(0014~0020)은 사용자 승인 뒤.
