-- 카탈로그 편집용 표, RLS, 제약 (0011)
begin;
select no_plan();

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.owner', tests.make_user('cat-owner@cat.test')::text, true);
select set_config('t.staff', tests.make_user('cat-staff@cat.test')::text, true);
select set_config('t.other_owner', tests.make_user('cat-other@cat.test')::text, true);
select set_config('t.priceonly', tests.make_user('cat-priceonly@cat.test')::text, true);
insert into public.tenants (name, slug) values ('카탈로그 업체', 'cat-co'), ('다른 업체', 'cat-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'cat-co'), true);
select set_config('t.other', (select id::text from public.tenants where slug = 'cat-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.staff')::uuid, 'staff'),
  (current_setting('t.other')::uuid, current_setting('t.other_owner')::uuid, 'owner');
-- settings는 있고 cost는 없는 사람(사장이 member_set_perms로 줄 수 있는 조합)
insert into public.memberships (tenant_id, user_id, role, perms) values
  (current_setting('t.co')::uuid, current_setting('t.priceonly')::uuid, 'staff', '{"settings": true, "cost": false}');
with g as (
  insert into public.option_groups (tenant_id, name, select_mode, required, unit)
  values (current_setting('t.other')::uuid, 'og', 'single', false, 'fixed') returning id
)
select set_config('t.og', (select id::text from g), true);

-- 1. 사장: 9개 표 모두 넣고 읽는다(tenant_id 생략 → 현재 업체로 채워짐)
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok($$insert into public.products (name, price, leaves, auto) values ('3연동', 1200000, 3, false)$$, '사장은 상품을 넣는다');
select is((select tenant_id from public.products where name = '3연동'), current_setting('t.co')::uuid, 'tenant_id 기본값은 현재 업체');
select lives_ok($$insert into public.option_groups (name, select_mode, required, unit) values ('색상', 'single', true, 'fixed')$$, '사장은 옵션 그룹을 넣는다');
select lives_ok($$insert into public.options (group_id, name, price, cost) select id, '화이트', 0, 0 from public.option_groups where name = '색상'$$, '사장은 옵션을 넣는다');
select lives_ok($$insert into public.product_option_groups (product_id, group_id) select p.id, g.id from public.products p, public.option_groups g where p.name = '3연동' and g.name = '색상'$$, '사장은 상품에 그룹을 잇는다');
select lives_ok($$insert into public.product_disabled_options (product_id, option_id) select p.id, o.id from public.products p, public.options o where p.name = '3연동' and o.name = '화이트'$$, '사장은 상품에서 옵션을 끈다');
select lives_ok($$insert into public.auto_items (name, price, unit, "when") values ('고시 막판', 150000, 'fixed', '{"match":"all","conds":[{"type":"context_flag","flag":"kick"}]}')$$, '사장은 자동 항목을 넣는다');
select lives_ok($$insert into public.promo_rules (name, kind, amount_won, "when") values ('패키지', 'amount', 50000, '{"match":"all","conds":[{"type":"product_flag","flag":"auto"},{"type":"option","optionId":"x"}]}')$$, '사장은 정액 프로모션을 넣는다');
select lives_ok($$insert into public.promo_rules (name, kind, percent, "when") values ('300만 이상', 'percent', 3, '{"match":"any","conds":[{"type":"subtotal_min","amount":3000000},{"type":"always"}]}')$$, '사장은 정률 프로모션을 넣는다');
select lives_ok($$insert into public.service_areas (name, fee) values ('서울', 50000)$$, '사장은 출장 지역을 넣는다');
select lives_ok($$insert into public.pricing_settings default values$$, '사장은 업체 설정을 넣는다');
select is((select vat_rate_pct from public.pricing_settings), 10, '부가세율 기본값 10');
select is((select count(*) from public.promo_rules), 2::bigint, '사장은 넣은 행을 읽는다');
select throws_ok($$update public.products set tenant_id = current_setting('t.other')::uuid$$, '42501', null, 'tenant_id는 고칠 수 없다');

-- 2. 영업팀(settings 없음): 읽기 0건, 쓰기 거부
select tests.as_user(current_setting('t.staff')::uuid);
select is((select count(*) from public.products), 0::bigint, '영업팀은 카탈로그를 읽지 못한다(원가 포함)');
select is((select count(*) from public.options), 0::bigint, '영업팀은 옵션을 읽지 못한다');
select throws_ok($$insert into public.products (name, price, leaves, auto) values ('x', 0, 1, false)$$, '42501', null, '영업팀은 상품을 넣지 못한다');

-- 2-1. settings만 있고 cost가 없으면: 원가가 든 표를 읽지도 쓰지도 못한다
select tests.as_user(current_setting('t.priceonly')::uuid);
select is((select count(*) from public.products), 0::bigint, 'cost 없는 설정 권한자는 상품(원가)을 읽지 못한다');
select is((select count(*) from public.options), 0::bigint, 'cost 없는 설정 권한자는 옵션(원가)을 읽지 못한다');
select is((select count(*) from public.auto_items), 0::bigint, 'cost 없는 설정 권한자는 자동 항목(원가)을 읽지 못한다');
select throws_ok($$insert into public.products (name, price, cost, leaves, auto) values ('x', 0, 1, 1, false)$$, '42501', null, 'cost 없는 설정 권한자는 원가를 넣지 못한다');
with u as (update public.products set cost = 1 returning 1) select is(count(*), 0::bigint, 'cost 없는 설정 권한자는 원가를 고치지 못한다') from u;

-- 3. 제약
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$insert into public.products (name, price, leaves, auto) values ('x', -1, 1, false)$$, '23514', null, '음수 금액 거부');
select throws_ok($$insert into public.products (name, price, leaves, auto) values ('x', 1000000000001, 1, false)$$, '23514', null, '1조 원 초과 거부');
select throws_ok($$insert into public.products (name, price, leaves, auto) values ('x', 0, 0, false)$$, '23514', null, '문짝 0개 거부');
select throws_ok($$insert into public.products (name, price, leaves, auto) values ('', 0, 1, false)$$, '23514', null, '빈 이름 거부');
select throws_ok($$insert into public.option_groups (name, select_mode, required, unit) values ('x', 'single', false, 'per_qty')$$, '23514', null, '수량당은 수량 기준이 필요');
select throws_ok($$insert into public.option_groups (name, select_mode, required, unit) values ('x', 'single', false, 'per_area')$$, '23514', null, '㎡당은 아직 저장 불가');
select throws_ok($$insert into public.promo_rules (name, kind, amount_won, percent, "when") values ('x', 'percent', null, 101, '{"match":"all","conds":[]}')$$, '23514', null, '정률 101% 거부');
select throws_ok($$insert into public.promo_rules (name, kind, amount_won, percent, "when") values ('x', 'amount', 1000, 5, '{"match":"all","conds":[]}')$$, '23514', null, '정액·정률 동시 입력 거부');
select throws_ok($$insert into public.promo_rules (name, kind, amount_won, "when") values ('x', 'amount', 1000, '{"match":"some","conds":[]}')$$, '23514', null, '조건 match 값 검사');
select throws_ok($$insert into public.promo_rules (name, kind, amount_won, "when") values ('x', 'amount', 1000, '{"match":"all","conds":[{"type":"product_flag","flag":"x"}]}')$$, '23514', null, '상품 속성은 auto만');
select throws_ok($$insert into public.promo_rules (name, kind, amount_won, "when") values ('x', 'amount', 1000, '{"match":"all","conds":[{"type":"subtotal_min","amount":1.5}]}')$$, '23514', null, '최소 금액은 정수');
select throws_ok($$insert into public.promo_rules (name, kind, amount_won, "when") values ('x', 'amount', 1000, '{"match":"all","conds":[{"type":"option","optionId":""}]}')$$, '23514', null, '옵션 조건은 옵션 id가 필요');
select throws_ok($$insert into public.promo_rules (name, kind, amount_won, "when") values ('x', 'amount', 1000, '{"match":"all","conds":"x"}')$$, '23514', null, '조건 목록은 배열');
select throws_ok($$insert into public.promo_rules (name, kind, amount_won, "when") values ('x', 'amount', 1000, '{"match":"all","conds":[{"type":"weekday"}]}')$$, '23514', null, '모르는 조건 종류 거부');
select throws_ok($$insert into public.auto_items (name, price, unit, "when") values ('x', 0, 'fixed', '{"match":"all","conds":[{"type":"subtotal_min","amount":1}]}')$$, '23514', null, '자동 항목은 최소 금액 조건 불가');
select throws_ok($$insert into public.options (group_id, name, price, attrs) select id, 'x', 0, '[]' from public.option_groups where name = '색상'$$, '23514', null, '옵션 속성은 객체');
select throws_ok(format($$insert into public.options (group_id, name, price) values (%L, 'x', 0)$$, current_setting('t.og')), '23503', null, '다른 업체 그룹에 옵션을 넣지 못한다');

-- 4. 그룹 삭제 → 옵션·연결·끈 옵션 함께 삭제
insert into public.option_groups (name, select_mode, required, unit) values ('삭제용', 'multi', false, 'fixed');
insert into public.options (group_id, name, price) select id, '삭제옵션', 0 from public.option_groups where name = '삭제용';
insert into public.product_option_groups (product_id, group_id) select p.id, g.id from public.products p, public.option_groups g where p.name = '3연동' and g.name = '삭제용';
insert into public.product_disabled_options (product_id, option_id) select p.id, o.id from public.products p, public.options o where p.name = '3연동' and o.name = '삭제옵션';
delete from public.option_groups where name = '삭제용';
select is((select count(*) from public.options where name = '삭제옵션'), 0::bigint, '그룹을 지우면 옵션도 지워진다');
select is((select count(*) from public.product_option_groups), 1::bigint, '그룹을 지우면 상품 연결도 지워진다');
select is((select count(*) from public.product_disabled_options), 1::bigint, '그룹을 지우면 끈 옵션 기록도 지워진다');

-- 5. 중지 업체: 읽기는 유지, 쓰기는 거부
select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select ok((select count(*) from public.products) > 0, '중지 업체도 카탈로그를 읽는다');
select throws_ok($$insert into public.products (name, price, leaves, auto) values ('y', 0, 1, false)$$, '42501', null, '중지 업체는 상품을 넣지 못한다');
with u as (update public.products set price = 1 returning 1) select is(count(*), 0::bigint, '중지 업체는 상품을 고치지 못한다') from u;
with d as (delete from public.products returning 1) select is(count(*), 0::bigint, '중지 업체는 상품을 지우지 못한다') from d;
with u as (update public.pricing_settings set vat_rate_pct = 0 returning 1) select is(count(*), 0::bigint, '중지 업체는 설정을 고치지 못한다') from u;

select * from finish();
rollback;
