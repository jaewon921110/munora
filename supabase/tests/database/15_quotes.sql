-- 견적안, 견적 번호, 고정 가격표 버전 읽기 (0015)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.owner', tests.make_user('quote-owner@quote.test')::text, true);
select set_config('t.c1', tests.make_user('quote-c1@quote.test')::text, true);
select set_config('t.c2', tests.make_user('quote-c2@quote.test')::text, true);
select set_config('t.viewer', tests.make_user('quote-viewer@quote.test')::text, true);
select set_config('t.other_owner', tests.make_user('quote-other-owner@quote.test')::text, true);
insert into public.tenants (name, slug) values ('견적 업체', 'quote-co'), ('견적 타사', 'quote-other'), ('견적 번호', 'quote-num');
select set_config('t.co', (select id::text from public.tenants where slug = 'quote-co'), true);
select set_config('t.other', (select id::text from public.tenants where slug = 'quote-other'), true);
select set_config('t.num', (select id::text from public.tenants where slug = 'quote-num'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'staff'),
  (current_setting('t.co')::uuid, current_setting('t.c2')::uuid, 'staff'),
  (current_setting('t.other')::uuid, current_setting('t.other_owner')::uuid, 'owner');
insert into public.memberships (tenant_id, user_id, role, perms) values
  (current_setting('t.co')::uuid, current_setting('t.viewer')::uuid, 'staff', '{"view_all": true}');

-- 가격표 버전: 업체마다 한 개, 원가가 든 문서
insert into public.price_list_versions (tenant_id, seq, doc) values
  (current_setting('t.co')::uuid, 1, '{"products":[{"id":"p1","name":"P","price":1000,"cost":100}],"options":[],"autoItems":[]}'),
  (current_setting('t.other')::uuid, 1, '{"products":[{"id":"p1","name":"P","price":1000,"cost":100}],"options":[],"autoItems":[]}');
select set_config('t.pv_co', (select id::text from public.price_list_versions where tenant_id = current_setting('t.co')::uuid), true);
select set_config('t.pv_other', (select id::text from public.price_list_versions where tenant_id = current_setting('t.other')::uuid), true);

-- X: c1이 만든 상담 (c2는 보지 못한다)
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);

-- 1. 작성과 번호
select tests.as_user(current_setting('t.c1')::uuid);
with ins as (
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (current_setting('t.x')::uuid, current_setting('t.pv_co')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')
  returning id
)
select set_config('t.q1', id::text, true) from ins;
select ok(current_setting('t.q1', true) is not null, '작성자는 견적안을 만든다');

with ins as (
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (current_setting('t.x')::uuid, current_setting('t.pv_co')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')
  returning id
)
select set_config('t.q2', id::text, true) from ins;

select tests.as_service();
select matches((select quote_no from public.quotes where id = current_setting('t.q1')::uuid), '^\d{4}-0001$', '첫 번호는 연도-0001');
select matches((select quote_no from public.quotes where id = current_setting('t.q2')::uuid), '^\d{4}-0002$', '같은 업체·연도는 다음 번호');
select is((select created_by from public.quotes where id = current_setting('t.q1')::uuid), current_setting('t.c1')::uuid, '작성자는 호출자');
select set_config('t.q_other', tests.make_quote(current_setting('t.other')::uuid)::text, true);
select matches((select quote_no from public.quotes where id = current_setting('t.q_other')::uuid), '^\d{4}-0001$', '다른 업체는 따로 센다');
select col_is_unique('public', 'quotes', array['tenant_id', 'quote_no'], '견적 번호는 업체 안에서 유일하다');

select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input, quote_no) values (current_setting('t.x')::uuid, current_setting('t.pv_co')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}', '2026-9999')$$,
  '42501', null, '번호는 지정할 수 없다');

-- 2. 입력 모양 CHECK (23514)
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input) values (current_setting('t.x')::uuid, current_setting('t.pv_co')::uuid, (select jsonb_build_object('doors', jsonb_agg(1), 'areaId', null, 'custom', '[]'::jsonb, 'discountPct', 0) from generate_series(1, 31)))$$,
  '23514', null, '문 31개는 거부');
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input) values (current_setting('t.x')::uuid, current_setting('t.pv_co')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0,"x":1}')$$,
  '23514', null, '키가 하나 더 있으면 거부');
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input) values (current_setting('t.x')::uuid, current_setting('t.pv_co')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":101}')$$,
  '23514', null, '할인 101은 거부');
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input) values (current_setting('t.x')::uuid, current_setting('t.pv_co')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":1.5}')$$,
  '23514', null, '할인 소수는 거부');
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input) values (current_setting('t.x')::uuid, current_setting('t.pv_co')::uuid, '{"doors":[],"areaId":null,"custom":[{"name":"a","cost":1000}],"discountPct":0}')$$,
  '23514', null, '직접 입력 항목의 원가 키는 거부');
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input) values (current_setting('t.x')::uuid, current_setting('t.pv_co')::uuid, '{"doors":[],"areaId":1,"custom":[],"discountPct":0}')$$,
  '23514', null, 'areaId가 문자열도 null도 아니면 거부');

-- 3. 보기·쓰기는 상담을 따른다
select tests.as_user(current_setting('t.c2')::uuid);
select is((select count(*) from public.quotes where id = current_setting('t.q1')::uuid), 0::bigint, '남의 상담 견적안은 안 보인다');

select tests.as_user(current_setting('t.viewer')::uuid);
select is((select count(*) from public.quotes where id = current_setting('t.q1')::uuid), 1::bigint, 'view_all은 본다');
update public.quotes set input = '{"doors":[],"areaId":null,"custom":[],"discountPct":5}' where id = current_setting('t.q1')::uuid;
select tests.as_service();
select is((select version from public.quotes where id = current_setting('t.q1')::uuid), 1, 'view_all만 있으면 남의 견적안을 못 고친다(0행)');

select tests.as_user(current_setting('t.owner')::uuid);
update public.quotes set input = '{"doors":[],"areaId":null,"custom":[],"discountPct":5}' where id = current_setting('t.q1')::uuid;
select tests.as_service();
select is((select version from public.quotes where id = current_setting('t.q1')::uuid), 2, '사장이 고치면 version이 오른다');

-- 4. 종료된 상담과 지워진 상담
select tests.as_service();
update public.consults set status = 'closed' where id = current_setting('t.x')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input) values (current_setting('t.x')::uuid, current_setting('t.pv_co')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')$$,
  'P0001', 'consult_closed', '종료된 상담에는 견적안을 못 만든다');
select throws_ok(
  $$update public.quotes set input = input where consult_id = current_setting('t.x')::uuid$$,
  'P0001', 'consult_closed', '종료된 상담의 견적안은 못 고친다');

select tests.as_service();
update public.consults set status = 'open' where id = current_setting('t.x')::uuid;
select set_config('t.z', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
update public.consults set deleted_at = now() where id = current_setting('t.z')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input) values (current_setting('t.z')::uuid, current_setting('t.pv_co')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')$$,
  'P0001', 'consult_closed', '지워진 상담에는 견적안을 못 만든다');

-- 5. 서명된 견적안은 고정된다 (draft -> signed는 허용)
with ins as (
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (current_setting('t.x')::uuid, current_setting('t.pv_co')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')
  returning id
)
select set_config('t.d', id::text, true) from ins;
select tests.as_service();
update public.quotes set status = 'signed' where id = current_setting('t.q1')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(
  $$update public.quotes set input = input where id = current_setting('t.q1')::uuid$$,
  'P0001', 'quote_signed', '사장도 서명된 견적안을 못 고친다');
select throws_ok(
  $$delete from public.quotes where id = current_setting('t.q1')::uuid$$,
  'P0001', 'quote_signed', '사장도 못 지운다');
select tests.as_service();
select throws_ok(
  $$update public.quotes set status = 'draft' where id = current_setting('t.q1')::uuid$$,
  'P0001', 'quote_signed', 'postgres(소유자)도 서명된 견적안을 못 고친다');
select throws_ok('truncate public.quotes cascade', 'P0001', 'forbidden', 'TRUNCATE는 거부');
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok($$delete from public.quotes where id = current_setting('t.d')::uuid$$, '초안은 지울 수 있다');

-- 6. 고정 가격표 버전 읽기: 원가는 cost 권한자에게만, 보이지 않는 견적안은 not_found
select tests.as_user(current_setting('t.viewer')::uuid);
select ok(not jsonb_path_exists(public.price_list_version_for_quote(current_setting('t.q1')::uuid) -> 'doc', 'lax $.**.cost'), 'cost 없는 구성원은 원가 없이 읽는다');
select is(jsonb_array_length(public.price_list_version_for_quote(current_setting('t.q1')::uuid) -> 'doc' -> 'products'), 1, '원가만 빠지고 상품은 그대로');

select tests.as_user(current_setting('t.owner')::uuid);
select ok(jsonb_path_exists(public.price_list_version_for_quote(current_setting('t.q1')::uuid) -> 'doc', 'lax $.**.cost'), 'cost 권한자는 원가까지 읽는다');
select is((public.price_list_version_for_quote(current_setting('t.q1')::uuid) ->> 'id')::uuid, current_setting('t.pv_co')::uuid, '견적안이 가리키는 가격표 버전을 돌려준다');

select tests.as_user(current_setting('t.c2')::uuid);
select throws_ok(
  format('select public.price_list_version_for_quote(%L)', current_setting('t.q1')),
  'P0001', 'not_found', '안 보이는 견적안의 버전은 못 읽는다');

select tests.as_user(current_setting('t.other_owner')::uuid);
select throws_ok(
  format('select public.price_list_version_for_quote(%L)', current_setting('t.q1')),
  'P0001', 'not_found', '다른 업체 견적안의 버전은 못 읽는다');

-- 7. 함수와 표 권한
select ok(has_function_privilege('authenticated', 'public.price_list_version_for_quote(uuid)', 'execute'), '가격표 읽기 함수는 authenticated가 부른다');
select ok(not has_function_privilege('anon', 'public.price_list_version_for_quote(uuid)', 'execute'), '가격표 읽기 함수는 anon이 못 부른다');
select ok(has_function_privilege('authenticated', 'private.my_consult_writable(uuid,uuid)', 'execute'), 'my_consult_writable은 authenticated가 부른다(RLS용)');
select ok(has_function_privilege('authenticated', 'private.valid_quote_input(jsonb)', 'execute'), 'valid_quote_input은 authenticated가 부른다');
select ok(not has_function_privilege('authenticated', 'private.next_quote_no(uuid,timestamptz)', 'execute'), '번호 함수는 API 역할이 못 부른다');
select ok(not has_function_privilege('authenticated', 'private.strip_doc_cost(jsonb)', 'execute'), '원가 제거 함수는 API 역할이 못 부른다');
select ok(not has_table_privilege('authenticated', 'private.quote_counters', 'select'), '번호 카운터는 API 역할이 못 읽는다');

-- 8. 번호 한도: 서울 시각으로 해가 바뀌고, 9999 다음은 자릿수가 늘어난다 (서비스 역할)
select tests.as_service();
select is(private.next_quote_no(current_setting('t.num')::uuid, '2026-12-31 14:59:59+00'), '2026-0001', '서울 12-31 23:59는 2026');
select is(private.next_quote_no(current_setting('t.num')::uuid, '2026-12-31 15:00:00+00'), '2027-0001', '서울 01-01 00:00은 2027');
update private.quote_counters set last = 9999 where tenant_id = current_setting('t.num')::uuid and year = 2027;
select is(private.next_quote_no(current_setting('t.num')::uuid, '2027-06-01 00:00:00+00'), '2027-10000', '9999 다음은 자릿수를 늘린다');

-- 9. 중지 업체: 견적안을 못 만든다
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input) values (current_setting('t.x')::uuid, current_setting('t.pv_co')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')$$,
  '42501', null, '중지 업체는 견적안을 못 만든다');

select * from finish();
rollback;
