-- 상품의 실측 치수 추가금, 게시본의 문 모양 (0045)
begin;
select no_plan();
set local client_min_messages = warning;

select set_config('t.owner', tests.make_user('size-owner@size.test')::text, true);
select set_config('t.staff', tests.make_user('size-staff@size.test')::text, true);
insert into public.tenants (name, slug) values ('치수 업체', 'size-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'size-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.staff')::uuid, 'staff');
insert into public.products (tenant_id, name, price, leaves, auto) values (current_setting('t.co')::uuid, 'P', 1000, 1, false);

select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok($$update public.products
  set width_base_mm = 1200, width_step_price = 15000, width_step_cost = 10000, height_base_mm = 2200$$,
  '가격표 편집자는 치수 추가금을 고친다');
select throws_ok($$update public.products set width_base_mm = 0$$, '23514', null, '기본 치수는 1mm 이상');
select throws_ok($$update public.products set height_step_price = -1$$, '23514', null, '추가금은 음수가 아니다');
update public.products set template_key = 'triple';
insert into public.option_groups (tenant_id, id, name, select_mode, unit)
  values (current_setting('t.co')::uuid, '20000000-0000-0000-0000-000000000045', 'G', 'single', 'fixed');
insert into public.options (tenant_id, group_id, name, price, attrs) values
  (current_setting('t.co')::uuid, '20000000-0000-0000-0000-000000000045', 'A', 0, '{"look":{"frame":"#111111"}}'),
  (current_setting('t.co')::uuid, '20000000-0000-0000-0000-000000000045', 'B', 0, '{"look":{"frame":"black"}}');
select lives_ok($$select public.price_list_publish()$$, '적용');
select is(public.price_list_current() -> 'doc' -> 'looks', 'true'::jsonb, '문 모양을 함께 게시했다는 표시');
select is(public.price_list_current() -> 'doc' -> 'products' -> 0 ->> 'template', 'triple', '상품의 문 모양이 문서에 들어간다');
select is((select jsonb_agg(o -> 'look') from jsonb_array_elements(public.price_list_current() -> 'doc' -> 'options') o where o ? 'look'),
  '[{"frame": "#111111"}]'::jsonb, '옵션 모양은 걸러진 값만 문서에 들어간다');
select is(public.price_list_current() -> 'doc' -> 'products' -> 0 -> 'widthExtra',
  '{"baseMm": 1200, "price": 15000, "cost": 10000}'::jsonb, '가로 추가금이 문서에 들어간다');
select is(public.price_list_current() -> 'doc' -> 'products' -> 0 -> 'heightExtra',
  '{"baseMm": 2200, "price": 0}'::jsonb, '금액을 비우면 0원이고 원가 키는 없다');

update public.products set template_key = 'unknown';
select lives_ok($$select public.price_list_publish()$$, '다시 적용');
select ok(not (public.price_list_current() -> 'doc' -> 'products' -> 0) ? 'template', '지원하지 않는 문 모양은 게시하지 않는다');

select tests.as_user(current_setting('t.staff')::uuid);
select is(public.price_list_current() -> 'doc' -> 'products' -> 0 -> 'widthExtra',
  '{"baseMm": 1200, "price": 15000}'::jsonb, 'cost 권한이 없으면 추가금 원가를 보지 못한다');

select * from finish();
rollback;
