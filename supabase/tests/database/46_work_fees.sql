-- 담당 고정, 시공자 필수, 작업 항목과 작업비, 개인별 실적 (0050)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터
select set_config('t.owner', tests.make_user('wf-owner@wf.test')::text, true);
select set_config('t.c1', tests.make_user('wf-c1@wf.test')::text, true);
select set_config('t.s1', tests.make_user('wf-s1@wf.test')::text, true);
select set_config('t.s2', tests.make_user('wf-s2@wf.test')::text, true);
insert into public.tenants (name, slug) values ('작업비 업체', 'wf-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'wf-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.s1')::uuid, 'staff'),
  (current_setting('t.co')::uuid, current_setting('t.s2')::uuid, 'staff');
update public.profiles set display_name = '김사장' where id = current_setting('t.owner')::uuid;
update public.profiles set display_name = '이영업' where id = current_setting('t.c1')::uuid;
update public.profiles set display_name = '가시공' where id = current_setting('t.s1')::uuid;
update public.profiles set display_name = '나시공' where id = current_setting('t.s2')::uuid;
select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);
select set_config('t.today', ((now() at time zone 'Asia/Seoul')::date)::text, true);
select set_config('t.m', left(current_setting('t.today'), 7), true);
select set_config('t.png', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', true);

-- 1. 작업 항목: 사장만 쓰고, 영업팀은 청구 항목만 본다
select tests.as_user(current_setting('t.owner')::uuid);
insert into public.work_items (name, amount, unit, work, billed) values
  ('시공비', 100001, 'site', 'install', false),
  ('실측비', 30000, 'site', 'measure', false),
  ('철거비', 50000, 'door', 'install', true),
  ('안 넣은 청구', 7000, 'site', 'install', true);
select is((select count(*)::int from public.work_items), 4, '사장은 모두 본다');
select tests.as_user(current_setting('t.c1')::uuid);
select is((select count(*)::int from public.work_items), 2, '영업팀은 청구 항목만 본다');
select throws_ok($$insert into public.work_items (name, amount, unit, work, billed) values ('x', 1, 'site', 'install', false)$$,
  '42501', null, '영업팀은 항목을 만들 수 없다');

-- 2. 상담 담당 고정
insert into public.consults (customer_name) values ('담당자동');
select is((select assignee_id from public.consults where customer_name = '담당자동'), current_setting('t.c1')::uuid,
  '담당은 만든 사람');
select throws_ok(format($$insert into public.consults (customer_name, assignee_id) values ('남에게', %L)$$, current_setting('t.s1')),
  'P0001', 'assignee_locked', '다른 사람을 담당으로 만들 수 없다');
select throws_ok(format($$update public.consults set assignee_id = %L where customer_name = '담당자동'$$, current_setting('t.s1')),
  'P0001', 'assignee_locked', '영업팀은 담당을 바꿀 수 없다');
select lives_ok($$update public.consults set memo = '메모' where customer_name = '담당자동'$$, '다른 칸은 고친다');
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok(format($$update public.consults set assignee_id = %L where customer_name = '담당자동'$$, current_setting('t.s1')),
  '사장은 담당을 바꾼다');
select throws_ok(format($$insert into public.consults (customer_name, assignee_id) values ('사장이 남에게', %L)$$, current_setting('t.s1')),
  'P0001', 'assignee_locked', '사장도 만들 때는 본인이 담당');

-- 3. 서명한 상담: 문 2개, 청구 항목 철거비 2 × 50001(현장에서 금액을 고친 경우)
reset role;
select set_config('t.z', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid)::text, true);
update public.consults set assignee_id = current_setting('t.c1')::uuid where id = current_setting('t.z')::uuid;
insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.z')::uuid, current_setting('t.pv')::uuid,
  jsonb_build_object('doors', '[{"w":900},{"w":900}]'::jsonb, 'areaId', null, 'discountPct', 0,
    'custom', jsonb_build_array(jsonb_build_object('name', '철거비', 'qty', 2, 'price', 50001, 'perDoor', true,
      'item', (select id from public.work_items where tenant_id = current_setting('t.co')::uuid and name = '철거비')))),
  current_setting('t.owner')::uuid);
select public.quote_sign_commit(current_setting('t.owner')::uuid,
  (select id from public.quotes where consult_id = current_setting('t.z')::uuid), 1, '고객', current_setting('t.png'),
  jsonb_build_object('input', (select input from public.quotes where consult_id = current_setting('t.z')::uuid),
    'result', '{"supply":1000000,"total":1100000}'::jsonb), '{"total":600}', '<html></html>', '{"name":"업체"}');

-- 3-2. 청구 표시는 같은 업체의 청구 항목만, 한 줄씩만 서명할 수 있다
create function pg_temp.sign_with(p_custom jsonb) returns void
language plpgsql
as $$
declare
  v_consult uuid := tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid);
  v_input jsonb := jsonb_build_object('doors', '[{"w":900}]'::jsonb, 'areaId', null, 'discountPct', 0, 'custom', p_custom);
  v_quote uuid;
begin
  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
  values (current_setting('t.co')::uuid, v_consult, current_setting('t.pv')::uuid, v_input, current_setting('t.owner')::uuid)
  returning id into v_quote;
  perform public.quote_sign_commit(current_setting('t.owner')::uuid, v_quote, 1, '고객', current_setting('t.png'),
    jsonb_build_object('input', v_input, 'result', '{"supply":1,"total":1}'::jsonb), '{"total":0}', '<html></html>', '{"name":"업체"}');
end;
$$;
create function pg_temp.line(p_item text) returns jsonb
language sql
as $$
  select jsonb_build_object('name', p_item, 'qty', 1, 'price', 1000,
    'item', (select id from public.work_items where tenant_id = current_setting('t.co')::uuid and name = p_item))
$$;
select throws_ok($$select pg_temp.sign_with(jsonb_build_array(pg_temp.line('시공비')))$$, 'P0001', 'invalid_input',
  '청구 항목이 아닌 표시는 서명할 수 없다');
select throws_ok($$select pg_temp.sign_with(jsonb_build_array(pg_temp.line('철거비') || '{"perDoor":true}', pg_temp.line('철거비') || '{"perDoor":true}'))$$,
  '23514', null, '같은 항목 두 줄은 저장하지 못한다');
select throws_ok($$select pg_temp.sign_with(jsonb_build_array(jsonb_build_object('name', 'x', 'qty', 1, 'price', 1,
  'item', gen_random_uuid())))$$, 'P0001', 'invalid_input', '없는 항목 표시는 서명할 수 없다');
select throws_ok($$select pg_temp.sign_with(jsonb_build_array(pg_temp.line('철거비') || '{"perDoor":true,"name":"다른 이름"}'))$$,
  'P0001', 'invalid_input', '줄 이름이 항목 이름과 다르면 서명할 수 없다');
select throws_ok($$select pg_temp.sign_with(jsonb_build_array(pg_temp.line('철거비') || '{"perDoor":true,"qty":10}'))$$,
  'P0001', 'invalid_input', '문당 항목의 수량이 문 수와 다르면 서명할 수 없다');
select throws_ok($$select pg_temp.sign_with(jsonb_build_array(pg_temp.line('철거비')))$$, 'P0001', 'invalid_input',
  '문 하나여도 문당 항목을 현장당 표시로 서명할 수 없다(단위가 바뀐 초안)');
select throws_ok($$select pg_temp.sign_with(jsonb_build_array(pg_temp.line('철거비') || '{"perDoor":true,"price":1000000000001}'))$$,
  'P0001', 'invalid_input', '청구 합계가 1조를 넘으면 서명할 수 없다(고칠 수 있는 범위와 같다)');
select throws_ok($$select pg_temp.sign_with(jsonb_build_array(pg_temp.line('안 넣은 청구') || '{"perDoor":true}'))$$,
  'P0001', 'invalid_input', '현장당 항목을 문당 표시로 서명할 수 없다(단위가 바뀐 초안)');
select set_config('t.gone', pg_temp.line('안 넣은 청구')::text, true);
update public.work_items set deleted_at = now()
where tenant_id = current_setting('t.co')::uuid and name = '안 넣은 청구';
select throws_ok($$select pg_temp.sign_with(jsonb_build_array(current_setting('t.gone')::jsonb))$$,
  'P0001', 'invalid_input', '지운 항목은 서명할 수 없다');

-- 3-3. 서명 뒤에 항목을 바꿔도 서명한 청구 금액과 작업 종류는 그대로다
update public.work_items set billed = false, work = 'measure'
where tenant_id = current_setting('t.co')::uuid and name = '철거비';

-- 4. 시공자 없이 완료할 수 없다
select tests.as_user(current_setting('t.owner')::uuid);
select set_config('t.i', public.schedule_save(null, null, current_setting('t.z')::uuid, 'install',
  current_setting('t.today')::date, null, '', null)::text, true);
select throws_ok(format('select public.schedule_done(%L, 1)', current_setting('t.i')), 'P0001', 'crew_required',
  '시공자가 없으면 완료 못 함');
select public.schedule_save(current_setting('t.i')::uuid, 1, current_setting('t.z')::uuid, 'install',
  current_setting('t.today')::date, null, '', array[current_setting('t.s1')::uuid, current_setting('t.s2')::uuid]);
select public.schedule_save(null, null, current_setting('t.z')::uuid, 'measure',
  current_setting('t.today')::date, null, '', array[current_setting('t.s2')::uuid]);
-- 완료 뒤 날짜의 실측 일정 담당자는 몫이 없다
select public.schedule_save(null, null, current_setting('t.z')::uuid, 'measure',
  current_setting('t.today')::date + 7, null, '', array[current_setting('t.s1')::uuid]);
select lives_ok(format('select public.schedule_done(%L, 2)', current_setting('t.i')), '시공자를 넣으면 완료');

-- 5. 완료 때 금액을 저장한다(넣지 않은 청구 항목은 없다)
create function pg_temp.set_fee(p_item text, p_amount bigint, p_rev uuid default null) returns void
language sql
as $$
  select public.consult_fee_set(current_setting('t.z')::uuid, (f ->> 'item')::uuid, p_amount, coalesce(p_rev, (f ->> 'rev')::uuid))
  from jsonb_array_elements(public.consult_fees(current_setting('t.z')::uuid)) f
  where f ->> 'name' = p_item
$$;
grant execute on function pg_temp.set_fee(text, bigint, uuid) to authenticated;
create function pg_temp.fees() returns jsonb
language sql
as $$
  select coalesce(jsonb_agg(jsonb_build_array(f ->> 'name', f ->> 'work', (f ->> 'amount')::bigint) order by f ->> 'name'), '[]')
  from jsonb_array_elements(public.consult_fees(current_setting('t.z')::uuid)) f
$$;
grant execute on function pg_temp.fees() to authenticated;
select is(pg_temp.fees(),
  '[["시공비","install",100001],["실측비","measure",30000],["철거비","install",100002]]'::jsonb, '현장 작업비');

-- 6. 개인별 실적
create function pg_temp.person(p_name text) returns jsonb
language sql
as $$
  select p - 'name' from jsonb_array_elements(public.settlement_get(current_setting('t.m')) #> '{data,people}') p
  where p ->> 'name' = p_name
$$;
grant execute on function pg_temp.person(text) to authenticated;
select is(pg_temp.person('이영업'),
  '{"role":"counselor","count":1,"total":1100000,"jobs":0,"fee":0}'::jsonb, '영업팀은 상담 담당 실적');
select is((pg_temp.person('가시공') ->> 'fee')::int + (pg_temp.person('나시공') ->> 'fee')::int, 230003,
  '나눈 합이 작업비 합과 같다');
select is((pg_temp.person('나시공') ->> 'fee')::int - (pg_temp.person('가시공') ->> 'fee')::int in (29999, 30000, 30001), true,
  '실측비는 실측 담당만');
select is((pg_temp.person('가시공') ->> 'jobs')::int, 1, '시공 1건');

-- 7. 현장 금액 수정은 사장·관리자만
select set_config('t.rev', (select f ->> 'rev' from jsonb_array_elements(public.consult_fees(current_setting('t.z')::uuid)) f
  where f ->> 'name' = '실측비'), true);
select lives_ok($$select pg_temp.set_fee('실측비', 0)$$, '사장은 고친다');
select throws_ok($$select pg_temp.set_fee('실측비', 7, current_setting('t.rev')::uuid)$$, 'P0001', 'conflict',
  '본 뒤에 바뀐 금액은 덮지 않는다');
select is((pg_temp.person('가시공') ->> 'fee')::int + (pg_temp.person('나시공') ->> 'fee')::int, 200003, '고친 금액이 반영');
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(format($$select public.consult_fees(%L)$$, current_setting('t.z')), 'P0001', 'forbidden', '영업팀은 작업비를 못 본다');

-- 7-2. 정산 권한을 위임받아도 개인별 실적(작업비)은 사장·관리자만
reset role;
update public.memberships set perms = '{"finance": true}' where user_id = current_setting('t.c1')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select is((public.settlement_get(current_setting('t.m')) -> 'data') ? 'people', false, '위임받은 영업팀에는 없다');
select is((public.settlement_get(current_setting('t.m')) -> 'data') ? 'byAssignee', true, '나머지 정산은 보인다');
reset role;
update public.memberships set perms = '{}' where user_id = current_setting('t.c1')::uuid;
select is((select count(*)::int from public.audit_log where action = 'consult.fee' and detail ? 'amount'), 0,
  '감사 기록에 금액을 남기지 않는다');

-- 8. 완료를 취소하면 안 보이고, 다시 완료하면 고친 금액이 남는다
select tests.as_user(current_setting('t.owner')::uuid);
select public.schedule_undone(current_setting('t.i')::uuid, 3);
select is(public.consult_fees(current_setting('t.z')::uuid), '[]'::jsonb, '취소하면 비운다');
select public.schedule_done(current_setting('t.i')::uuid, 4);
select is(pg_temp.fees(),
  '[["시공비","install",100001],["실측비","measure",0],["철거비","install",100002]]'::jsonb, '고친 금액이 남는다');

-- 9. 수정 상한은 문당 합계를 담는다
select lives_ok($$select pg_temp.set_fee('시공비', 2000000000)$$, '문당 합계가 큰 현장 금액도 고친다');
select lives_ok($$select pg_temp.set_fee('시공비', 900000000000)$$, '서명할 수 있는 단가까지 고친다');
select pg_temp.set_fee('시공비', 2000000000);

-- 9-2. 다시 완료하면 항목 정의는 지금 것, 손으로 고친 금액만 남는다
select public.schedule_undone(current_setting('t.i')::uuid, 5);
update public.work_items set work = 'measure' where name = '시공비';
select public.schedule_done(current_setting('t.i')::uuid, 6);
select is(pg_temp.fees(),
  '[["시공비","measure",2000000000],["실측비","measure",0],["철거비","install",100002]]'::jsonb,
  '작업 종류는 새로, 금액은 고친 값');
update public.work_items set work = 'install' where name = '시공비';

-- 10. 본 뒤에 작업비가 바뀌면 마감하지 않는다
reset role;
select set_config('t.prev', to_char(current_setting('t.today')::date - interval '1 month', 'YYYY-MM'), true);
update public.consults set done_on = (date_trunc('month', current_setting('t.today')::date) - interval '1 day')::date
where id = current_setting('t.z')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
create function pg_temp.seen() returns jsonb
language sql
as $$
  select jsonb_build_object('count', d #> '{sales,count}', 'total', d #> '{sales,total}') || (d -> 'ledger')
         || jsonb_build_object('version', s -> 'version')
  from (select s, s -> 'data' as d from (select public.settlement_get(current_setting('t.prev')) as s) y) x
$$;
grant execute on function pg_temp.seen() to authenticated;
select set_config('t.seen', pg_temp.seen()::text, true);
reset role;
update public.memberships set perms = '{"finance": true}' where user_id = current_setting('t.c1')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select set_config('t.dv', public.settlement_get(current_setting('t.prev')) ->> 'version', true);
select tests.as_user(current_setting('t.owner')::uuid);
select pg_temp.set_fee('시공비', 1000);
select tests.as_user(current_setting('t.c1')::uuid);
select is(public.settlement_get(current_setting('t.prev')) ->> 'version', current_setting('t.dv'),
  '가려진 작업비가 바뀌어도 위임 계정의 확인 값은 같다');
reset role;
update public.memberships set perms = '{}' where user_id = current_setting('t.c1')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select public.settlement_close(current_setting('t.prev'), '', current_setting('t.seen')::jsonb)$$,
  'P0001', 'conflict', '작업비가 바뀌면 마감 안 함');
select throws_ok($$select public.settlement_close(current_setting('t.prev'), '', pg_temp.seen() - 'version')$$,
  'P0001', 'conflict', '작업비가 있는 달은 버전 없이 마감 안 함');
select matches(pg_temp.seen() ->> 'version', '^[0-9a-f]{64}$', '마감 버전은 내용을 드러내지 않는다');
select set_config('t.seen', pg_temp.seen()::text, true);
reset role;
update public.memberships set role = 'admin' where user_id = current_setting('t.s1')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select public.settlement_close(current_setting('t.prev'), '', current_setting('t.seen')::jsonb)$$,
  'P0001', 'conflict', '본 뒤에 팀이 바뀌면 마감 안 함');
select lives_ok($$select public.settlement_close(current_setting('t.prev'), '', pg_temp.seen())$$, '다시 보고 마감');
select throws_ok($$select pg_temp.set_fee('시공비', 1)$$, 'P0001', 'month_closed', '마감한 달은 못 고친다');
select is((select bool_and((f ->> 'locked')::boolean) from jsonb_array_elements(public.consult_fees(current_setting('t.z')::uuid)) f),
  true, '마감한 달은 잠김으로 알린다');
reset role;
update public.memberships set perms = '{"finance": true}' where user_id = current_setting('t.c1')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select is((public.settlement_get(current_setting('t.prev')) -> 'data') ? 'people', false, '마감한 달의 저장값에서도 뺀다');

-- 11. 청구 항목을 모르는 앱은 청구 줄을 일반 줄로 바꾸지 못하고, 수량을 바꿔도 원가는 줄에 남는다
reset role;
select set_config('t.cc', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid)::text, true);
insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.cc')::uuid, current_setting('t.pv')::uuid,
  '{"doors":[],"areaId":null,"discountPct":0,"custom":[{"name":"철거비","qty":1,"price":50000,"item":"a","perDoor":true},{"name":"손잡이","qty":1,"price":9000,"id":"h"}]}',
  current_setting('t.owner')::uuid);
select set_config('t.cq', (select id::text from public.quotes where consult_id = current_setting('t.cc')::uuid), true);
insert into public.quote_costs (tenant_id, quote_id, items)
values (current_setting('t.co')::uuid, current_setting('t.cq')::uuid, '{"a": 100, "h": 4000}');
select set_config('request.headers', '{"x-munora-quote":"2"}', true);
select throws_ok($$update public.quotes set input = jsonb_set(input, '{custom,0}', '{"name":"철거비","qty":1,"price":50000,"id":"x"}')
  where id = current_setting('t.cq')::uuid$$, 'P0001', 'conflict', '청구 항목을 모르는 앱은 청구 줄이 있는 견적을 못 고친다');
select set_config('request.headers', '{"x-munora-quote":"3"}', true);
update public.quotes set input = jsonb_set(input, '{custom,0,qty}', '2') where id = current_setting('t.cq')::uuid;
update public.quotes set input = jsonb_set(input, '{custom,1,qty}', '2') where id = current_setting('t.cq')::uuid;
select is((select items from public.quote_costs where quote_id = current_setting('t.cq')::uuid), '{"a": 100, "h": 4000}'::jsonb,
  '수량이 바뀌어도 원가가 남는다');
select set_config('request.headers', '', true);

-- 12. 다른 업체 사장은 이 현장의 작업비를 보지도 고치지도 못한다
reset role;
select set_config('t.other', tests.make_user('wf-other@wf.test')::text, true);
insert into public.tenants (name, slug) values ('다른 업체', 'wf-other');
insert into public.memberships (tenant_id, user_id, role)
select id, current_setting('t.other')::uuid, 'owner' from public.tenants where slug = 'wf-other';
select tests.as_user(current_setting('t.other')::uuid);
select is(public.consult_fees(current_setting('t.z')::uuid), '[]'::jsonb, '다른 업체는 못 본다');
select throws_ok(format($$select public.consult_fee_set(%L, %L, 1, %L)$$, current_setting('t.z'), gen_random_uuid(), gen_random_uuid()),
  'P0001', 'not_found', '다른 업체는 못 고친다');

-- 13. 배정 권한이 없으면 담당자가 배정된 일정의 종류·날짜를 못 바꾸고 취소하지 못한다
reset role;
update public.memberships set perms = '{"crew": false, "cost": false}' where user_id = current_setting('t.c1')::uuid;
select set_config('t.lc', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select tests.as_user(current_setting('t.owner')::uuid);
select set_config('t.ls', public.schedule_save(null, null, current_setting('t.lc')::uuid, 'measure',
  current_setting('t.today')::date, null, '', array[current_setting('t.s1')::uuid])::text, true);
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok($$select public.schedule_save(current_setting('t.ls')::uuid, 1, current_setting('t.lc')::uuid, 'measure',
  current_setting('t.today')::date + 1, null, '', null)$$, 'P0001', 'forbidden', '배정된 일정의 날짜를 못 바꾼다');
select throws_ok($$select public.schedule_save(current_setting('t.ls')::uuid, 1, current_setting('t.lc')::uuid, 'install',
  current_setting('t.today')::date, null, '', null)$$, 'P0001', 'forbidden', '배정된 일정의 종류를 못 바꾼다');
select throws_ok($$select public.schedule_cancel(current_setting('t.ls')::uuid, 1)$$, 'P0001', 'forbidden', '배정된 일정을 못 취소한다');
select lives_ok($$select public.schedule_save(current_setting('t.ls')::uuid, 1, current_setting('t.lc')::uuid, 'measure',
  current_setting('t.today')::date, '10:00', '메모', null)$$, '시간과 메모는 바꾼다');
select set_config('t.lu', public.schedule_save(null, null, current_setting('t.lc')::uuid, 'measure',
  current_setting('t.today')::date, null, '', null)::text, true);
select lives_ok($$select public.schedule_save(current_setting('t.lu')::uuid, 1, current_setting('t.lc')::uuid, 'measure',
  current_setting('t.today')::date + 1, null, '', null)$$, '배정 없는 일정은 날짜를 바꾼다');
select lives_ok($$select public.schedule_cancel(current_setting('t.lu')::uuid, 2)$$, '배정 없는 일정은 취소한다');

-- 14. 원가는 줄 순서가 아니라 줄에 붙는다(원가 권한 없는 편집자가 줄을 넣고 옮겨도)
reset role;
insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.lc')::uuid, current_setting('t.pv')::uuid,
  '{"doors":[],"areaId":null,"discountPct":0,"custom":[{"name":"손잡이","qty":5,"price":9000,"id":"h"},{"name":"몰딩","qty":2,"price":100,"id":"m"}]}',
  current_setting('t.c1')::uuid);
select set_config('t.lq', (select id::text from public.quotes where consult_id = current_setting('t.lc')::uuid), true);
create function pg_temp.lines(variadic p text[]) returns text
language sql immutable
as $$
  select '[' || coalesce(string_agg(case x
    when 'h' then '{"name":"손잡이","qty":5,"price":9000,"id":"h"}'
    when 'm' then '{"name":"몰딩","qty":2,"price":100,"id":"m"}'
    else format('{"name":"철거비","qty":1,"price":5,"item":"%s"}', x) end, ',' order by i), '') || ']'
  from unnest(p) with ordinality u (x, i)
$$;
create function pg_temp.edit(p_custom text) returns void
language sql
as $$ update public.quotes set input = jsonb_set(input, '{custom}', p_custom::jsonb) where id = current_setting('t.lq')::uuid $$;
create function pg_temp.items() returns jsonb
language sql security definer
as $$ select items from public.quote_costs where quote_id = current_setting('t.lq')::uuid $$;
grant execute on function pg_temp.lines(text[]), pg_temp.edit(text), pg_temp.items() to authenticated;
select tests.as_user(current_setting('t.owner')::uuid);
select pg_temp.edit(pg_temp.lines('h', 'm', 'a'));
select public.quote_cost_set(current_setting('t.lq')::uuid, 'h', null, 4000);
select public.quote_cost_set(current_setting('t.lq')::uuid, 'm', null, 70);
select public.quote_cost_set(current_setting('t.lq')::uuid, 'a', null, 900);
select tests.as_user(current_setting('t.c1')::uuid);
select pg_temp.edit(pg_temp.lines('a', 'm', 'h'));
select is(pg_temp.items(), '{"h": 4000, "m": 70, "a": 900}'::jsonb, '줄을 옮겨도 원가가 그대로다');

-- 15. 청구 줄의 원가는 줄을 뺐다 넣어도 남고, 일반 줄의 원가는 줄과 함께 지워진다
select pg_temp.edit(pg_temp.lines('m'));
select is(pg_temp.items(), '{"m": 70, "a": 900}'::jsonb, '뺀 일반 줄의 원가만 지운다');
select pg_temp.edit(pg_temp.lines('m', 'a'));
select is(pg_temp.items(), '{"m": 70, "a": 900}'::jsonb, '청구 줄을 다시 넣으면 원가가 있다');
select throws_ok($$select public.quote_cost_set(current_setting('t.lq')::uuid, 'a', 900, 1)$$, '42501', null, '원가 권한이 없으면 못 쓴다');

-- 17. 서명 뒤에는 원가를 못 쓰고, 재견적은 원가를 복사한다
select tests.as_user(current_setting('t.owner')::uuid);
update public.quotes set input = jsonb_set(input, '{doors}', '[{"w":900}]') where id = current_setting('t.lq')::uuid;
select pg_temp.edit(pg_temp.lines('m'));
reset role;
select public.quote_sign_commit(current_setting('t.owner')::uuid, q.id, q.version, '고객', current_setting('t.png'),
  jsonb_build_object('input', q.input, 'result', '{"supply":1,"total":1}'::jsonb), '{"total":0}', '<html></html>', '{"name":"업체"}')
from public.quotes q where q.id = current_setting('t.lq')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select public.quote_cost_set(current_setting('t.lq')::uuid, 'm', 70, 1)$$, 'P0001', 'quote_signed', '서명 뒤에는 쓰지 못한다');
select set_config('t.rq', public.quote_requote(current_setting('t.lq')::uuid)::text, true);
select is((select items from public.quote_costs where quote_id = current_setting('t.rq')::uuid), '{"m": 70, "a": 900}'::jsonb,
  '재견적은 원가를 복사한다');

-- 18. 청구 항목을 쓰는 업체에서 예전 화면(1, 2)은 직접 입력을 바꾸지 못한다(새 화면의 초안을 이어받아 청구 줄이 일반 줄이 되지 않게)
select set_config('request.headers', '{"x-munora-quote":"1"}', true);
select throws_ok($$update public.quotes set input = jsonb_set(input, '{custom}', pg_temp.lines('h')::jsonb) where id = current_setting('t.rq')::uuid$$,
  'P0001', 'conflict', '직접 입력을 바꾸지 못한다');
select lives_ok($$update public.quotes set input = jsonb_set(input, '{discountPct}', '3') where id = current_setting('t.rq')::uuid$$,
  '직접 입력이 그대로면 저장한다');
-- 예전 화면은 충돌 뒤 '내 것으로 덮어쓰기'를 누르면 2로 다시 보낸다
select set_config('request.headers', '{"x-munora-quote":"2"}', true);
select throws_ok($$update public.quotes set input = jsonb_set(input, '{custom}', pg_temp.lines('h')::jsonb) where id = current_setting('t.rq')::uuid$$,
  'P0001', 'conflict', '덮어쓰기로도 바꾸지 못한다');
select set_config('request.headers', '{"x-munora-quote":"3"}', true);
select lives_ok($$update public.quotes set input = jsonb_set(input, '{custom}', pg_temp.lines('h')::jsonb) where id = current_setting('t.rq')::uuid$$,
  '새 화면은 바꾼다');
select set_config('request.headers', '', true);

-- 20. 문당 작업비는 문 종류별 금액을 쓰고, 없는 종류는 기본 금액을 쓴다
reset role;
select set_config('request.headers', '', true);
select throws_ok($$update public.work_items set door_amounts = '{"p1": 1}' where tenant_id = current_setting('t.co')::uuid and name = '시공비'$$,
  '23514', null, '현장당 항목에는 문 종류별 금액을 둘 수 없다');
insert into public.work_items (tenant_id, name, amount, unit, work, billed, door_amounts)
values (current_setting('t.co')::uuid, '문별 시공', 1000, 'door', 'install', false, '{"p1": 70000, "p2": 0}');
select set_config('t.dz', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid)::text, true);
insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.dz')::uuid, current_setting('t.pv')::uuid,
  '{"doors":[{"productId":"p1"},{"productId":"p2"},{"productId":"p3"},{"productId":"p1"}],"areaId":null,"discountPct":0,"custom":[]}',
  current_setting('t.owner')::uuid);
select public.quote_sign_commit(current_setting('t.owner')::uuid,
  (select id from public.quotes where consult_id = current_setting('t.dz')::uuid), 1, '고객', current_setting('t.png'),
  jsonb_build_object('input', (select input from public.quotes where consult_id = current_setting('t.dz')::uuid),
    'result', '{"supply":1,"total":1}'::jsonb), '{"total":0}', '<html></html>', '{"name":"업체"}');
select private.record_done(current_setting('t.co')::uuid, current_setting('t.dz')::uuid);
select is((select amount from private.consult_fees where consult_id = current_setting('t.dz')::uuid and name = '문별 시공'),
  141000::bigint, '70000 + 0 + 기본 1000 + 70000');

-- 21. 결제 수단: 현금·카드만 받고, 고른 값은 지우지 못한다
select ok(private.valid_quote_input('{"doors":[],"areaId":null,"custom":[],"discountPct":0,"pay":"cash"}'), '현금');
select ok(not private.valid_quote_input('{"doors":[],"areaId":null,"custom":[],"discountPct":0,"pay":"point"}'), '다른 값은 거절');
select ok(not private.valid_quote_input('{"doors":[],"areaId":null,"custom":[],"discountPct":0,"pay":null}'), 'null 거절');
select ok(not private.valid_quote_input('{"doors":[],"areaId":null,"custom":[],"discountPct":0,"memo":1}'), '다른 키 거절');
select ok(private.valid_quote_input(jsonb_build_object('doors', jsonb_build_array(jsonb_build_object('label', repeat('a', 67000))),
  'areaId', null, 'custom', '[]'::jsonb, 'discountPct', 0)), '줄 번호가 더해진 만큼 상한이 늘었다(0054)');
select set_config('t.pc', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid)::text, true);
insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.pc')::uuid, current_setting('t.pv')::uuid,
  '{"doors":[],"areaId":null,"discountPct":0,"custom":[],"pay":"cash"}', current_setting('t.owner')::uuid);
select throws_ok($$update public.quotes set input = input - 'pay' where consult_id = current_setting('t.pc')::uuid$$,
  'P0001', 'conflict', '예전 화면이 결제 수단을 지우며 저장하지 못한다');
select lives_ok($$update public.quotes set input = jsonb_set(input, '{pay}', '"card"') where consult_id = current_setting('t.pc')::uuid$$,
  '바꾸는 것은 된다');
select throws_ok($$update public.quotes set input = jsonb_set(input, '{custom}', jsonb_build_array(jsonb_build_object('name', 'x', 'qty', 1, 'price', 1,
    'id', (select id::text from public.work_items where tenant_id = current_setting('t.co')::uuid limit 1))))
  where consult_id = current_setting('t.pc')::uuid$$, 'P0001', 'invalid_input', '일반 줄 번호로 작업 항목 id를 쓰지 못한다(0054)');

-- 22. 옵션 이미지: 자기 업체에 있는 옵션에, 가격표를 고칠 수 있는 사람만 올린다
reset role;
insert into public.option_groups (tenant_id, id, name, select_mode, unit)
values (current_setting('t.co')::uuid, '00000000-0000-4000-8000-0000000000a1', '색', 'single', 'fixed');
insert into public.options (tenant_id, id, group_id, name, price)
values (current_setting('t.co')::uuid, '00000000-0000-4000-8000-0000000000a2', '00000000-0000-4000-8000-0000000000a1', 'NG2033', 0);
select set_config('t.img', current_setting('t.co') || '/00000000-0000-4000-8000-0000000000a2', true);
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok($$insert into storage.objects (bucket_id, name) values ('option-images', current_setting('t.img'))$$,
  '42501', null, '상담팀은 올리지 못한다');
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok($$insert into storage.objects (bucket_id, name) values ('option-images', current_setting('t.img'))$$, '사장은 올린다');
select throws_ok($$insert into storage.objects (bucket_id, name) values ('option-images', current_setting('t.co') || '/x')$$,
  '42501', null, '없는 옵션 이름으로는 올리지 못한다');
select tests.as_user(current_setting('t.c1')::uuid);
select is((select count(*)::int from storage.objects where bucket_id = 'option-images'), 1, '같은 업체 직원은 본다');

select * from finish();
rollback;
