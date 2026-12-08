-- p2a-2 보안 스캔 수정 (0020): F1 닫힌 상담의 초안 견적안 삭제, F2 원가 검사와 서명의 경쟁
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.c1', tests.make_user('scan-c1@scan.test')::text, true);
select set_config('t.c2', tests.make_user('scan-c2@scan.test')::text, true);
insert into public.tenants (name, slug) values ('스캔 업체', 'scan-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'scan-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'staff'),
  (current_setting('t.co')::uuid, current_setting('t.c2')::uuid, 'staff');
select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);

-- c1이 만든 상담 셋(열림·닫힘·삭제)과 각 초안 견적안
select set_config('t.open', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.closed', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.gone', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select tests.as_user(current_setting('t.c1')::uuid);
with ins as (
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (current_setting('t.open')::uuid, current_setting('t.pv')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')
  returning id
) select set_config('t.q_open', id::text, true) from ins;
with ins as (
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (current_setting('t.closed')::uuid, current_setting('t.pv')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')
  returning id
) select set_config('t.q_closed', id::text, true) from ins;
with ins as (
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (current_setting('t.gone')::uuid, current_setting('t.pv')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')
  returning id
) select set_config('t.q_gone', id::text, true) from ins;
select tests.as_service();
update public.consults set status = 'closed' where id = current_setting('t.closed')::uuid;
update public.consults set deleted_at = now() where id = current_setting('t.gone')::uuid;

-- 1. F1: 닫힌(또는 지운) 상담의 초안 견적안은 쓰기 권한자도 지우지 못한다
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok($$delete from public.quotes where id = current_setting('t.q_closed')::uuid$$,
  'P0001', 'consult_closed', '닫힌 상담의 초안 견적안은 작성자도 지우지 못한다');
-- 지운 상담의 견적안은 RLS(my_consult_writable)가 먼저 숨기므로 0행이다
select lives_ok($$delete from public.quotes where id = current_setting('t.q_gone')::uuid$$,
  '지운 상담의 초안 견적안 삭제는 오류 없이 0행이다');

-- 쓸 수 없는 사용자에게는 상태를 알리지 않는다(RLS로 0행)
select tests.as_user(current_setting('t.c2')::uuid);
select lives_ok($$delete from public.quotes where id = current_setting('t.q_closed')::uuid$$,
  '상담이 안 보이는 구성원의 삭제는 오류 없이 0행이다');

select tests.as_service();
select is((select count(*)::int from public.quotes where id in (current_setting('t.q_closed')::uuid, current_setting('t.q_gone')::uuid)), 2,
  '닫힌·지운 상담의 견적안은 남아 있다');

-- 열린 상담의 초안은 그대로 지울 수 있다
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok($$delete from public.quotes where id = current_setting('t.q_open')::uuid$$, '열린 상담의 초안은 지울 수 있다');
select tests.as_service();
select is((select count(*)::int from public.quotes where id = current_setting('t.q_open')::uuid), 0, '열린 상담의 초안은 지워졌다');

-- 다시 열면 지울 수 있다
update public.consults set status = 'open' where id = current_setting('t.closed')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok($$delete from public.quotes where id = current_setting('t.q_closed')::uuid$$, '다시 연 상담의 초안은 지울 수 있다');
select tests.as_service();
select is((select count(*)::int from public.quotes where id = current_setting('t.q_closed')::uuid), 0, '다시 연 상담의 초안은 지워졌다');

-- 2. F2: 원가 검사는 견적안 행을 공유 잠금으로 읽어 서명(for update)과 한 줄로 선다.
-- ponytail: 한 세션 pgTAP으로는 두 트랜잭션 경쟁을 재현할 수 없어 함수 정의로 확인한다
select ok(pg_get_functiondef('private.quote_costs_guard()'::regprocedure) ~* 'from public\.quotes q\s+where[^;]*for share',
  '원가 검사는 견적안 상태를 for share로 잠가 읽는다');

select * from finish();
rollback;
