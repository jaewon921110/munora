-- 서명본(추가 전용)과 서버 전용 서명 함수 (0017)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할). 서명은 상담 구성원 중 sign 권한이 있는 counselor가 한다.
select set_config('t.owner', tests.make_user('sign-owner@sign.test')::text, true);
select set_config('t.c1', tests.make_user('sign-c1@sign.test')::text, true);
select set_config('t.c2', tests.make_user('sign-c2@sign.test')::text, true);
select set_config('t.viewer', tests.make_user('sign-viewer@sign.test')::text, true);
select set_config('t.other_owner', tests.make_user('sign-other-owner@sign.test')::text, true);
insert into public.tenants (name, slug) values ('서명 업체', 'sign-co'), ('서명 타사', 'sign-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'sign-co'), true);
select set_config('t.other', (select id::text from public.tenants where slug = 'sign-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.c2')::uuid, 'counselor'),
  (current_setting('t.other')::uuid, current_setting('t.other_owner')::uuid, 'owner');
insert into public.memberships (tenant_id, user_id, role, perms) values
  (current_setting('t.co')::uuid, current_setting('t.viewer')::uuid, 'staff', '{"view_all": true}');

select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);

-- X: c1이 만든 상담. 문 1개인 초안 Q(version 1). Z: 문 0개인 초안(같은 상담 권한).
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.x')::uuid, current_setting('t.pv')::uuid,
        '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.c1')::uuid);
select set_config('t.q', (select id::text from public.quotes where consult_id = current_setting('t.x')::uuid), true);

select set_config('t.x2', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.x2')::uuid, current_setting('t.pv')::uuid,
        '{"doors":[],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.c1')::uuid);
select set_config('t.z', (select id::text from public.quotes where consult_id = current_setting('t.x2')::uuid), true);

-- 서명 인자 기본값
select set_config('t.png', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', true);
select set_config('t.snap', '{"input":{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0},"result":{"total":1000}}', true);
select set_config('t.costs', '{"total":600}', true);

-- 서명 호출 도우미(서비스 역할에서만 부른다). 인자는 이름으로 바꿔 쓴다.
create function pg_temp.sign(
  p_user uuid, p_quote uuid, p_version integer,
  p_name text default '김고객',
  p_png text default current_setting('t.png'),
  p_snap jsonb default current_setting('t.snap')::jsonb,
  p_costs jsonb default current_setting('t.costs')::jsonb
) returns uuid
language sql
as $$
  select public.quote_sign_commit(p_user, p_quote, p_version, p_name, p_png, p_snap, p_costs,
                                  '<html></html>', '{"name":"아네모네"}'::jsonb)
$$;

-- 1. 실행 권한과 표 권한
select ok(not has_table_privilege('service_role', 'public.quote_signatures', 'INSERT'), 'service_role은 서명본을 직접 넣지 못한다');
select ok(not has_table_privilege('service_role', 'public.quote_signatures', 'UPDATE'), 'service_role은 서명본을 직접 고치지 못한다');
select ok(not has_table_privilege('service_role', 'public.quote_signatures', 'DELETE'), 'service_role은 서명본을 직접 지우지 못한다');
select ok(not has_table_privilege('service_role', 'public.quote_signature_costs', 'INSERT'), 'service_role은 서명 원가를 직접 넣지 못한다');
select ok(not has_table_privilege('service_role', 'public.quote_signature_costs', 'UPDATE'), 'service_role은 서명 원가를 직접 고치지 못한다');
select ok(not has_table_privilege('service_role', 'public.quote_signature_costs', 'DELETE'), 'service_role은 서명 원가를 직접 지우지 못한다');
select ok(has_table_privilege('service_role', 'public.quote_signatures', 'SELECT'), 'service_role은 서명본을 읽는다(Edge Function)');
select ok(has_table_privilege('service_role', 'public.quote_signature_costs', 'SELECT'), 'service_role은 서명 원가를 읽는다(Edge Function)');
select ok(has_column_privilege('service_role', 'public.price_list_versions', 'id', 'SELECT')
  and has_column_privilege('service_role', 'public.price_list_versions', 'doc', 'SELECT'), 'service_role은 가격표의 id·doc을 읽는다(Edge Function, 0047)');
select is((select count(*)::int from information_schema.columns c
  where c.table_schema = 'public' and c.table_name = 'price_list_versions' and c.column_name not in ('id', 'doc')
    and has_column_privilege('service_role', 'public.price_list_versions', c.column_name::text, 'SELECT')), 0, 'service_role은 가격표의 다른 열은 읽지 않는다');
select ok(not has_function_privilege('authenticated', 'public.quote_sign_commit(uuid,uuid,integer,text,text,jsonb,jsonb,text,jsonb,timestamptz,timestamptz)', 'execute'), 'authenticated는 서명 함수를 못 부른다');
select ok(not has_function_privilege('anon', 'public.quote_sign_commit(uuid,uuid,integer,text,text,jsonb,jsonb,text,jsonb,timestamptz,timestamptz)', 'execute'), 'anon도 못 부른다');
select ok(has_function_privilege('service_role', 'public.quote_sign_commit(uuid,uuid,integer,text,text,jsonb,jsonb,text,jsonb,timestamptz,timestamptz)', 'execute'), 'service_role은 부른다');
select ok(not has_function_privilege('authenticated', 'private.audit_as(uuid,uuid,text,text,text,jsonb)', 'execute'), 'audit_as는 API 역할이 못 부른다');
select ok(not has_function_privilege('service_role', 'private.audit_as(uuid,uuid,text,text,text,jsonb)', 'execute'), 'audit_as는 service_role도 못 부른다');

select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$select public.quote_sign_commit(current_setting('t.c1')::uuid, current_setting('t.q')::uuid, 1, '김고객', current_setting('t.png'), current_setting('t.snap')::jsonb, current_setting('t.costs')::jsonb, '<html></html>', '{"name":"아네모네"}'::jsonb)$$,
  '42501', null, '사용자로 부르면 거부');

-- 2. 거부 경우 (서비스 역할로 호출)
select tests.as_service();
select throws_ok(
  $$select pg_temp.sign(current_setting('t.viewer')::uuid, current_setting('t.q')::uuid, 1)$$,
  'P0001', 'forbidden', 'sign 권한 없음(staff)');
select throws_ok(
  $$select pg_temp.sign(current_setting('t.other_owner')::uuid, current_setting('t.q')::uuid, 1)$$,
  'P0001', 'not_found', '다른 업체 사장이 이 견적안을 서명하면 안 보인다');
select throws_ok(
  $$select pg_temp.sign(current_setting('t.c2')::uuid, current_setting('t.q')::uuid, 1)$$,
  'P0001', 'not_found', 'sign은 있지만 상담이 안 보이는 구성원');
select throws_ok(
  $$select pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.q')::uuid, 2)$$,
  'P0001', 'conflict', '오래된 version');
select throws_ok(
  $$select pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.q')::uuid, null::integer)$$,
  'P0001', 'conflict', 'version이 null이면 거부');
select throws_ok(
  $$select pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.z')::uuid, 1)$$,
  'P0001', 'invalid_input', '문 없는 견적안');
select throws_ok(
  $$select pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.q')::uuid, 1, p_snap => '{"input":{"doors":[]},"result":{"doors":[{"items":[{"name":"x","cost":100}]}]}}'::jsonb)$$,
  '23514', null, '스냅샷에 원가가 있으면 거부');
select throws_ok(
  $$select pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.q')::uuid, 1, p_png => 'data:image/jpeg;base64,iVBORw0KGgo=')$$,
  '23514', null, 'PNG가 아니면 거부');
select throws_ok(
  $$select pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.q')::uuid, 1, p_png => 'data:image/png;base64,iVBORw0KGgo' || repeat('A', 273058))$$,
  '23514', null, '200KB 초과 거부');
select throws_ok(
  $$select pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.q')::uuid, 1, p_name => '  ')$$,
  '23514', null, '빈 고객 이름 거부');

-- 업체 중지 → forbidden, 상담 종료 → consult_closed (각각 되돌린다)
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select throws_ok(
  $$select pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.q')::uuid, 1)$$,
  'P0001', 'forbidden', '중지된 업체는 서명 못 한다');
update public.tenants set status = 'trial' where id = current_setting('t.co')::uuid;

update public.consults set status = 'closed' where id = current_setting('t.x')::uuid;
select throws_ok(
  $$select pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.q')::uuid, 1)$$,
  'P0001', 'consult_closed', '종료된 상담은 서명 못 한다');
update public.consults set status = 'open' where id = current_setting('t.x')::uuid;

-- 3. 성공
select set_config('t.S', pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.q')::uuid, 1)::text, true);
select ok(current_setting('t.S', true) is not null, '서명 저장');
select is((select status from public.quotes where id = current_setting('t.q')::uuid), 'signed', '견적안 signed');
select is((select status from public.consults where id = current_setting('t.x')::uuid), 'signed', '상담 signed');
select is((select signed_quote_id from public.consults where id = current_setting('t.x')::uuid), current_setting('t.q')::uuid, '상담이 유효 서명본의 견적안을 가리킨다');
select is((select signed_by from public.quote_signatures where id = current_setting('t.S')::uuid), current_setting('t.c1')::uuid, '서명자는 넘겨받은 사용자');
select is((select signer_name from public.quote_signatures where id = current_setting('t.S')::uuid), '김고객', '고객 이름을 저장한다');
select is((select actor from public.audit_log where action = 'quote.sign'), current_setting('t.c1')::uuid, '감사 기록 actor는 사용자');
select is((select count(*) from public.quote_signature_costs where signature_id = current_setting('t.S')::uuid), 1::bigint, '서명 원가 행이 함께 남는다');
select throws_ok(
  $$select pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.q')::uuid, 1)$$,
  'P0001', 'conflict', '두 번 서명 거부');
select is((select count(*) from public.quote_signatures where quote_id = current_setting('t.q')::uuid), 1::bigint, '서명본은 하나');

-- 4. 서명본 고정 (모든 역할)
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$update public.quote_signatures set signer_name = 'x'$$, '42501', null, '사장은 update 권한이 없다');

select tests.as_service();
select throws_ok($$update public.quote_signatures set signer_name = 'x'$$, 'P0001', 'quote signatures are append-only', 'postgres(소유자)도 서명본을 못 고친다');
select throws_ok($$delete from public.quote_signatures$$, 'P0001', 'quote signatures are append-only', 'postgres(소유자)도 서명본을 못 지운다');
select throws_ok($$truncate public.quote_signatures cascade$$, 'P0001', 'quote signatures are append-only', '서명본 TRUNCATE 거부');
select throws_ok($$update public.quote_signature_costs set costs = '{}'$$, 'P0001', 'quote signatures are append-only', 'postgres(소유자)도 서명 원가를 못 고친다');
select throws_ok($$delete from public.quote_signature_costs$$, 'P0001', 'quote signatures are append-only', 'postgres(소유자)도 서명 원가를 못 지운다');
select throws_ok($$truncate public.quote_signature_costs$$, 'P0001', 'quote signatures are append-only', '서명 원가 TRUNCATE 거부');

-- 5. 읽기와 원가
select tests.as_user(current_setting('t.viewer')::uuid);
select is((select count(*) from public.quote_signatures where id = current_setting('t.S')::uuid), 1::bigint, 'view_all은 서명본을 본다');
select is((select count(*) from public.quote_signature_costs where signature_id = current_setting('t.S')::uuid), 0::bigint, 'cost 없으면 서명 원가를 못 본다');

select tests.as_user(current_setting('t.owner')::uuid);
select is((select count(*) from public.quote_signature_costs where signature_id = current_setting('t.S')::uuid), 1::bigint, '사장은 서명 원가를 본다');

select tests.as_user(current_setting('t.c2')::uuid);
select is((select count(*) from public.quote_signatures where id = current_setting('t.S')::uuid), 0::bigint, '안 보이는 상담의 서명본은 안 보인다');

-- 6. 재견적 후 새 안을 서명하면 유효 서명본이 바뀌고 예전 서명본은 남는다
select tests.as_user(current_setting('t.c1')::uuid);
select set_config('t.R', public.quote_requote(current_setting('t.q')::uuid)::text, true);
update public.quotes set input = '{"doors":[{"w":1000}],"areaId":null,"custom":[],"discountPct":0}' where id = current_setting('t.R')::uuid;

select tests.as_service();
select set_config('t.S2', pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.R')::uuid,
  (select version from public.quotes where id = current_setting('t.R')::uuid))::text, true);
select is((select signed_quote_id from public.consults where id = current_setting('t.x')::uuid), current_setting('t.R')::uuid, '유효 서명본이 새 안으로 바뀐다');
select is((select count(*) from public.quote_signatures where quote_id = current_setting('t.q')::uuid), 1::bigint, '예전 서명본은 남는다');

select * from finish();
rollback;
