-- 적용하지 않은 변경 수와 현재 가격표 읽기 (0012)
begin;
select no_plan();

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.owner', tests.make_user('read-owner@read.test')::text, true);
select set_config('t.staff', tests.make_user('read-staff@read.test')::text, true);
select set_config('t.outsider', tests.make_user('read-outsider@read.test')::text, true);
select set_config('t.priceonly', tests.make_user('read-priceonly@read.test')::text, true);
insert into public.tenants (name, slug) values ('읽기 업체', 'read-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'read-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.staff')::uuid, 'staff');
insert into public.memberships (tenant_id, user_id, role, perms) values
  (current_setting('t.co')::uuid, current_setting('t.priceonly')::uuid, 'staff', '{"settings": true, "cost": false}');
insert into public.products (tenant_id, name, price, cost, leaves, auto) values (current_setting('t.co')::uuid, 'P', 1000, 900, 1, false);
insert into public.option_groups (tenant_id, name, select_mode, required, unit) values (current_setting('t.co')::uuid, 'G', 'single', true, 'fixed');
insert into public.options (tenant_id, group_id, name, price, cost, sort_order)
select current_setting('t.co')::uuid, id, 'O1', 100, 100, 1 from public.option_groups where name = 'G';
insert into public.options (tenant_id, group_id, name, price, sort_order)
select current_setting('t.co')::uuid, id, 'O2', 200, 2 from public.option_groups where name = 'G';
insert into public.product_option_groups (tenant_id, product_id, group_id)
select current_setting('t.co')::uuid, p.id, g.id from public.products p, public.option_groups g where p.name = 'P' and g.name = 'G';

-- 1. 변경 수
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

-- 순서만 바뀐 경우도 적용할 것이 있다고 센다(요소 내용은 같고 배열 순서만 다름)
select lives_ok($$select public.price_list_publish()$$, '다시 적용');
select lives_ok($$insert into public.options (group_id, name, price, sort_order) select id, 'O3', 300, 3 from public.option_groups where name = 'G'$$, '옵션 추가');
select lives_ok($$select public.price_list_publish()$$, '세 번째 적용');
select lives_ok($$update public.options set sort_order = 9 where name = 'O2'$$, '옵션 순서만 바꿈');
select is(public.price_list_pending(), 1, '순서만 바뀌어도 1건');

-- 2. 현재 버전 읽기와 원가 숨김
select is((public.price_list_current() ->> 'seq')::int, 3, '현재 버전은 가장 큰 순번');
select is((public.price_list_current() -> 'doc' -> 'products' -> 0 ->> 'cost')::int, 900, 'cost 권한자는 원가를 본다');
select tests.as_user(current_setting('t.staff')::uuid);
select throws_ok($$select public.price_list_pending()$$, 'P0001', 'forbidden', '영업팀은 변경 수를 못 본다');
select is((public.price_list_current() ->> 'seq')::int, 3, '영업팀도 현재 버전을 읽는다');
select ok(not exists (
  select 1 from jsonb_array_elements(public.price_list_current() -> 'doc' -> 'products') e where e ? 'cost'
  union all
  select 1 from jsonb_array_elements(public.price_list_current() -> 'doc' -> 'options') e where e ? 'cost'
  union all
  select 1 from jsonb_array_elements(public.price_list_current() -> 'doc' -> 'autoItems') e where e ? 'cost'
), 'cost 권한 없으면 상품·옵션·자동 항목 어디에도 원가 키가 없다');
select is(jsonb_array_length(public.price_list_current() -> 'doc' -> 'options'), 2, '원가만 빠지고 요소는 그대로');

-- 2-1. settings만 있고 cost가 없으면: 버전 표(원가 포함)는 못 읽고, price_list_current는 원가 없이 읽는다
select tests.as_user(current_setting('t.priceonly')::uuid);
select is((select count(*) from public.price_list_versions), 0::bigint, 'cost 없는 설정 권한자는 버전 표를 읽지 못한다');
select ok(not exists (
  select 1 from jsonb_array_elements(public.price_list_current() -> 'doc' -> 'products') e where e ? 'cost'
), 'cost 없는 설정 권한자의 현재 버전에도 원가 키가 없다');
select throws_ok($$select public.price_list_pending()$$, 'P0001', 'forbidden', 'cost 없는 설정 권한자는 변경 수를 못 본다');
select throws_ok($$select public.price_list_publish()$$, 'P0001', 'forbidden', 'cost 없는 설정 권한자는 적용하지 못한다');

-- 3. 업체 밖 사람과 중지 업체
select tests.as_user(current_setting('t.outsider')::uuid);
select throws_ok($$select public.price_list_current()$$, 'P0001', 'forbidden', '업체 밖 사람은 읽지 못한다');
select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select is((public.price_list_current() ->> 'seq')::int, 3, '중지 업체도 현재 버전을 읽는다');
select is(public.price_list_pending(), 1, '중지 업체도 변경 수를 본다');

select * from finish();
rollback;
