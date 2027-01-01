-- 월 정산 조회·마감·마감 취소 (0028)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터. M = 지난달, D = M의 마지막 날, D1 = M의 첫날(업체 시간대 Asia/Seoul)
select set_config('t.owner', tests.make_user('st-owner@st.test')::text, true);
select set_config('t.admin', tests.make_user('st-admin@st.test')::text, true);
select set_config('t.c1', tests.make_user('st-c1@st.test')::text, true);
select set_config('t.s1', tests.make_user('st-s1@st.test')::text, true);
select set_config('t.s2', tests.make_user('st-s2@st.test')::text, true);
select set_config('t.bo', tests.make_user('st-bowner@st.test')::text, true);
insert into public.tenants (name, slug) values ('정산 업체', 'st-co'), ('정산 타사', 'st-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'st-co'), true);
select set_config('t.co2', (select id::text from public.tenants where slug = 'st-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.admin')::uuid, 'admin'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.s1')::uuid, 'staff'),
  (current_setting('t.co')::uuid, current_setting('t.s2')::uuid, 'staff'),
  (current_setting('t.co2')::uuid, current_setting('t.bo')::uuid, 'owner');
update public.profiles set display_name = '김사장' where id = current_setting('t.owner')::uuid;
update public.profiles set display_name = '이담당' where id = current_setting('t.c1')::uuid;
update public.profiles set display_name = '가시공' where id = current_setting('t.s1')::uuid;
update public.profiles set display_name = '나시공' where id = current_setting('t.s2')::uuid;
select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);
select set_config('t.today', ((now() at time zone 'Asia/Seoul')::date)::text, true);
select set_config('t.d', (date_trunc('month', current_setting('t.today')::date)::date - 1)::text, true);
select set_config('t.d1', date_trunc('month', current_setting('t.d')::date)::date::text, true);
select set_config('t.m', left(current_setting('t.d'), 7), true);
select set_config('t.now_m', left(current_setting('t.today'), 7), true);
select set_config('t.next_m', to_char(current_setting('t.today')::date + interval '1 month', 'YYYY-MM'), true);
select set_config('t.prev2', to_char(current_setting('t.d1')::date - 1, 'YYYY-MM'), true);
select set_config('t.png', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', true);
select set_config('t.v1', 'b2000000-0000-4000-8000-000000000001', true);

create function pg_temp.e(n integer) returns uuid
language sql
as $$ select ('c2000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.add(n integer, p_date text, p_kind text, p_amount bigint) returns uuid
language sql
as $$ select public.ledger_add(pg_temp.e(n), current_setting('t.v1')::uuid, p_date::date, p_kind, p_amount, '') $$;

create function pg_temp.signed_consult(p_name text, p_supply integer, p_assignee uuid) returns uuid
language plpgsql
as $$
declare
  v_c uuid := tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid);
  v_q uuid;
begin
  update public.consults set customer_name = p_name, assignee_id = p_assignee where id = v_c;
  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
  values (current_setting('t.co')::uuid, v_c, current_setting('t.pv')::uuid,
          '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.owner')::uuid)
  returning id into v_q;
  perform public.quote_sign_commit(current_setting('t.owner')::uuid, v_q, 1, p_name, current_setting('t.png'),
    jsonb_build_object('input', '{}'::jsonb, 'result', jsonb_build_object('supply', p_supply, 'total', p_supply + p_supply / 10)),
    '{"total":600}', '<html></html>', '{"name":"업체"}');
  return v_c;
end;
$$;
create function pg_temp.done(p_consult text, p_on text, p_crew uuid[]) returns void
language sql
as $$
  select public.schedule_done(
    public.schedule_save(null, null, current_setting(p_consult)::uuid, 'install', p_on::date, null, '', p_crew), 1)
$$;
create function pg_temp.get(p_month text default null) returns jsonb
language sql
as $$ select public.settlement_get(coalesce(p_month, current_setting('t.m'))) $$;
-- 화면이 보던 값(지금 값에 p_patch를 덮어쓴다)
create function pg_temp.seen(p_month text, p_patch jsonb default '{}') returns jsonb
language sql
as $$
  select jsonb_build_object('count', d #> '{sales,count}', 'total', d #> '{sales,total}') || (d -> 'ledger')
         || jsonb_build_object('version', s -> 'version') || p_patch
  from (select s, s -> 'data' as d from (select public.settlement_get(p_month) as s) y) x
$$;
create function pg_temp.close(p_month text, p_note text default '', p_patch jsonb default '{}') returns void
language sql
as $$ select public.settlement_close(p_month, p_note, pg_temp.seen(current_setting('t.m'), p_patch)) $$;
grant execute on function pg_temp.e(integer), pg_temp.add(integer, text, text, bigint), pg_temp.done(text, text, uuid[]),
  pg_temp.get(text), pg_temp.seen(text, jsonb), pg_temp.close(text, text, jsonb) to authenticated;

select set_config('t.p', pg_temp.signed_consult('고객P', 1000, current_setting('t.c1')::uuid)::text, true);
select set_config('t.q', pg_temp.signed_consult('고객Q', 2000, null)::text, true);
select set_config('t.r', pg_temp.signed_consult('지운고객', 5000, null)::text, true);

select tests.as_user(current_setting('t.owner')::uuid);
select pg_temp.done('t.p', current_setting('t.d1'), array[current_setting('t.s1')::uuid, current_setting('t.s2')::uuid]);
-- 시공자 없이 완료한 상담은 0050 전의 자료로만 생긴다
reset role;
alter table private.schedules disable trigger schedules_require_crew;
select tests.as_user(current_setting('t.owner')::uuid);
select pg_temp.done('t.q', current_setting('t.d'), null);
select pg_temp.done('t.r', current_setting('t.d'), null);
reset role;
alter table private.schedules enable trigger schedules_require_crew;
select tests.as_user(current_setting('t.owner')::uuid);
select public.consult_delete(current_setting('t.r')::uuid,
  (select version from public.consults where id = current_setting('t.r')::uuid));
select public.vendor_save(current_setting('t.v1')::uuid, null, '가자재', 'both', '', true);
select pg_temp.add(1, current_setting('t.d'), 'purchase', 1000000);
select pg_temp.add(2, current_setting('t.d'), 'payment', 400000);
select pg_temp.add(3, current_setting('t.d1'), 'sale', 200000);
select pg_temp.add(4, current_setting('t.d'), 'purchase', 5);
select public.ledger_void(pg_temp.e(4));
select pg_temp.add(5, current_setting('t.today'), 'purchase', 777);

-- 1. 집계
select is(pg_temp.get() #> '{data,sales}', '{"count":2,"supply":3000,"total":3300}'::jsonb, '삭제한 상담은 뺀 시공 매출');
select is(pg_temp.get() #> '{data,ledger}', '{"purchase":1000000,"payment":400000,"sale":200000,"receipt":0}'::jsonb,
  '취소한 기록과 다른 달을 뺀 원장 합계');
select is(pg_temp.get() #> '{data,byAssignee}',
  '[{"name":"이담당","count":1,"total":1100},{"name":"","count":1,"total":2200}]'::jsonb, '상담 담당별, 담당 없음은 끝');
select is(pg_temp.get() #> '{data,byCrew}',
  '[{"name":"가시공","count":1},{"name":"나시공","count":1},{"name":"","count":1}]'::jsonb, '시공 담당은 각자 1건');
select is(pg_temp.get() #> '{data,jobs}', jsonb_build_array(
  jsonb_build_object('consultId', current_setting('t.p'), 'date', current_setting('t.d1'), 'customerName', '고객P', 'assigneeName', '이담당',
    'crewNames', jsonb_build_array('가시공', '나시공'), 'total', 1100),
  jsonb_build_object('consultId', current_setting('t.q'), 'date', current_setting('t.d'), 'customerName', '고객Q', 'assigneeName', '',
    'crewNames', '[]'::jsonb, 'total', 2200)), '완료일 순 상담 목록');
select is(pg_temp.get() #>> '{data,month}', current_setting('t.m'), 'data의 달');
select is(pg_temp.get() ->> 'today', current_setting('t.today'), '업체의 오늘');
select is(pg_temp.get() -> 'closed', 'null'::jsonb, '마감 전');
select is(pg_temp.get() -> 'closedMonths', '[]'::jsonb, '마감한 달 없음');
select is(public.settlement_get(null) ->> 'month', current_setting('t.m'), '달을 안 주면 지난달');
select is(pg_temp.get(current_setting('t.now_m')) ->> 'month', current_setting('t.now_m'), '이번 달도 볼 수 있다');
select is(public.settlement_due(), current_setting('t.m'), '알릴 달');

-- 2. 달 검사
select throws_ok($$select public.settlement_get('2026-13')$$, 'P0001', 'invalid_input', '없는 달');
select throws_ok($$select public.settlement_get('2026-1')$$, 'P0001', 'invalid_input', '모양');
select throws_ok($$select public.settlement_get('2019-12')$$, 'P0001', 'invalid_input', '2020년 전');
select throws_ok($$select pg_temp.get(current_setting('t.next_m'))$$, 'P0001', 'invalid_input', '다음 달');
select throws_ok($$select pg_temp.close(current_setting('t.now_m'))$$, 'P0001', 'invalid_input', '이번 달은 마감 못 한다');
select throws_ok($$select pg_temp.close(current_setting('t.next_m'))$$, 'P0001', 'invalid_input', '다음 달은 마감 못 한다');
select throws_ok($$select pg_temp.close(null)$$, 'P0001', 'invalid_input', '마감은 달이 있어야 한다');
select throws_ok($$select public.settlement_reopen(current_setting('t.now_m'))$$, 'P0001', 'invalid_input', '이번 달 취소');

-- 업체 시간대로 끝난 달인지 본다
reset role;
update public.tenants set timezone = 'Pacific/Kiritimati' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select pg_temp.close(to_char((now() at time zone 'Pacific/Kiritimati')::date, 'YYYY-MM'))$$,
  'P0001', 'invalid_input', 'Kiritimati의 이번 달');
reset role;
update public.tenants set timezone = 'Pacific/Pago_Pago' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select pg_temp.close(to_char((now() at time zone 'Pacific/Pago_Pago')::date, 'YYYY-MM'))$$,
  'P0001', 'invalid_input', 'Pago_Pago의 이번 달');
reset role;
update public.tenants set timezone = 'Asia/Seoul' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);

-- 3. 마감
select throws_ok($$select pg_temp.close(current_setting('t.m'), '', '{"purchase":1000001}')$$, 'P0001', 'conflict',
  '보던 원장 합계가 다르면 거절');
select throws_ok($$select pg_temp.close(current_setting('t.m'), '', '{"total":3301}')$$, 'P0001', 'conflict',
  '보던 시공 합계가 다르면 거절');
select throws_ok($$select public.settlement_close(current_setting('t.m'), '', null)$$, 'P0001', 'conflict', '본 값 없음');
select throws_ok($$select public.settlement_close(current_setting('t.m'), '', pg_temp.seen(current_setting('t.m')) - 'version')$$,
  'P0001', 'conflict', '팀별·개인별 실적이 있는 달은 확인 값 없이 마감 안 함');
select throws_ok($$select pg_temp.close(current_setting('t.m'), repeat('a', 201))$$, 'P0001', 'invalid_input', '201자 메모');
select is(pg_temp.get() -> 'closed', 'null'::jsonb, '거절한 마감은 흔적이 없다');
select set_config('t.before', (pg_temp.get() -> 'data')::text, true);
select lives_ok($$select pg_temp.close(current_setting('t.m'), '  메모  ')$$, '마감');
select is(pg_temp.get() #>> '{closed,note}', '메모', '메모는 앞뒤 공백을 뺀다');
select is(pg_temp.get() #>> '{closed,byName}', '김사장', '마감한 사람');
select isnt(pg_temp.get() #>> '{closed,at}', null, '마감한 때');
select is(pg_temp.get() -> 'closedMonths', jsonb_build_array(current_setting('t.m')), '마감한 달 목록');
select is(public.settlement_due(), null, '마감하면 알리지 않는다');
reset role;
update public.consults set customer_name = '이름바꿈' where id = current_setting('t.p')::uuid;
update public.profiles set display_name = '바뀐이름' where id = current_setting('t.c1')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select is(pg_temp.get() -> 'data', current_setting('t.before')::jsonb, '마감한 달은 마감 때 값을 보인다');
select throws_ok($$select pg_temp.close(current_setting('t.m'))$$, 'P0001', 'conflict', '두 번 마감');

-- 4. 권한
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok($$select pg_temp.get()$$, 'P0001', 'forbidden', 'finance 없으면 조회 불가');
select throws_ok($$select public.settlement_close(current_setting('t.prev2'), '', '{}')$$, 'P0001', 'forbidden', '마감 불가');
select throws_ok($$select public.settlement_reopen(current_setting('t.m'))$$, 'P0001', 'forbidden', '취소 불가');
select is(public.settlement_due(), null, '알림도 없다');

select tests.as_user(current_setting('t.admin')::uuid);
select throws_ok($$select public.settlement_reopen(current_setting('t.m'))$$, 'P0001', 'forbidden', '마감 취소는 사장만');
select lives_ok(
  $$select public.settlement_close(current_setting('t.prev2'), '', pg_temp.seen(current_setting('t.prev2')))$$,
  'finance가 있는 관리자는 마감한다');

reset role;
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok($$select pg_temp.get()$$, '중지 업체도 읽는다');
select throws_ok($$select public.settlement_reopen(current_setting('t.m'))$$, 'P0001', 'forbidden', '중지 업체는 취소 불가');
select throws_ok($$select public.settlement_close(current_setting('t.prev2'), '', '{}')$$, 'P0001', 'forbidden', '중지 업체는 마감 불가');
reset role;
update public.tenants set status = 'active' where id = current_setting('t.co')::uuid;

-- 5. 업체 격리
select tests.as_user(current_setting('t.bo')::uuid);
select is(pg_temp.get() #>> '{data,sales,count}', '0', '다른 업체의 시공은 안 보인다');
select is(pg_temp.get() -> 'closed', 'null'::jsonb, '다른 업체의 마감도 안 보인다');
select is(public.settlement_due(), null, '기록이 없으면 알리지 않는다');

-- 6. 마감 취소
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok($$select public.settlement_reopen(current_setting('t.m'))$$, '사장은 취소한다');
select lives_ok($$select public.settlement_reopen(current_setting('t.m'))$$, '마감 안 한 달의 취소는 그대로 성공');
select is(pg_temp.get() -> 'closed', 'null'::jsonb, '다시 열렸다');
select is(pg_temp.get() #>> '{data,jobs,0,customerName}', '이름바꿈', '열린 달은 지금 값');
select is(public.settlement_due(), current_setting('t.m'), '다시 알린다');

-- 7. 감사 기록과 실행 권한
reset role;
select is((select count(*)::integer from public.audit_log
           where tenant_id = current_setting('t.co')::uuid and action = 'settlement.close'), 2, '마감 2건');
select is((select count(*)::integer from public.audit_log
           where tenant_id = current_setting('t.co')::uuid and action = 'settlement.reopen'), 1, '취소 1건');
select is((select array_agg(distinct detail) from public.audit_log
           where tenant_id = current_setting('t.co')::uuid and action = 'settlement.reopen'),
  array[jsonb_build_object('month', current_setting('t.m'))], 'detail에는 달만');
select is((select count(*)::integer from public.audit_log
           where tenant_id = current_setting('t.co')::uuid and action = 'settlement.close'
             and detail - 'month' <> '{}'::jsonb), 0, '마감 detail에도 달만');
select ok(not has_function_privilege('anon', 'public.settlement_get(text)', 'execute'), 'anon 조회 불가');
select ok(not has_function_privilege('anon', 'public.settlement_close(text,text,jsonb)', 'execute'), 'anon 마감 불가');
select ok(not has_function_privilege('anon', 'public.settlement_reopen(text)', 'execute'), 'anon 취소 불가');
select ok(not has_function_privilege('anon', 'public.settlement_due()', 'execute'), 'anon 알림 불가');
select ok(not has_function_privilege('authenticated', 'private.settlement_data(uuid,date)', 'execute'), '집계 함수는 닫혀 있다');

select * from finish();
rollback;
