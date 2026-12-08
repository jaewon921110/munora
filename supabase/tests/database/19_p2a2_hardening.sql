-- p2a-2 최종 리뷰 수정 (0019): 원가 추정 비율 누출, 상담 상태 오라클, service_role 쓰기 권한, 열 권한 공백, 업체 격리
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.owner', tests.make_user('hard-owner@hard.test')::text, true);
select set_config('t.viewer', tests.make_user('hard-viewer@hard.test')::text, true);
select set_config('t.c1', tests.make_user('hard-c1@hard.test')::text, true);
select set_config('t.c2', tests.make_user('hard-c2@hard.test')::text, true);
select set_config('t.other_owner', tests.make_user('hard-other-owner@hard.test')::text, true);
insert into public.tenants (name, slug) values ('강화 업체', 'hard-co'), ('강화 타사', 'hard-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'hard-co'), true);
select set_config('t.other', (select id::text from public.tenants where slug = 'hard-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'staff'),
  (current_setting('t.co')::uuid, current_setting('t.c2')::uuid, 'staff'),
  (current_setting('t.other')::uuid, current_setting('t.other_owner')::uuid, 'owner');
insert into public.memberships (tenant_id, user_id, role, perms) values
  (current_setting('t.co')::uuid, current_setting('t.viewer')::uuid, 'staff', '{"view_all": true}');

-- 가격표 버전: 추정 원가 비율 60, 원가가 든 상품
insert into public.price_list_versions (tenant_id, seq, doc) values
  (current_setting('t.co')::uuid, 1,
   '{"settings":{"vatRatePct":10,"vatDisplay":"exclusive","maxDiscountPct":50,"discountWarnPct":20,"costEstimatePct":60},"products":[{"id":"p1","name":"P","price":1000,"cost":100}],"options":[],"autoItems":[]}');
select set_config('t.pv', (select id::text from public.price_list_versions where tenant_id = current_setting('t.co')::uuid), true);

-- 1. 원가 추정 비율 (C1): 원가 권한 없는 구성원에게는 0, 원가 권한자에게는 저장된 값
select set_config('t.q', tests.make_quote(current_setting('t.co')::uuid)::text, true);
select tests.as_user(current_setting('t.viewer')::uuid);
select is(public.price_list_current() -> 'doc' -> 'settings' ->> 'costEstimatePct', '0', '원가 없는 구성원: 현재 버전의 추정 비율은 0');
select is(public.price_list_version_for_quote(current_setting('t.q')::uuid) -> 'doc' -> 'settings' ->> 'costEstimatePct', '0', '원가 없는 구성원: 고정 버전의 추정 비율은 0');
select is(public.price_list_current() -> 'doc' -> 'settings' ->> 'vatRatePct', '10', '원가 없는 구성원도 나머지 설정은 그대로');
select tests.as_user(current_setting('t.owner')::uuid);
select is(public.price_list_current() -> 'doc' -> 'settings' ->> 'costEstimatePct', '60', '원가 권한자: 현재 버전의 추정 비율을 그대로 본다');
select is(public.price_list_version_for_quote(current_setting('t.q')::uuid) -> 'doc' -> 'settings' ->> 'costEstimatePct', '60', '원가 권한자: 고정 버전의 추정 비율을 그대로 본다');

-- 2. 종료 상담 상태 오라클 (I1): 같은 업체라도 상담이 안 보이면 상태를 알리지 않고 RLS(42501)로 거부한다
select tests.as_service();
select set_config('t.cx', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select tests.as_user(current_setting('t.c1')::uuid);
with ins as (
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (current_setting('t.cx')::uuid, current_setting('t.pv')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')
  returning id
)
select set_config('t.qx', id::text, true) from ins;
select tests.as_service();
update public.consults set status = 'closed' where id = current_setting('t.cx')::uuid;

select tests.as_user(current_setting('t.c2')::uuid);
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input) values (current_setting('t.cx')::uuid, current_setting('t.pv')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')$$,
  '42501', null, '안 보이는 종료 상담에 견적안을 넣으면 상태를 말하지 않고 42501로 거부한다');
select lives_ok(
  $$update public.quotes set input = input where id = current_setting('t.qx')::uuid$$,
  '안 보이는 종료 상담의 견적안 고치기는 오류 없이 0행이다');

select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input) values (current_setting('t.cx')::uuid, current_setting('t.pv')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')$$,
  'P0001', 'consult_closed', '쓸 수 있는 작성자는 종료 상담이라는 사유를 본다');

-- 3. service_role의 직접 쓰기 차단 (I2): 표 권한 증명, 그리고 실제 역할 전환으로도 거부
select ok(not (has_table_privilege('service_role', 'public.consults', 'INSERT')
  or has_table_privilege('service_role', 'public.consults', 'UPDATE')
  or has_table_privilege('service_role', 'public.consults', 'DELETE')
  or has_table_privilege('service_role', 'public.consults', 'TRUNCATE')), 'service_role은 상담 표에 쓰지 못한다');
select ok(not (has_table_privilege('service_role', 'public.quotes', 'INSERT')
  or has_table_privilege('service_role', 'public.quotes', 'UPDATE')
  or has_table_privilege('service_role', 'public.quotes', 'DELETE')
  or has_table_privilege('service_role', 'public.quotes', 'TRUNCATE')), 'service_role은 견적안 표에 쓰지 못한다');
select ok(not (has_table_privilege('service_role', 'public.quote_costs', 'INSERT')
  or has_table_privilege('service_role', 'public.quote_costs', 'UPDATE')
  or has_table_privilege('service_role', 'public.quote_costs', 'DELETE')
  or has_table_privilege('service_role', 'public.quote_costs', 'TRUNCATE')), 'service_role은 원가 표에 쓰지 못한다');
select ok(not (has_table_privilege('service_role', 'public.tenant_profiles', 'INSERT')
  or has_table_privilege('service_role', 'public.tenant_profiles', 'UPDATE')
  or has_table_privilege('service_role', 'public.tenant_profiles', 'DELETE')
  or has_table_privilege('service_role', 'public.tenant_profiles', 'TRUNCATE')), 'service_role은 업체 정보 표에 쓰지 못한다');
select ok(has_table_privilege('service_role', 'public.consults', 'SELECT')
  and has_table_privilege('service_role', 'public.quotes', 'SELECT')
  and has_table_privilege('service_role', 'public.quote_costs', 'SELECT')
  and has_table_privilege('service_role', 'public.tenant_profiles', 'SELECT'), 'service_role은 네 표를 읽는다(Edge Function)');

select tests.as_service();
set local role service_role;
select throws_ok($$update public.consults set status = 'open'$$, '42501', null, 'service_role은 상담 상태를 직접 바꾸지 못한다');
select throws_ok($$update public.quotes set status = 'draft'$$, '42501', null, 'service_role은 견적안 상태를 직접 바꾸지 못한다');
select throws_ok($$delete from public.quote_costs$$, '42501', null, 'service_role은 원가 표를 직접 지우지 못한다');
select tests.as_service();

-- 4. 열 권한 (I5): 쓰기 권한이 있어도 보호 열은 직접 못 쓴다
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input, status) values (current_setting('t.cx')::uuid, current_setting('t.pv')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}', 'signed')$$,
  '42501', null, '작성자도 견적안 상태를 넣을 수 없다(insert)');
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input, created_by) values (current_setting('t.cx')::uuid, current_setting('t.pv')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}', gen_random_uuid())$$,
  '42501', null, '작성자도 작성자 열을 지정할 수 없다(insert)');
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input, quote_no) values (current_setting('t.cx')::uuid, current_setting('t.pv')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}', '2026-9999')$$,
  '42501', null, '작성자도 견적 번호를 지정할 수 없다(insert)');
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input, tenant_id) values (current_setting('t.cx')::uuid, current_setting('t.pv')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.other')::uuid)$$,
  '42501', null, '작성자도 업체 열을 지정할 수 없다(insert)');
select throws_ok(
  $$insert into public.quotes (consult_id, price_list_version_id, input, source_quote_id) values (current_setting('t.cx')::uuid, current_setting('t.pv')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.qx')::uuid)$$,
  '42501', null, '작성자도 원본 견적안 열을 지정할 수 없다(insert)');
select throws_ok($$update public.quotes set status = 'signed' where id = current_setting('t.qx')::uuid$$, '42501', null, '작성자도 상태를 바꿀 수 없다(update)');
select throws_ok($$update public.quotes set created_by = gen_random_uuid() where id = current_setting('t.qx')::uuid$$, '42501', null, '작성자도 작성자 열을 바꿀 수 없다(update)');
select throws_ok($$update public.quotes set quote_no = '2026-0000' where id = current_setting('t.qx')::uuid$$, '42501', null, '작성자도 견적 번호를 바꿀 수 없다(update)');
select throws_ok($$update public.quotes set tenant_id = current_setting('t.other')::uuid where id = current_setting('t.qx')::uuid$$, '42501', null, '작성자도 업체 열을 바꿀 수 없다(update)');
select throws_ok($$update public.quotes set source_quote_id = null where id = current_setting('t.qx')::uuid$$, '42501', null, '작성자도 원본 견적안 열을 바꿀 수 없다(update)');

-- 5. 업체 격리는 RLS만으로도 막힌다 (I5): 다른 업체 사장이 이 상담을 고치면 0행이다
select tests.as_user(current_setting('t.other_owner')::uuid);
select lives_ok($$insert into public.consults (customer_name) values ('타사 상담')$$, '타사 사장은 자기 업체에 상담을 만든다');
select lives_ok(format($$update public.consults set memo = 'hijack' where id = %L$$, current_setting('t.cx')), '타사 사장의 남의 상담 고치기는 오류 없이 0행이다');
select tests.as_service();
select is((select memo from public.consults where id = current_setting('t.cx')::uuid), '', '남의 상담은 그대로다(postgres 확인)');
select is((select tenant_id from public.consults where customer_name = '타사 상담'), current_setting('t.other')::uuid, '새 상담은 타사 업체에 들어간다');

select * from finish();
rollback;
