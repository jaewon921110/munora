-- 전체 검토 수정 (0037)
begin;
select no_plan();
set local client_min_messages = warning;

select set_config('t.owner', tests.make_user('fix-owner@fix.test')::text, true);
select set_config('t.seller', tests.make_user('fix-seller@fix.test')::text, true);
insert into public.tenants (name, slug) values ('수정 업체', 'fix-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'fix-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.seller')::uuid, 'counselor');
select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);
select set_config('t.c', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.seller')::uuid)::text, true);

-- sign 권한을 잃은 발급자의 링크
insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.c')::uuid, current_setting('t.pv')::uuid,
        '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.seller')::uuid);
select set_config('t.token', public.quote_approval_create(current_setting('t.seller')::uuid,
  (select id from public.quotes where tenant_id = current_setting('t.co')::uuid), 1,
  '{}', '{}', '<html></html>', '{}') ->> 'token', true);
update public.memberships set perms = '{"sign":false}'
where tenant_id = current_setting('t.co')::uuid and user_id = current_setting('t.seller')::uuid;
select is(public.quote_approval_view(current_setting('t.token')) ->> 'state', 'void', 'sign을 잃으면 링크를 보이지 않는다');
select throws_ok(
  format($q$select public.quote_approval_approve(%L, '김고객', 'data:image/png;base64,iVBORw0KGgoAAAA=', '<html></html>')$q$,
    current_setting('t.token')),
  'P0001', 'conflict', 'sign을 잃은 사람의 링크로는 서명할 수 없다');
select throws_ok(format('select public.quote_approval_revise(%L, %L)', current_setting('t.token'), '수정'),
  'P0001', 'conflict', '수정 요청도 막는다');

-- 일정 날짜 범위
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(
  format('select public.schedule_save(null, null, %L, %L, %L, null, %L, null)', current_setting('t.c'), 'measure', d, ''),
  'P0001', 'invalid_input', '범위 밖 날짜: ' || d)
from unnest(array['0026-01-01', '-infinity', '2019-12-31', (current_date + 1826)::text, 'infinity']) d;
select lives_ok(
  format('select public.schedule_save(null, null, %L, %L, %L, null, %L, null)', current_setting('t.c'), 'measure', d, ''),
  '범위 안 날짜: ' || d)
from unnest(array['2020-01-01', (current_date + 1825)::text]) d;
select tests.as_service();
update private.schedules set on_date = '0026-01-01' where tenant_id = current_setting('t.co')::uuid and on_date = '2020-01-01';
select set_config('t.bad', (select id::text from private.schedules
  where tenant_id = current_setting('t.co')::uuid and on_date = '0026-01-01'), true);
select set_config('t.badv', (select version::text from private.schedules where id = current_setting('t.bad')::uuid), true);
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(format('select public.schedule_done(%L, %s)', current_setting('t.bad'), current_setting('t.badv')),
  'P0001', 'invalid_input', '범위 밖 일정은 완료하지 못한다');
select tests.as_service();

-- 구성원 삭제는 수정 시각을 올리지 않는다
alter table public.consults disable trigger user;
update public.consults set assignee_id = current_setting('t.seller')::uuid, updated_at = '2024-01-01'
where id = current_setting('t.c')::uuid;
alter table public.consults enable trigger user;
select set_config('t.v', (select version::text from public.consults where id = current_setting('t.c')::uuid), true);
delete from public.memberships
where tenant_id = current_setting('t.co')::uuid and user_id = current_setting('t.seller')::uuid;
select results_eq(
  format('select assignee_id, updated_at, version from public.consults where id = %L', current_setting('t.c')),
  format($q$values (null::uuid, '2024-01-01'::timestamptz, %s)$q$, current_setting('t.v')::int + 1),
  '담당자만 비우고 수정 시각은 그대로');
update public.consults set memo = '새 메모' where id = current_setting('t.c')::uuid;
select ok((select updated_at > '2024-01-01' from public.consults where id = current_setting('t.c')::uuid), '다른 수정은 올린다');

-- 마감 저장본: consultId가 있으면 그것으로만 찾는다
select set_config('t.old', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid)::text, true);
alter table public.consults disable trigger user;
update public.consults set updated_at = now() - interval '13 months', done_on = '2021-03-05', status = 'done', customer_name = '동명'
where id = current_setting('t.old')::uuid;
alter table public.consults enable trigger user;
insert into private.month_closes (tenant_id, month, closed_by, snapshot)
values (current_setting('t.co')::uuid, date '2021-03-01', current_setting('t.owner')::uuid,
  jsonb_build_object('jobs', jsonb_build_array(
    jsonb_build_object('consultId', current_setting('t.old'), 'date', '2021-03-05', 'customerName', '마감 때 이름'),
    jsonb_build_object('consultId', current_setting('t.c'), 'date', '2021-03-05', 'customerName', '동명'))));

-- 상담 폴더가 다른 파일은 행이 없는 파일이다
insert into public.consult_photos (tenant_id, consult_id, width, height, created_by)
values (current_setting('t.co')::uuid, current_setting('t.c')::uuid, 10, 10, current_setting('t.owner')::uuid);
insert into storage.objects (bucket_id, name, created_at)
select 'consult-photos', tenant_id || '/' || f || '/' || id || '.jpg', now() - interval '2 days'
from public.consult_photos, unnest(array[current_setting('t.c'), current_setting('t.old')]) f
where tenant_id = current_setting('t.co')::uuid;
select results_eq(
  format('select split_part(n, %L, 2) from private.retention_orphan_files() n where n like %L', '/', current_setting('t.co') || '/%'),
  array[current_setting('t.old')], '상담 폴더까지 맞춰 본다');

delete from private.client_errors;
insert into private.client_errors (at, route, message, agent) values (now() - interval '31 days', '/', 'x', 'ua');
select lives_ok('select private.retention_purge(true)', '파기 실행');
select is((select jsonb_path_query_array(snapshot, '$.jobs[*].customerName') from private.month_closes
  where tenant_id = current_setting('t.co')::uuid), '["(파기)", "동명"]'::jsonb, '저장본은 상담 id로 지운다');
select is((select count(*) from private.client_errors), 0::bigint, '파기 때 오래된 오류 기록도 지운다');

-- 오류 기록: 로그인 전후를 따로 세고, 점 전화번호와 토큰을 지운다
select public.client_error_log('a 010.1234.5678 /invite/abc-def b ' || repeat('A', 43), '/', 'ua');
select is((select message from private.client_errors), 'a (숫자) /invite/(토큰) b (토큰)', '전화번호·초대 토큰·긴 토큰');
delete from private.client_errors;
select tests.as_anon();
select public.client_error_log('반복', '/', 'ua') from generate_series(1, 60);
select tests.as_user(current_setting('t.owner')::uuid);
select public.client_error_log('로그인', '/', 'ua');
select tests.as_service();
select is((select count(*) from private.client_errors where user_id is null), 50::bigint, '로그인 전 50건');
select is((select count(*) from private.client_errors where user_id is not null), 1::bigint, '로그인 뒤는 따로 센다');

select has_index('public', t::name, i::name, i) from (values
  ('quotes', 'quotes_source_quote_idx'), ('consults', 'consults_signed_quote_idx'),
  ('quote_approvals', 'quote_approvals_quote_idx')) x(t, i);

-- 담당자·시공자를 지워도 마감 전 정산은 남는다
select set_config('t.gone', tests.make_user('fix-gone@fix.test')::text, true);
update public.profiles set display_name = '떠난이' where id = current_setting('t.gone')::uuid;
insert into public.memberships (tenant_id, user_id, role)
values (current_setting('t.co')::uuid, current_setting('t.gone')::uuid, 'counselor');
select set_config('t.done', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid)::text, true);
insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.done')::uuid, current_setting('t.pv')::uuid,
        '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.owner')::uuid);
select set_config('t.dq', (select id::text from public.quotes where consult_id = current_setting('t.done')::uuid), true);

-- 읽은 뒤 바뀐 원가는 거절한다
select throws_ok(
  format($q$select public.quote_sign_commit(%L, %L, 1, '고객', 'data:image/png;base64,iVBORw0KGgoAAAA=', '{}', '{}', '<html></html>', '{}', %L)$q$,
    current_setting('t.owner'), current_setting('t.dq'), '2020-01-01'),
  'P0001', 'conflict', '원가 시각이 다르면 서명하지 않는다');
select lives_ok(
  format($q$select public.quote_sign_commit(%L, %L, 1, '고객', 'data:image/png;base64,iVBORw0KGgoAAAA=',
    '{"input":{},"result":{"supply":1000,"total":1100}}', '{"total":1}', '<html></html>', '{}', '-infinity')$q$,
    current_setting('t.owner'), current_setting('t.dq')),
  '원가 행이 없고 -infinity면 서명한다');

insert into private.schedules (tenant_id, consult_id, kind, on_date, created_by)
values (current_setting('t.co')::uuid, current_setting('t.done')::uuid, 'install', '2024-05-02', current_setting('t.owner')::uuid);
select set_config('t.ds', (select id::text from private.schedules where consult_id = current_setting('t.done')::uuid), true);
insert into private.schedule_crew values
  (current_setting('t.co')::uuid, current_setting('t.ds')::uuid, current_setting('t.gone')::uuid);
update public.consults set assignee_id = current_setting('t.gone')::uuid where id = current_setting('t.done')::uuid;
update public.consults set status = 'done', done_on = '2024-05-02', done_schedule_id = current_setting('t.ds')::uuid
where id = current_setting('t.done')::uuid;
delete from public.memberships
where tenant_id = current_setting('t.co')::uuid and user_id = current_setting('t.gone')::uuid;
select is((private.settlement_data(current_setting('t.co')::uuid, '2024-05-01') #> '{jobs,0}') - array['consultId', 'customerName', 'date', 'total'],
  '{"assigneeName":"떠난이","crewNames":["떠난이"]}'::jsonb, '삭제한 담당자·시공자가 남는다');
update public.consults set status = 'signed', done_on = null, done_schedule_id = null
where id = current_setting('t.done')::uuid;
select is((select count(*) from private.done_records where consult_id = current_setting('t.done')::uuid), 0::bigint,
  '완료를 취소하면 기록을 지운다');

-- 쓰기 권한 없이는 승인 요청을 만들지 못한다
select set_config('t.ro', tests.make_user('fix-ro@fix.test')::text, true);
insert into public.memberships (tenant_id, user_id, role, perms)
values (current_setting('t.co')::uuid, current_setting('t.ro')::uuid, 'staff', '{"sign":true,"view_all":true}');
select throws_ok(
  format($q$select public.quote_approval_create(%L, %L, 1, '{}', '{}', '<html></html>', '{}')$q$,
    current_setting('t.ro'), current_setting('t.dq')),
  'P0001', 'forbidden', '볼 수만 있는 사람은 승인 요청을 만들지 못한다');

-- 카탈로그 상한과 같은 문서 재적용
select tests.as_user(current_setting('t.owner')::uuid);
select set_config('t.seq', public.price_list_publish() ->> 'seq', true);
select is(public.price_list_publish() ->> 'seq', current_setting('t.seq'), '같은 문서는 새 버전을 만들지 않는다');
select throws_ok(
  $$insert into public.service_areas (name, fee, keywords) values ('큰', 0, array[repeat('a', 5000)])$$,
  '23514', null, '키워드 크기 상한');
select throws_ok(
  $$insert into public.service_areas (name, fee) select 'a' || n, 0 from generate_series(1, 501) n$$,
  'P0001', 'catalog_limit', '출장 지역 500개 상한');

select tests.as_service();
select * from finish();
rollback;
