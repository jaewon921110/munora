-- 견적안의 가격표 버전은 서버가 정한다 (0029)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할). v1은 할인 상한 50, v2는 10.
select set_config('t.c1', tests.make_user('ver-c1@ver.test')::text, true);
insert into public.tenants (name, slug) values ('버전 업체', 'ver-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'ver-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor');
insert into public.price_list_versions (tenant_id, seq, doc)
values (current_setting('t.co')::uuid, 1, '{"settings":{"maxDiscountPct":50}}');
select set_config('t.v1', (select id::text from public.price_list_versions where tenant_id = current_setting('t.co')::uuid and seq = 1), true);
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);

-- 고객 화면이 보내는 모양 그대로 넣고 고친다
create function pg_temp.new_quote(p_version text, p_pct integer) returns uuid
language sql
as $$
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (current_setting('t.x')::uuid, p_version::uuid,
          format('{"doors":[],"areaId":null,"custom":[],"discountPct":%s}', p_pct)::jsonb)
  returning id
$$;
create function pg_temp.discount(p_quote text, p_pct integer) returns text
language sql
as $$
  select format($q$update public.quotes set input = '{"doors":[],"areaId":null,"custom":[],"discountPct":%s}' where id = %L$q$,
                p_pct, p_quote)
$$;
create function pg_temp.version_of(p_quote text) returns text
language sql
as $$ select price_list_version_id::text from public.quotes where id = p_quote::uuid $$;
grant execute on function pg_temp.new_quote(text, integer), pg_temp.discount(text, integer), pg_temp.version_of(text)
  to authenticated;

-- v2가 나오기 전에 만든 초안 둘(할인 5%, 30%)
select tests.as_user(current_setting('t.c1')::uuid);
select set_config('t.low', pg_temp.new_quote(current_setting('t.v1'), 5)::text, true);
select set_config('t.high', pg_temp.new_quote(current_setting('t.v1'), 30)::text, true);
select set_config('t.signed', pg_temp.new_quote(current_setting('t.v1'), 40)::text, true);

select tests.as_service();
update public.quotes set status = 'signed' where id = current_setting('t.signed')::uuid;
insert into public.price_list_versions (tenant_id, seq, doc)
values (current_setting('t.co')::uuid, 2, '{"settings":{"maxDiscountPct":10}}');
select set_config('t.v2', (select id::text from public.price_list_versions where tenant_id = current_setting('t.co')::uuid and seq = 2), true);

-- 1. 새 견적안은 무엇을 보내든 지금 가격표를 쓴다
select tests.as_user(current_setting('t.c1')::uuid);
select set_config('t.new', pg_temp.new_quote(current_setting('t.v1'), 40)::text, true);
select is(pg_temp.version_of(current_setting('t.new')), current_setting('t.v2'), '옛 버전을 보내도 최신 버전으로 저장한다');

-- 2. 버전 변경은 최신으로만
select throws_ok(
  format('update public.quotes set price_list_version_id = %L where id = %L', current_setting('t.v1'), current_setting('t.new')),
  'P0001', 'conflict', '옛 버전으로 되돌리지 못한다');

-- 3. 옛 가격표에 고정된 초안: 저장된 할인은 유지하되, 지금 상한을 넘게 올리지 못한다
select lives_ok(pg_temp.discount(current_setting('t.low'), 10), '지금 상한까지는 올린다');
select throws_ok(pg_temp.discount(current_setting('t.low'), 11), 'P0001', 'discount_over_cap', '지금 상한을 넘게 올리지 못한다');
select lives_ok(pg_temp.discount(current_setting('t.high'), 30), '이미 저장된 할인은 그대로 저장된다');
select lives_ok(pg_temp.discount(current_setting('t.high'), 20), '낮출 수 있다');
select throws_ok(pg_temp.discount(current_setting('t.high'), 21), 'P0001', 'discount_over_cap', '낮춘 뒤에는 다시 올리지 못한다');
select is(pg_temp.version_of(current_setting('t.high')), current_setting('t.v1'), '입력만 고치면 버전은 그대로다');
select throws_ok(pg_temp.discount(current_setting('t.low'), 101), '23514', null, '입력 모양 검사는 그대로다');

-- 4. 최신 가격표로 바꾸는 것은 된다
select lives_ok(
  format('update public.quotes set price_list_version_id = %L where id = %L', current_setting('t.v2'), current_setting('t.low')),
  '최신 버전으로는 바꾼다');

-- 5. 재견적은 서명본의 버전과 할인을 잇는다(서버만 source_quote_id를 쓴다)
select set_config('t.re', public.quote_requote(current_setting('t.signed')::uuid)::text, true);
select is(pg_temp.version_of(current_setting('t.re')), current_setting('t.v1'), '재견적은 원본 버전');
select lives_ok(pg_temp.discount(current_setting('t.re'), 40), '재견적의 기존 할인은 유지된다');
select throws_ok(pg_temp.discount(current_setting('t.re'), 41), 'P0001', 'discount_over_cap', '재견적에서도 더 올리지 못한다');

select * from finish();
rollback;
