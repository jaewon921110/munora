-- 대시보드 함수 (0026): 확인할 것, 오늘·내일 일정, 새 상담, 매출
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터. 날짜는 업체 시간대(Asia/Seoul) 기준이다.
select set_config('t.owner', tests.make_user('db-owner@db.test')::text, true);
select set_config('t.c1', tests.make_user('db-c1@db.test')::text, true);
select set_config('t.c2', tests.make_user('db-c2@db.test')::text, true);
select set_config('t.st', tests.make_user('db-staff@db.test')::text, true);
select set_config('t.bo', tests.make_user('db-bowner@db.test')::text, true);
select set_config('t.none', tests.make_user('db-none@db.test')::text, true);
insert into public.tenants (name, slug) values ('대시보드 업체', 'db-co'), ('다른 업체', 'db-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'db-co'), true);
select set_config('t.cob', (select id::text from public.tenants where slug = 'db-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.c2')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.st')::uuid, 'staff'),
  (current_setting('t.cob')::uuid, current_setting('t.bo')::uuid, 'owner');
select set_config('t.today', ((now() at time zone 'Asia/Seoul')::date)::text, true);

create function pg_temp.consult(p_by text default 't.c1') returns uuid
language sql
as $$
  select tests.make_consult(
    case when p_by = 't.bo' then current_setting('t.cob') else current_setting('t.co') end::uuid,
    current_setting(p_by)::uuid)
$$;

create function pg_temp.draft(p_consult uuid) returns uuid
language sql
as $$
  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
  select c.tenant_id, c.id, tests.ensure_price_version(c.tenant_id),
         '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', c.created_by
  from public.consults c where c.id = p_consult
  returning id
$$;

-- 서명은 그 상담의 작성자 이름으로 한다(다른 업체 상담도 된다)
create function pg_temp.sign(p_quote uuid, p_supply bigint, p_cost bigint default 0, p_custom text default 'none') returns void
language plpgsql
as $$
begin
  perform public.quote_sign_commit((select q.created_by from public.quotes q where q.id = p_quote), p_quote, 1, '김고객',
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
    jsonb_build_object('input', '{}'::jsonb, 'result', jsonb_build_object('supply', p_supply, 'total', p_supply)),
    jsonb_build_object('total', p_cost, 'customCosts', p_custom), '<html></html>', '{"name":"업체"}');
end;
$$;

create function pg_temp.signed(p_by text default 't.c1', p_supply bigint default 1000, p_cost bigint default 0,
                               p_custom text default 'none') returns uuid
language plpgsql
as $$
declare
  v_c uuid := pg_temp.consult(p_by);
begin
  perform pg_temp.sign(pg_temp.draft(v_c), p_supply, p_cost, p_custom);
  return v_c;
end;
$$;

-- 승인 요청을 보낸 견적안. 토큰을 돌려준다.
create function pg_temp.request(p_quote uuid) returns text
language sql
as $$
  select public.quote_approval_create(current_setting('t.c1')::uuid, p_quote, 1,
    '{"input":{},"result":{"total":1000}}', '{"total":0}', '<html></html>', '{"name":"업체"}') ->> 'token'
$$;

create function pg_temp.mk(p_consult uuid, p_days integer, p_crew uuid[] default null) returns uuid
language sql
as $$
  select public.schedule_save(null, null, p_consult, 'install', current_setting('t.today')::date + p_days, null, '', p_crew)
$$;
grant execute on function pg_temp.mk(uuid, integer, uuid[]) to authenticated;

-- dashboard_todo의 한 목록에서 한 필드만 순서대로
create function pg_temp.pick(p_list text, p_field text) returns text[]
language sql
as $$
  select coalesce(array_agg(t.e ->> p_field order by t.n), '{}')
  from jsonb_array_elements(public.dashboard_todo() -> p_list) with ordinality t(e, n)
$$;
grant execute on function pg_temp.pick(text, text) to authenticated;

create function pg_temp.sorted(p text[]) returns text[]
language sql
as $$ select coalesce(array_agg(x order by x), '{}') from unnest(p) x $$;
grant execute on function pg_temp.sorted(text[]) to authenticated;

-- 1. 알림 상담
select set_config('t.ov', pg_temp.signed()::text, true);
select set_config('t.td', pg_temp.signed()::text, true);
select set_config('t.un', pg_temp.signed()::text, true);
select set_config('t.c2un', pg_temp.signed('t.c2')::text, true);
select set_config('t.del', pg_temp.signed()::text, true);
select set_config('t.cl', pg_temp.signed()::text, true);

select set_config('t.rv', pg_temp.consult()::text, true);
select set_config('t.qrv', pg_temp.draft(current_setting('t.rv')::uuid)::text, true);
select set_config('t.tok', pg_temp.request(current_setting('t.qrv')::uuid), true);
select public.quote_approval_revise(current_setting('t.tok'), '색을 바꿔 주세요');

-- rs: A안은 수정 요청, B안으로 계약
select set_config('t.rs', pg_temp.consult()::text, true);
select set_config('t.qa', pg_temp.draft(current_setting('t.rs')::uuid)::text, true);
select set_config('t.tok', pg_temp.request(current_setting('t.qa')::uuid), true);
select public.quote_approval_revise(current_setting('t.tok'), '다른 문으로');
select pg_temp.sign(pg_temp.draft(current_setting('t.rs')::uuid), 1000);

-- 승인 대기 링크 셋: 만료 71시간 전·73시간 전·1시간 지남
select set_config('t.q71', pg_temp.draft(pg_temp.consult())::text, true);
select set_config('t.q73', pg_temp.draft(pg_temp.consult())::text, true);
select set_config('t.qpast', pg_temp.draft(pg_temp.consult())::text, true);
select pg_temp.request(current_setting('t.q71')::uuid);
select pg_temp.request(current_setting('t.q73')::uuid);
select pg_temp.request(current_setting('t.qpast')::uuid);
update public.quote_approvals set expires_at = now() + interval '71 hours' where quote_id = current_setting('t.q71')::uuid;
update public.quote_approvals set expires_at = now() + interval '73 hours' where quote_id = current_setting('t.q73')::uuid;
update public.quote_approvals set expires_at = now() - interval '1 hour' where quote_id = current_setting('t.qpast')::uuid;

-- 새 상담: 업체 날짜로 오늘-6일 0시와 오늘-7일 0시
select set_config('t.f6', pg_temp.consult()::text, true);
select set_config('t.f7', pg_temp.consult()::text, true);
update public.consults set created_at = (current_setting('t.today')::date - 6)::timestamp at time zone 'Asia/Seoul'
  where id = current_setting('t.f6')::uuid;
update public.consults set created_at = (current_setting('t.today')::date - 7)::timestamp at time zone 'Asia/Seoul'
  where id = current_setting('t.f7')::uuid;

select tests.as_user(current_setting('t.owner')::uuid);
select pg_temp.mk(current_setting('t.ov')::uuid, -1);
select pg_temp.mk(current_setting('t.ov')::uuid, -2);
select pg_temp.mk(current_setting('t.td')::uuid, 0, array[current_setting('t.st')::uuid]);
select public.schedule_cancel(pg_temp.mk(current_setting('t.un')::uuid, 3), 1);
select pg_temp.mk(current_setting('t.del')::uuid, -1);
select pg_temp.mk(current_setting('t.cl')::uuid, -1);
select tests.as_service();
update public.consults set deleted_at = now() where id = current_setting('t.del')::uuid;
update public.consults set status = 'closed' where id = current_setting('t.cl')::uuid;

-- 2. 실행 권한
select ok(not has_function_privilege('anon', 'public.dashboard_todo()', 'execute'), 'anon은 할 일을 못 부른다');
select ok(not has_function_privilege('anon', 'public.dashboard_sales()', 'execute'), 'anon은 매출을 못 부른다');

-- 3. 사장: 업체 전체
select tests.as_user(current_setting('t.owner')::uuid);
select is(public.dashboard_todo() ->> 'today', current_setting('t.today'), '오늘은 업체 날짜');
select is(pg_temp.pick('overdue', 'consultId'), array[current_setting('t.ov'), current_setting('t.ov')], '지난 시공은 ov 두 줄');
select is(pg_temp.pick('overdue', 'onDate'),
          array[(current_setting('t.today')::date - 2)::text, (current_setting('t.today')::date - 1)::text], '오래된 날짜부터');
select is((select count(distinct x) from unnest(pg_temp.pick('overdue', 'scheduleId')) x), 2::bigint, '일정 번호는 서로 다르다');
select is(pg_temp.sorted(pg_temp.pick('unscheduled', 'consultId')),
          pg_temp.sorted(array[current_setting('t.un'), current_setting('t.rs'), current_setting('t.c2un')]), '일정 없는 계약');
select is(pg_temp.pick('revisions', 'quoteId'), array[current_setting('t.qrv')], '계약 전에 남은 다른 안의 요청은 뺀다');
select is(pg_temp.pick('expiring', 'quoteId'), array[current_setting('t.qpast'), current_setting('t.q71')], '지난 링크와 72시간 안, 이른 것부터');
select is(pg_temp.pick('fresh', 'consultId'), array[current_setting('t.f6')], '최근 7일, 견적안 없는 상담');
select is(pg_temp.pick('fresh', 'createdOn'), array[(current_setting('t.today')::date - 6)::text], '등록일은 업체 날짜');
select is(pg_temp.pick('schedules', 'consultId'), array[current_setting('t.td')], '오늘·내일 일정');

-- 계약한 뒤에 온 수정 요청(재견적)은 나온다
select tests.as_service();
update public.quote_approvals set responded_at = now() + interval '1 hour' where quote_id = current_setting('t.qa')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select is(pg_temp.pick('revisions', 'quoteId'), array[current_setting('t.qa'), current_setting('t.qrv')], '재견적 요청, 최근 것부터');

-- 4. 영업팀·시공팀의 범위
select tests.as_user(current_setting('t.c1')::uuid);
select is(pg_temp.sorted(pg_temp.pick('unscheduled', 'consultId')),
          pg_temp.sorted(array[current_setting('t.un'), current_setting('t.rs')]), 'c1은 본인 상담만');
select tests.as_user(current_setting('t.c2')::uuid);
select is(pg_temp.pick('unscheduled', 'consultId'), array[current_setting('t.c2un')], 'c2는 본인 상담만');
select is(pg_temp.pick('overdue', 'consultId') || pg_temp.pick('revisions', 'quoteId') || pg_temp.pick('expiring', 'quoteId')
          || pg_temp.pick('fresh', 'consultId') || pg_temp.pick('schedules', 'consultId'), '{}'::text[], 'c2의 나머지는 비어 있다');
select tests.as_user(current_setting('t.st')::uuid);
select is(pg_temp.pick('overdue', 'consultId') || pg_temp.pick('unscheduled', 'consultId') || pg_temp.pick('revisions', 'quoteId')
          || pg_temp.pick('expiring', 'quoteId') || pg_temp.pick('fresh', 'consultId'), '{}'::text[], '시공팀은 알림이 없다');
select is(pg_temp.pick('schedules', 'consultId'), array[current_setting('t.td')], '시공팀은 배정 일정만');

select tests.as_user(current_setting('t.none')::uuid);
select is(public.dashboard_todo(),
          '{"today":null,"overdue":[],"unscheduled":[],"revisions":[],"expiring":[],"fresh":[],"schedules":[]}'::jsonb,
          '소속이 없으면 빈 결과');
select throws_ok('select public.dashboard_sales()', 'P0001', 'forbidden', '소속이 없으면 매출 거절');

-- 5. 매출 (알림 단언 뒤에 만든다)
select tests.as_service();
create function pg_temp.finish(p_consult uuid, p_on date, p_status text default 'done') returns void
language sql
as $$ update public.consults set status = p_status, done_on = p_on where id = p_consult $$;

select pg_temp.finish(pg_temp.signed('t.c1', 1000000, 600000), '2026-03-10');
select pg_temp.finish(pg_temp.signed('t.c2', 2000000, 1500000, 'missing'), '2026-03-10');
select pg_temp.finish(pg_temp.signed('t.owner', 500000, 100000), '2025-12-31', 'closed');
select pg_temp.finish(pg_temp.signed('t.c1', 2000000000), '2024-01-01');
select pg_temp.finish(pg_temp.signed('t.c1', 2000000000), '2024-01-01');
select set_config('t.sdel', pg_temp.signed('t.c1', 999)::text, true);
select pg_temp.finish(current_setting('t.sdel')::uuid, '2026-03-10');
update public.consults set deleted_at = now() where id = current_setting('t.sdel')::uuid;
select pg_temp.finish(pg_temp.signed('t.bo', 777), '2026-03-10');
select set_config('t.days', $j$[
  {"date":"2024-01-01","count":2,"supply":4000000000,"cost":0,"costMissing":0},
  {"date":"2025-12-31","count":1,"supply":500000,"cost":100000,"costMissing":0},
  {"date":"2026-03-10","count":2,"supply":3000000,"cost":2100000,"costMissing":1}]$j$, true);

select tests.as_user(current_setting('t.owner')::uuid);
select is(public.dashboard_sales() -> 'days', current_setting('t.days')::jsonb, '사장은 업체 전체');
select is(public.dashboard_sales() ->> 'today', current_setting('t.today'), '매출의 오늘');
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok('select public.dashboard_sales()', 'P0001', 'forbidden', 'stats 없으면 거절');

select tests.as_service();
update public.memberships set perms = '{"stats":true}' where user_id = current_setting('t.c1')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select is(public.dashboard_sales() -> 'days', current_setting('t.days')::jsonb, 'stats를 받으면 업체 전체');

select tests.as_service();
update public.memberships set perms = '{"stats":true,"cost":false}' where user_id = current_setting('t.c1')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select is((select count(*) from jsonb_array_elements(public.dashboard_sales() -> 'days') e
           where e -> 'cost' = 'null'::jsonb and e -> 'costMissing' = 'null'::jsonb), 3::bigint, 'cost 없으면 원가는 null');
select tests.as_service();
update public.memberships set perms = '{}' where user_id = current_setting('t.c1')::uuid;

-- 완료하면 들어오고, 완료를 취소하면 빠진다
select set_config('t.u', pg_temp.signed('t.c1', 700000)::text, true);
select tests.as_user(current_setting('t.owner')::uuid);
select set_config('t.iu', pg_temp.mk(current_setting('t.u')::uuid, -1, array[current_setting('t.st')::uuid])::text, true);
select public.schedule_done(current_setting('t.iu')::uuid, 1);
select ok(public.dashboard_sales() -> 'days'
          @> jsonb_build_array(jsonb_build_object('date', current_setting('t.today')::date - 1)), '완료하면 매출에 들어온다');
select public.schedule_undone(current_setting('t.iu')::uuid, 2);
select is(public.dashboard_sales() -> 'days', current_setting('t.days')::jsonb, '완료를 취소하면 빠진다');

-- 6. 중지 업체도 읽는다
select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select ok(cardinality(pg_temp.pick('unscheduled', 'consultId')) > 0, '중지 업체도 할 일을 읽는다');
select is(jsonb_array_length(public.dashboard_sales() -> 'days'), 3, '중지 업체도 매출을 읽는다');

select * from finish();
rollback;
