# p1b 가격표 DB 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 업체별 카탈로그 편집용 표와 "적용" 시 고정되는 가격표 버전을 DB에 만들어, p1c 설정 화면과 단계 2 견적이 읽고 쓸 수 있게 한다.

**Architecture:** 편집용 표 9개는 RLS로 직접 쓴다(`settings` 권한 + 중지 아님). `price_list_publish` RPC가 보이는 행만 모아 엔진 입력 문서(jsonb)를 만들고, 검사를 통과하면 추가 전용 `price_list_versions`에 순번을 붙여 저장한다. SQL이 만든 문서가 `@munora/pricing`의 `parsePriceList`를 통과하는지는 pgTAP과 vitest가 같은 JSON 리터럴을 함께 검사해 묶는다.

**Tech Stack:** Supabase Postgres(마이그레이션, RLS, plpgsql), pgTAP(`pnpm db:test`), Vitest(`pnpm test`), `@munora/pricing`.

**Spec:** `docs/superpowers/specs/2026-12-07-catalog-pricing-design.md`(§5 데이터, §8-2 p1b). 엔진 문서 형식은 `packages/pricing/src/schema.ts`가 기준이다.

## Global Constraints

- 0001~0010 마이그레이션은 고치지 않는다. 새 파일은 `0011_catalog.sql`, `0012_price_list.sql`.
- 함수는 `security definer set search_path = ''`, 이름은 모두 스키마를 붙인다. 만든 뒤 `revoke all ... from public, anon, authenticated` 후 필요한 것만 `grant`(0002 방식).
- 금액 열은 `bigint`, `check (x between 0 and 1000000000000)`(1조 원). 비율은 `integer` 0~100. 이름은 `char_length` 1~60.
- 모든 업무 표: `tenant_id uuid not null default private.current_tenant()`, 기본키 `(tenant_id, id)`, 자식→부모 외래키는 `(tenant_id, x) references parent (tenant_id, id)`(`00_isolation_guard` (c)).
- 업무 표마다 `supabase/seed/10_isolation_fixtures.sql`에 등록(`00_isolation_guard` (b)).
- 오류 문구는 짧은 영문 코드(`'forbidden'`, `'percent over 100'` 등), 대상 id는 `using detail = ...`. 화면 문구는 p1c의 `messageFor`가 붙인다.
- 원격(스테이징) `db push`는 이 계획의 단계가 아니다. 사용자 승인 뒤 따로 하고, `--include-seed`는 원격에 절대 쓰지 않는다.
- 완료 조건: `pnpm verify` 그리고 `pnpm db:reset && pnpm db:test` 모두 통과.

## 판정(실행 전 장부에 그대로 옮긴다)

1. **편집용 표는 RLS 직접 쓰기.** 0001 머리말의 "쓰기는 RPC로만"과 다르다. 스펙 §4 1안이 "표 단위 편집(RLS·검증 쉬움)"이라 따른다. 쓰기 정책은 `settings` 권한과 중지 아님을 함께 본다(스펙 §5-1 "편집도 같음"). `tenant_id`는 update 권한을 주지 않는다.
2. **`auto_items` 표 추가.** 스펙 §5 표 목록과 §7 탭에 없지만 엔진 문서의 `autoItems`(기존 앱 고시 막판)를 옮기려면 필요하다. 화면 위치는 p1c가 정한다.
3. **끈 옵션은 별도 표 `product_disabled_options`.** 스펙은 "`product_option_groups`에 목록"이라 했지만 배열은 외래키가 없어 지운 옵션이 남는다. 표로 두면 옵션 삭제 시 함께 지워진다(스펙 §10 표 세부는 빌더 몫).
4. **반올림 설정 열과 지역 키워드는 문서에 넣지 않는다.** 엔진에 반올림 방식이 하나뿐이라 반올림 열은 만들지 않는다. `service_areas.keywords`는 주소 매칭용이라 표에만 둔다.
5. **읽기 권한.** 편집용 표와 `price_list_versions`는 `settings` 권한자만 읽는다(원가가 들어 있다). 다른 구성원은 `price_list_current()`로 현재 버전을 읽고, `cost` 권한이 없으면 원가 키가 빠진다.
6. **"적용하지 않은 변경 N건"은 서버 함수 `price_list_pending()`.** 문서 만드는 로직을 화면(TS)에 두 번 쓰지 않기 위해서다.
7. **격리 시험 probe 확장.** 자식 표 등록부가 부모 행을 만들 수 있게 `prepare_sql`에 업체 id를 `%1$L`로 넘긴다. 기존 `prepare_sql`에는 `%`가 없어 영향이 없다.

## 엔진 검사 ↔ SQL 대응

| `parsePriceList` 검사 | SQL에서 막는 곳 |
|---|---|
| 모양(zod), 금액 안전 정수 ≥0, 비율 0~100, `leaves ≥ 1` | 열 형식 + CHECK |
| `when` 모양(match all/any, cond 5종, `product_flag`는 `'auto'`, `subtotal_min.amount` 정수 ≥0) | CHECK `private.valid_when(when, allow_subtotal)` |
| `subtotal_min`은 프로모션만 | `auto_items` CHECK는 `valid_when(when, false)` |
| ㎡당·구간표 거부 | CHECK `unit in ('fixed','per_qty','per_length','percent')` |
| `per_qty`는 `qtyBasis` 필요 | CHECK `unit <> 'per_qty' or qty_basis is not null` |
| 옵션의 그룹 존재, 상품 groupIds·disabledOptionIds 존재 | 복합 외래키 + 문서에서 숨긴 행 제외 |
| id 중복, groupIds 중복 | 기본키 |
| 비율 그룹 옵션·비율 자동 항목의 금액·원가 ≤100 | 적용 검사 `'percent over 100'` |
| 프로모션 정률 ≤100 | CHECK |
| 보이는 정률 프로모션 합 ≤100 | 적용 검사 `'percent promos over 100'` |
| 필수 그룹에 고를 수 있는 옵션 ≥1 | 적용 검사 `'required group empty'` |
| 조건의 옵션이 존재 | 적용 검사 `'condition option missing'` |

적용 검사는 표가 아니라 **만든 문서(jsonb)** 에 대해 한다. 숨김 처리 결과와 검사 대상이 같아야 하기 때문이다.

## Review Focus

1. SQL이 만든 문서를 엔진이 거부하는 경우(값이 null인 키, 설정 행 없음, 숨긴 그룹·옵션의 연쇄 제외): 견적이 전부 `invalid_doc`로 실패해야 하지 않는다 → Task 2 계약 시험.
2. 원가 권한 없는 구성원이 표 select나 버전 문서로 원가를 읽는 경우 → Task 1 읽기 시험, Task 3 `price_list_current` 시험.
3. 중지 업체가 RPC를 거치지 않고 표를 직접 고치는 경우 → Task 1 중지 시험.
4. 같은 업체가 동시에 적용해 순번이 겹치는 경우 → Task 2 순번 유일 제약 시험(잠금은 코드 검토로).
5. 프로모션 조건이 쓰는 옵션을 지우거나 숨긴 뒤 적용 → Task 2 `'condition option missing'` 시험.

---

### Task 1: 편집용 표, RLS, 격리 등록

**Files:**
- Create: `supabase/migrations/0011_catalog.sql`
- Modify: `supabase/seed/10_isolation_fixtures.sql`(9개 등록), `supabase/tests/database/01_isolation_behavior.sql`(probe의 `prepare_sql` 실행 3곳)
- Test: `supabase/tests/database/10_catalog.sql`

**Interfaces:**
- Produces (표, 모두 `tenant_id` + 기본키 `(tenant_id, id)` + `id uuid default gen_random_uuid()`, 링크 표 제외):
  - `products(name, price, cost null, leaves int ≥1, auto bool, template_key text null, sort_order int default 0, hidden bool default false)`
  - `option_groups(name, select_mode text 'single'|'multi', required bool, unit text, qty_basis text null 'leaves'|'handle_leaves'|'panes', sort_order, hidden)`
  - `options(group_id → option_groups on delete cascade, name, price, cost null, attrs jsonb default '{}' 객체, sort_order, hidden)`
  - `product_option_groups(product_id → products cascade, group_id → option_groups cascade)`, 기본키 `(tenant_id, product_id, group_id)`
  - `product_disabled_options(product_id → products cascade, option_id → options cascade)`, 기본키 `(tenant_id, product_id, option_id)`
  - `auto_items(name, price, cost null, unit, qty_basis null, "when" jsonb, sort_order, hidden)`
  - `promo_rules(name, kind 'amount'|'percent', amount_won bigint null, percent int null, "when" jsonb, sort_order, hidden)`. CHECK: `(kind='amount' and amount_won is not null and percent is null) or (kind='percent' and percent between 0 and 100 and amount_won is null)`
  - `service_areas(name, fee, keywords text[] default '{}', sort_order)`
  - `pricing_settings(tenant_id 기본키, vat_rate_pct 10, vat_display 'exclusive'|'inclusive' 기본 'exclusive', max_discount_pct 50, discount_warn_pct 20, cost_estimate_pct 60)`
  - `private.valid_when(p_when jsonb, p_allow_subtotal boolean) returns boolean`(immutable, `authenticated`에 execute: CHECK가 호출자 권한으로 돈다)
  - `private.can_edit_pricing() returns boolean`: `has_perm('settings')` 이고 현재 업체가 `suspended`가 아님(`authenticated`에 execute)
- RLS: select `using (tenant_id = (select private.current_tenant()) and (select private.has_perm('settings')))`. insert/update/delete는 같은 조건에 `can_edit_pricing()`을 더한다. 권한: `select, insert, delete` + `update`는 `tenant_id`를 뺀 열만. `pricing_settings`는 delete 없음.

- [ ] **Step 1: 격리 probe 확장과 등록부 9개 추가**

`01_isolation_behavior.sql`의 `execute v_prep into v_uid` 3곳을 `execute format(v_prep, <그 행의 업체>) into v_uid`로 바꾼다(양성 대조·공격 = `p_a`, B 소유 행 = `p_b`). 등록부의 자식 표는 `prepare_sql`에서 부모를 같은 uuid로 만든다. 예(끈 옵션):

```sql
'product_disabled_options',
$p$with u as (select gen_random_uuid() as id),
  p as (insert into public.products (id, tenant_id, name, price, leaves, auto) select id, %1$L, 'iso', 0, 1, false from u),
  g as (insert into public.option_groups (id, tenant_id, name, select_mode, required, unit) select id, %1$L, 'iso', 'single', false, 'fixed' from u),
  o as (insert into public.options (id, tenant_id, group_id, name, price) select id, %1$L, id, 'iso', 0 from u)
select id from u$p$,
$i$insert into public.product_disabled_options (tenant_id, product_id, option_id) values (%1$L, %2$L, %2$L)$i$
```

`pricing_settings`는 업체당 1행이라 `insert_sql`이 그대로 동작한다(probe는 A에 한 번만 넣는다).

- [ ] **Step 2: 실패하는 시험 `10_catalog.sql` 작성**

시험 데이터: 업체 `cat-co`(사장 `owner`, 영업팀 `staff`), 업체 `cat-other`(사장 1명, 그룹 1개 `t.og`). 단언:

```sql
-- 사장: 9개 표 모두 넣고 읽는다(tenant_id 생략 → 현재 업체로 채워짐)
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok($$insert into public.products (name, price, leaves, auto) values ('3연동', 1200000, 3, false)$$, '사장은 상품을 넣는다');
select is((select tenant_id from public.products where name = '3연동'), current_setting('t.co')::uuid, 'tenant_id 기본값은 현재 업체');
-- (option_groups, options, 두 링크 표, auto_items, promo_rules, service_areas, pricing_settings 각각 lives_ok)
select throws_ok($$update public.products set tenant_id = current_setting('t.other')::uuid$$, '42501', null, 'tenant_id는 고칠 수 없다');

-- 영업팀(settings 없음): 읽기 0건, 쓰기 거부
select tests.as_user(current_setting('t.staff')::uuid);
select is((select count(*) from public.products), 0::bigint, '영업팀은 카탈로그를 읽지 못한다(원가 포함)');
select throws_ok($$insert into public.products (name, price, leaves, auto) values ('x', 0, 1, false)$$, '42501', null, '영업팀은 상품을 넣지 못한다');

-- 제약
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$insert into public.products (name, price, leaves, auto) values ('x', -1, 1, false)$$, '23514', null, '음수 금액 거부');
select throws_ok($$insert into public.products (name, price, leaves, auto) values ('x', 1000000000001, 1, false)$$, '23514', null, '1조 원 초과 거부');
select throws_ok($$insert into public.option_groups (name, select_mode, required, unit) values ('x', 'single', false, 'per_qty')$$, '23514', null, '수량당은 수량 기준이 필요');
select throws_ok($$insert into public.option_groups (name, select_mode, required, unit) values ('x', 'single', false, 'per_area')$$, '23514', null, '㎡당은 아직 저장 불가');
select throws_ok($$insert into public.promo_rules (name, kind, amount_won, percent, "when") values ('x', 'percent', null, 101, '{"match":"all","conds":[]}')$$, '23514', null, '정률 101% 거부');
select throws_ok($$insert into public.promo_rules (name, kind, amount_won, percent, "when") values ('x', 'amount', 1000, 5, '{"match":"all","conds":[]}')$$, '23514', null, '정액·정률 동시 입력 거부');
select throws_ok($$insert into public.promo_rules (name, kind, amount_won, "when") values ('x', 'amount', 1000, '{"match":"some","conds":[]}')$$, '23514', null, '조건 match 값 검사');
select throws_ok($$insert into public.promo_rules (name, kind, amount_won, "when") values ('x', 'amount', 1000, '{"match":"all","conds":[{"type":"product_flag","flag":"x"}]}')$$, '23514', null, '상품 속성은 auto만');
select throws_ok($$insert into public.promo_rules (name, kind, amount_won, "when") values ('x', 'amount', 1000, '{"match":"all","conds":[{"type":"subtotal_min","amount":1.5}]}')$$, '23514', null, '최소 금액은 정수');
select throws_ok($$insert into public.auto_items (name, price, unit, "when") values ('x', 0, 'fixed', '{"match":"all","conds":[{"type":"subtotal_min","amount":1}]}')$$, '23514', null, '자동 항목은 최소 금액 조건 불가');
select throws_ok(format($$insert into public.options (group_id, name, price) values (%L, 'x', 0)$$, current_setting('t.og')), '23503', null, '다른 업체 그룹에 옵션을 넣지 못한다');

-- 그룹 삭제 → 옵션·연결·끈 옵션 함께 삭제
-- (사장이 그룹 1·옵션 1·연결·끈 옵션을 만들고 그룹을 지운 뒤 세 표의 해당 행이 0건인지 is)

-- 중지 업체: 읽기는 유지, 쓰기는 거부
select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select ok((select count(*) from public.products) > 0, '중지 업체도 카탈로그를 읽는다');
select throws_ok($$insert into public.products (name, price, leaves, auto) values ('y', 0, 1, false)$$, '42501', null, '중지 업체는 상품을 넣지 못한다');
select is((with u as (update public.products set price = 1 returning 1) select count(*) from u), 0::bigint, '중지 업체는 상품을 고치지 못한다');
select is((with d as (delete from public.products returning 1) select count(*) from d), 0::bigint, '중지 업체는 상품을 지우지 못한다');
```

- [ ] **Step 3: 시험이 실패하는지 확인**

Run: `pnpm db:reset && pnpm db:test`
Expected: `10_catalog.sql` FAIL(표 없음 `42P01`). 등록부에 넣은 9개 표가 아직 없으므로 `01_isolation_behavior`도 FAIL.

- [ ] **Step 4: `0011_catalog.sql` 작성**

위 Interfaces 그대로. `valid_when`은 jsonb 객체이고 `match`가 `all`/`any`, `conds`가 배열, 각 cond가 객체이며 `type`별로 `option`→`optionId` 빈 문자열 아님, `product_flag`→`flag = 'auto'`, `subtotal_min`→`p_allow_subtotal`이고 `amount`가 숫자·정수·0~9007199254740991, `context_flag`→`flag` 빈 문자열 아님, `always`→추가 필드 없음일 때만 참. 그 밖의 `type`은 거짓.

- [ ] **Step 5: 시험 통과 확인**

Run: `pnpm db:reset && pnpm db:test`
Expected: 모든 파일 PASS(`00_isolation_guard`가 새 9개 표의 RLS·등록·외래키 짝을 확인한다).

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/0011_catalog.sql supabase/seed/10_isolation_fixtures.sql supabase/tests/database/01_isolation_behavior.sql supabase/tests/database/10_catalog.sql
git commit -m "feat(db): 카탈로그 편집용 표와 RLS"
```

---

### Task 2: 가격표 버전, 문서 만들기, 적용

**Files:**
- Create: `supabase/migrations/0012_price_list.sql`, `supabase/tests/database/11_price_list.sql`, `packages/pricing/src/db-doc.test.ts`
- Modify: `supabase/seed/10_isolation_fixtures.sql`(`price_list_versions` 등록)

**Interfaces:**
- Consumes: Task 1의 표와 `private.valid_when`.
- Produces:
  - `price_list_versions(tenant_id, id uuid, seq integer, doc jsonb 객체, published_by uuid null, published_at timestamptz default now())`, 기본키 `(tenant_id, id)`, `unique (tenant_id, seq)`. select는 `settings` 권한자만, insert·update·delete 권한 없음. update·delete(행)·truncate(문장)는 트리거 `private.price_list_versions_block()`이 `'price list versions are append-only'`로 막는다.
  - `private.price_doc(p_tenant uuid) returns jsonb`(stable, 아무에게도 execute 없음): 보이는 행으로 엔진 문서를 만든다.
  - `private.require_settings() returns uuid`: `require_members`와 같은 순서(업체 없음 → `forbidden`, 업체 행 `for update`, 중지거나 `settings` 없음 → `forbidden`).
  - `public.price_list_publish() returns jsonb` → `{"id": uuid, "seq": int}`. 순서: `require_settings` → `price_doc` → 적용 검사(위 대응 표, 첫 실패에서 `raise exception '<code>' using detail = '<id>'`) → `seq = coalesce(max,0)+1` insert → `private.audit(tenant, 'price_list.publish', 'price_list_version', id, {"seq": n})`.

**문서 만드는 규칙(`price_doc`):**
- 값이 null인 `cost`, `qtyBasis` 키는 넣지 않는다(zod `.optional()`은 null을 거부한다). `jsonb_strip_nulls`는 `when` 안까지 지우므로 쓰지 말고 키를 조건부로 붙인다.
- `pricing_settings` 행이 없으면 10 / `'exclusive'` / 50 / 20 / 60.
- 숨긴 상품·그룹·옵션·자동 항목·프로모션은 뺀다. 숨긴 그룹은 상품의 `groupIds`에서도, 그 그룹의 옵션은 `options`에서도 빠진다. 숨겼거나 문서에 없는 옵션은 `disabledOptionIds`에서 빠진다.
- 배열 순서: 상품·그룹·자동 항목·프로모션·지역은 `sort_order, id`. 옵션은 그룹의 `sort_order, group id`, 다음 옵션의 `sort_order, id`. `groupIds`는 그룹의 `sort_order, id`. `disabledOptionIds`는 id 순.
- 필드 이름은 `packages/pricing/src/schema.ts` 그대로(`select`, `qtyBasis`, `vatRatePct` 등). 프로모션 `value`는 `coalesce(amount_won, percent)`.

- [ ] **Step 1: 실패하는 pgTAP 시험 작성(`11_price_list.sql`)**

시험 카탈로그(업체 `pl-co`, postgres 역할로 고정 id 삽입, `pricing_settings` 행 없음). id 앞자리: 상품 `1…`, 그룹 `2…`, 옵션 `3…`, 자동 항목 `4…`, 프로모션 `5…`, 지역 `6…`, 끝자리가 번호(예: `10000000-0000-0000-0000-000000000001`).

| 행 | 내용 |
|---|---|
| 상품 1 | 3연동 1,200,000, 원가 없음, 문짝 3, 자동 아님, 순서 1, 그룹 1·2·3·4·5 연결, 옵션 7·3 끔 |
| 상품 2 | 자동 3연동 2,400,000, 원가 1,500,000, 문짝 3, 자동, 순서 2, 그룹 1·2 연결 |
| 상품 3 | 숨김(문서에 없음) |
| 그룹 1 | 색상, single, 필수, fixed, 순서 1 |
| 그룹 2 | 손잡이, single, 필수, per_qty `handle_leaves`, 순서 2 |
| 그룹 3 | 레일, multi, 선택, per_length, 순서 3 |
| 그룹 4 | 할증, multi, 선택, percent, 순서 4 |
| 그룹 5 | 숨김, single, 필수, fixed, 순서 5(옵션 9) |
| 옵션 1·2·3 | 그룹 1: 화이트 0(순서 1) · 블랙 30,000 원가 20,000(순서 2) · 숨김 50,000(순서 3) |
| 옵션 4·7 | 그룹 2: 바형 40,000(순서 1) · 센서손잡이 60,000(순서 2) |
| 옵션 5 | 그룹 3: 하부레일 30,000 |
| 옵션 6 | 그룹 4: 야간 10, 원가 5 |
| 옵션 9 | 그룹 5: 옛 옵션 0 |
| 자동 항목 1 | 고시 막판 150,000 fixed, `{"match":"all","conds":[{"type":"context_flag","flag":"kick"}]}` |
| 프로모션 1 | 자동+센서 amount 50,000, `all [product_flag auto, option 옵션7]` |
| 프로모션 2 | 300만 이상 percent 3, `all [subtotal_min 3000000]` |
| 프로모션 3 | 숨김 percent 100(합계 검사에서 빠짐) |
| 지역 1·2 | 서울 50,000(순서 1) · 출장비 없음 0(순서 2) |

기대 문서는 `-- price-doc:begin` 과 `-- price-doc:end` 사이에 `$doc$ … $doc$` 한 덩어리로 둔다(Task 2 Step 2의 vitest가 이 구간을 읽는다):

```sql
-- price-doc:begin
select set_config('t.doc', $doc$
{"version":1,
 "settings":{"vatRatePct":10,"vatDisplay":"exclusive","maxDiscountPct":50,"discountWarnPct":20,"costEstimatePct":60},
 "products":[
  {"id":"10000000-0000-0000-0000-000000000001","name":"3연동","price":1200000,"leaves":3,"auto":false,
   "groupIds":["20000000-0000-0000-0000-000000000001","20000000-0000-0000-0000-000000000002","20000000-0000-0000-0000-000000000003","20000000-0000-0000-0000-000000000004"],
   "disabledOptionIds":["30000000-0000-0000-0000-000000000007"]},
  {"id":"10000000-0000-0000-0000-000000000002","name":"자동 3연동","price":2400000,"cost":1500000,"leaves":3,"auto":true,
   "groupIds":["20000000-0000-0000-0000-000000000001","20000000-0000-0000-0000-000000000002"],"disabledOptionIds":[]}],
 "groups":[
  {"id":"20000000-0000-0000-0000-000000000001","name":"색상","select":"single","required":true,"unit":"fixed"},
  {"id":"20000000-0000-0000-0000-000000000002","name":"손잡이","select":"single","required":true,"unit":"per_qty","qtyBasis":"handle_leaves"},
  {"id":"20000000-0000-0000-0000-000000000003","name":"레일","select":"multi","required":false,"unit":"per_length"},
  {"id":"20000000-0000-0000-0000-000000000004","name":"할증","select":"multi","required":false,"unit":"percent"}],
 "options":[
  {"id":"30000000-0000-0000-0000-000000000001","groupId":"20000000-0000-0000-0000-000000000001","name":"화이트","price":0},
  {"id":"30000000-0000-0000-0000-000000000002","groupId":"20000000-0000-0000-0000-000000000001","name":"블랙","price":30000,"cost":20000},
  {"id":"30000000-0000-0000-0000-000000000004","groupId":"20000000-0000-0000-0000-000000000002","name":"바형","price":40000},
  {"id":"30000000-0000-0000-0000-000000000007","groupId":"20000000-0000-0000-0000-000000000002","name":"센서손잡이","price":60000},
  {"id":"30000000-0000-0000-0000-000000000005","groupId":"20000000-0000-0000-0000-000000000003","name":"하부레일","price":30000},
  {"id":"30000000-0000-0000-0000-000000000006","groupId":"20000000-0000-0000-0000-000000000004","name":"야간","price":10,"cost":5}],
 "autoItems":[
  {"id":"40000000-0000-0000-0000-000000000001","name":"고시 막판","price":150000,"unit":"fixed",
   "when":{"match":"all","conds":[{"type":"context_flag","flag":"kick"}]}}],
 "promos":[
  {"id":"50000000-0000-0000-0000-000000000001","name":"자동+센서","kind":"amount","value":50000,
   "when":{"match":"all","conds":[{"type":"product_flag","flag":"auto"},{"type":"option","optionId":"30000000-0000-0000-0000-000000000007"}]}},
  {"id":"50000000-0000-0000-0000-000000000002","name":"300만 이상","kind":"percent","value":3,
   "when":{"match":"all","conds":[{"type":"subtotal_min","amount":3000000}]}}],
 "areas":[
  {"id":"60000000-0000-0000-0000-000000000001","name":"서울","fee":50000},
  {"id":"60000000-0000-0000-0000-000000000002","name":"출장비 없음","fee":0}]}
$doc$, true);
-- price-doc:end
```

단언(순서대로, 거부 시험은 바꾼 뒤 되돌린다):

```sql
select is(private.price_doc(current_setting('t.co')::uuid), current_setting('t.doc')::jsonb, '문서가 엔진 형식과 같다');

select tests.as_user(current_setting('t.owner')::uuid);
select is((public.price_list_publish() ->> 'seq')::int, 1, '첫 적용은 순번 1');
select is((select doc from public.price_list_versions where seq = 1), current_setting('t.doc')::jsonb, '저장된 문서가 같다');
select is((select count(*) from public.audit_log where action = 'price_list.publish'), 1::bigint, '적용은 감사 기록을 남긴다');
select is((public.price_list_publish() ->> 'seq')::int, 2, '다시 적용하면 순번 2');
select throws_ok($$insert into public.price_list_versions (tenant_id, seq, doc) values (current_setting('t.co')::uuid, 9, '{}')$$, '42501', null, '버전은 RPC로만 만든다');

select tests.as_service();
select throws_ok($$update public.price_list_versions set doc = '{}'$$, 'P0001', 'price list versions are append-only', '버전은 고칠 수 없다');
select throws_ok($$delete from public.price_list_versions$$, 'P0001', 'price list versions are append-only', '버전은 지울 수 없다');
select throws_ok($$truncate public.price_list_versions$$, 'P0001', 'price list versions are append-only', '버전 표는 비울 수 없다');
select throws_ok(format($$insert into public.price_list_versions (tenant_id, seq, doc) values (%L, 1, '{}')$$, current_setting('t.co')), '23505', null, '같은 업체 같은 순번은 하나뿐');

-- 권한·중지
select tests.as_user(current_setting('t.staff')::uuid);
select throws_ok($$select public.price_list_publish()$$, 'P0001', 'forbidden', 'settings 없는 사람은 적용 못 함');

-- 거부: 각각 service로 바꾸고 → 사장으로 throws_ok → service로 되돌림
--  옵션 6 price 101                          → 'percent over 100'
--  옵션 6 cost 101                           → 'percent over 100'
--  프로모션 2 percent 98 + 보이는 정률 3% 추가 → 'percent promos over 100'
--  상품 2에서 옵션 1·2 끔                     → 'required group empty'
--  옵션 7 숨김                                → 'condition option missing'
--  옵션 7 삭제(프로모션 1 조건이 가리킴)       → 'condition option missing'

select tests.as_user(current_setting('t.empty_owner')::uuid);  -- 카탈로그·설정 행이 없는 업체 pl-empty
select is((public.price_list_publish() ->> 'seq')::int, 1, '빈 업체도 적용된다');
select is((select doc -> 'settings' ->> 'vatRatePct' from public.price_list_versions), '10', '설정 행이 없으면 기본값');
select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select public.price_list_publish()$$, 'P0001', 'forbidden', '중지 업체는 적용 못 함');
```

- [ ] **Step 2: 실패하는 vitest 계약 시험 작성(`packages/pricing/src/db-doc.test.ts`)**

`new URL('../../../supabase/tests/database/11_price_list.sql', import.meta.url)`를 읽어 `-- price-doc:begin`~`-- price-doc:end` 구간에서 `/\$doc\$([\s\S]*)\$doc\$/`로 JSON을 꺼낸다. 구간이나 JSON이 없으면 시험이 실패해야 한다.

```ts
it('DB가 만든 문서를 엔진이 받는다', () => {
  expect(() => parsePriceList(DOC)).not.toThrow()
})

it('DB 문서로 견적: 3연동 + 블랙 + 바형 1짝 + 레일 1.5m + 야간 10% + 고시 + 서울', () => {
  const q = price(DOC, {
    productId: '10000000-0000-0000-0000-000000000001',
    options: {
      '20000000-0000-0000-0000-000000000001': ['30000000-0000-0000-0000-000000000002'],
      '20000000-0000-0000-0000-000000000002': ['30000000-0000-0000-0000-000000000004'],
      '20000000-0000-0000-0000-000000000003': ['30000000-0000-0000-0000-000000000005'],
      '20000000-0000-0000-0000-000000000004': ['30000000-0000-0000-0000-000000000006'],
    },
    areaId: '60000000-0000-0000-0000-000000000001', custom: [], discountPct: 0,
  }, { widthMm: 1500, heightMm: 2300, qty: { handle_leaves: 1 }, flags: ['kick'] })
  // 1,200,000 + 30,000 + 40,000 + 45,000 + 150,000 + 50,000 = 1,515,000, 야간 10% = 151,500
  expect([q.subtotal, q.promoTotal, q.supply, q.vat, q.total]).toEqual([1_666_500, 0, 1_666_500, 166_650, 1_833_150])
})

it('끈 옵션(센서손잡이)은 3연동에서 고를 수 없다', () => {
  const sel = { ...BASE_SEL, options: { ...BASE_SEL.options, '20000000-0000-0000-0000-000000000002': ['30000000-0000-0000-0000-000000000007'] } }
  expect(() => price(DOC, sel, CTX)).toThrow(expect.objectContaining({ code: 'option_not_allowed' }))
})
// 위 두 시험의 선택·문맥은 BASE_SEL, CTX 상수로 뽑아 함께 쓴다.
```

- [ ] **Step 3: 실패 확인**

Run: `pnpm db:reset && pnpm db:test`
Expected: `11_price_list.sql` FAIL(`price_doc` 없음).
Run: `pnpm test packages/pricing`
Expected: `db-doc.test.ts` 3개 통과 또는 실패 — 리터럴이 이미 있으므로 **통과해야 정상**(엔진 쪽은 이미 있다). 실패하면 리터럴이 엔진 형식과 다른 것이니 리터럴을 고친다. 이 시험의 RED는 SQL 쪽이 맡는다.

- [ ] **Step 4: `0012_price_list.sql` 작성**

Interfaces와 문서 규칙 그대로. 감사 기록 함수 `private.audit`을 그대로 쓴다. `price_list_versions`를 등록부에 넣는다(`insert_sql`: `insert into public.price_list_versions (tenant_id, seq, doc) values (%1$L, (select coalesce(max(seq), 0) + 1 from public.price_list_versions where tenant_id = %1$L), '{}'::jsonb)`).

- [ ] **Step 5: 통과 확인**

Run: `pnpm db:reset && pnpm db:test && pnpm verify`
Expected: 모두 PASS.

- [ ] **Step 6: Commit**

```bash
git add supabase/migrations/0012_price_list.sql supabase/seed/10_isolation_fixtures.sql supabase/tests/database/11_price_list.sql packages/pricing/src/db-doc.test.ts
git commit -m "feat(db): 가격표 버전과 적용(price_list_publish)"
```

---

### Task 3: 적용하지 않은 변경 수, 현재 버전 읽기

**Files:**
- Modify: `supabase/migrations/0012_price_list.sql`(Task 2와 같은 브랜치의 미배포 마이그레이션이므로 같은 파일에 더한다)
- Test: `supabase/tests/database/12_price_list_read.sql`

**Interfaces:**
- Consumes: `private.price_doc`, `price_list_versions`.
- Produces:
  - `public.price_list_pending() returns integer`: `settings` 없으면 `'forbidden'`(중지 업체도 읽기는 된다). 현재 문서와 최신 버전 문서(없으면 빈 문서)를 비교해, 여섯 배열(`products, groups, options, autoItems, promos, areas`)에서 id 기준으로 한쪽에만 있거나 내용이 다른 요소 수 + `settings`가 다르면 1.
  - `public.price_list_current() returns jsonb`: 업체 구성원 누구나. 버전이 없으면 null, 있으면 `{"id", "seq", "doc"}`. 호출자에게 `cost` 권한이 없으면 `products`, `options`, `autoItems` 요소에서 `cost` 키를 뺀다.

- [ ] **Step 1: 실패하는 시험 작성(`12_price_list_read.sql`)**

업체 `read-co`: 사장 `owner`, 영업팀 `staff`, 상품 P(원가 900), 그룹 G(필수 single fixed, P에 연결), 옵션 O1(원가 100)·O2.

```sql
select tests.as_user(current_setting('t.owner')::uuid);
select is(public.price_list_pending(), 5, '버전 없음: 요소 4개 + 설정 1');
select is(public.price_list_current(), null::jsonb, '버전이 없으면 null');
select lives_ok($$select public.price_list_publish()$$, '적용');
select is(public.price_list_pending(), 0, '적용 직후 0건');
select lives_ok($$update public.options set price = price + 1 where name = 'O2'$$, '옵션 가격 변경');
select is(public.price_list_pending(), 1, '옵션 하나 바뀜 → 1건');
select lives_ok($$insert into public.service_areas (name, fee) values ('서울', 50000)$$, '지역 추가');
select is(public.price_list_pending(), 2, '지역 추가 → 2건');
select lives_ok($$delete from public.options where name = 'O1'$$, '옵션 삭제');
select is(public.price_list_pending(), 3, '옵션 삭제 → 3건');
select lives_ok($$insert into public.pricing_settings (tenant_id) values (current_setting('t.co')::uuid)$$, '기본값과 같은 설정 행');
select is(public.price_list_pending(), 3, '기본값과 같은 설정은 변경 아님');
select lives_ok($$update public.pricing_settings set vat_rate_pct = 0$$, '부가세율 변경');
select is(public.price_list_pending(), 4, '설정 변경 → +1');

select is((public.price_list_current() -> 'doc' -> 'products' -> 0 ->> 'cost')::int, 900, 'cost 권한자는 원가를 본다');
select tests.as_user(current_setting('t.staff')::uuid);
select throws_ok($$select public.price_list_pending()$$, 'P0001', 'forbidden', '영업팀은 변경 수를 못 본다');
select is((public.price_list_current() ->> 'seq')::int, 1, '영업팀도 현재 버전을 읽는다');
select ok(not exists (
  select 1 from jsonb_array_elements(public.price_list_current() -> 'doc' -> 'products') e where e ? 'cost'
  union all
  select 1 from jsonb_array_elements(public.price_list_current() -> 'doc' -> 'options') e where e ? 'cost'
), 'cost 권한 없으면 상품·옵션 어디에도 원가 키가 없다');
```

- [ ] **Step 2: 실패 확인**

Run: `pnpm db:reset && pnpm db:test`
Expected: `12_price_list_read.sql` FAIL(함수 없음).

- [ ] **Step 3: 두 함수 구현**(`0012_price_list.sql` 끝에 추가, `revoke`/`grant execute ... to authenticated`)

- [ ] **Step 4: 통과 확인**

Run: `pnpm db:reset && pnpm db:test && pnpm verify`
Expected: 모두 PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase/migrations/0012_price_list.sql supabase/tests/database/12_price_list_read.sql
git commit -m "feat(db): 적용하지 않은 변경 수와 현재 가격표 읽기"
```
