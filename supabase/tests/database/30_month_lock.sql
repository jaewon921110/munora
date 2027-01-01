-- 마감한 달의 원장·시공 완료 잠금 (0028)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터. D = 지난달 마지막 날, M = 지난달(업체 시간대 Asia/Seoul)
select set_config('t.owner', tests.make_user('ml-owner@ml.test')::text, true);
select set_config('t.bo', tests.make_user('ml-bowner@ml.test')::text, true);
insert into public.tenants (name, slug) values ('마감 업체', 'ml-co'), ('마감 타사', 'ml-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'ml-co'), true);
select set_config('t.co2', (select id::text from public.tenants where slug = 'ml-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co2')::uuid, current_setting('t.bo')::uuid, 'owner');
select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);
select set_config('t.today', ((now() at time zone 'Asia/Seoul')::date)::text, true);
select set_config('t.d', (date_trunc('month', current_setting('t.today')::date)::date - 1)::text, true);
select set_config('t.m', left(current_setting('t.d'), 7), true);
select set_config('t.snap', '{"input":{},"result":{"total":1100,"supply":1000}}', true);
select set_config('t.png', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', true);
select set_config('t.v1', 'b1000000-0000-4000-8000-000000000001', true);
select set_config('t.v2', 'b1000000-0000-4000-8000-000000000002', true);

create function pg_temp.e(n integer) returns uuid
language sql
as $$ select ('c1000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.add(n integer, p_date text, p_vendor text default 't.v1') returns uuid
language sql
as $$ select public.ledger_add(pg_temp.e(n), current_setting(p_vendor)::uuid, p_date::date, 'purchase', 1000, '') $$;

create function pg_temp.draft(p_consult uuid) returns uuid
language sql
as $$
  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
  values (current_setting('t.co')::uuid, p_consult, current_setting('t.pv')::uuid,
          '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.owner')::uuid)
  returning id
$$;
create function pg_temp.signed_consult() returns uuid
language plpgsql
as $$
declare
  v_c uuid := tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid);
begin
  perform public.quote_sign_commit(current_setting('t.owner')::uuid, pg_temp.draft(v_c), 1, '김고객', current_setting('t.png'),
    current_setting('t.snap')::jsonb, '{"total":600}', '<html></html>', '{"name":"업체"}');
  return v_c;
end;
$$;
create function pg_temp.install(p_consult text, p_on date) returns uuid
language sql
as $$ select public.schedule_save(null, null, current_setting(p_consult)::uuid, 'install', p_on, null, '', array[current_setting('t.owner')::uuid]) $$;
create function pg_temp.cv(p_consult text) returns integer
language sql
as $$ select version from public.consults where id = current_setting(p_consult)::uuid $$;
grant execute on function pg_temp.e(integer), pg_temp.add(integer, text, text), pg_temp.install(text, date), pg_temp.cv(text)
  to authenticated;

-- A: 완료 전(대기 링크와 다른 시공 일정이 있다). B·C·F: 지난달에 완료. E: 완료일 없음.
select set_config('t.a', pg_temp.signed_consult()::text, true);
select set_config('t.b', pg_temp.signed_consult()::text, true);
select set_config('t.c', pg_temp.signed_consult()::text, true);
select set_config('t.f', pg_temp.signed_consult()::text, true);
select set_config('t.g', pg_temp.signed_consult()::text, true);
select set_config('t.qd', pg_temp.draft(current_setting('t.a')::uuid)::text, true);
select public.quote_approval_create(current_setting('t.owner')::uuid, current_setting('t.qd')::uuid, 1,
  current_setting('t.snap')::jsonb, '{"total":600}', '<html></html>', '{"name":"업체"}');

select tests.as_user(current_setting('t.owner')::uuid);
select public.vendor_save(current_setting('t.v1')::uuid, null, '가자재', 'supplier', '', true);
select pg_temp.add(1, current_setting('t.d'));
select pg_temp.add(2, current_setting('t.d'));
select public.ledger_void(pg_temp.e(2));
select set_config('t.sa', pg_temp.install('t.a', current_setting('t.d')::date)::text, true);
select set_config('t.sa2', pg_temp.install('t.a', current_setting('t.today')::date + 7)::text, true);
select set_config('t.sb', pg_temp.install('t.b', current_setting('t.d')::date)::text, true);
select public.schedule_done(current_setting('t.sb')::uuid, 1);
select public.schedule_done(pg_temp.install('t.c', current_setting('t.d')::date), 1);
select public.schedule_done(pg_temp.install('t.f', current_setting('t.d')::date), 1);
reset role;
select set_config('t.sbv', (select version::text from private.schedules where id = current_setting('t.sb')::uuid), true);

-- 지난달을 마감한다
insert into private.month_closes (tenant_id, month, closed_by, snapshot) values
  (current_setting('t.co')::uuid, date_trunc('month', current_setting('t.d')::date)::date, current_setting('t.owner')::uuid, '{}');

-- 1. 권한
select ok((select relrowsecurity from pg_class where oid = 'private.month_closes'::regclass), '마감 표는 RLS');
select ok(not has_table_privilege('authenticated', 'private.month_closes', 'select'), '마감 표는 직접 못 읽는다');
select ok(not has_function_privilege('authenticated', 'private.assert_month_open(uuid,date)', 'execute'), '내부 함수는 닫혀 있다');
select ok(not has_function_privilege('authenticated', 'private.lock_month(uuid,date,boolean)', 'execute'), '잠금 함수도 닫혀 있다');

-- 2. 원장
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select pg_temp.add(3, current_setting('t.d'))$$, 'P0001', 'month_closed', '마감한 달 날짜로는 못 더한다');
select is(pg_temp.add(1, current_setting('t.d')), pg_temp.e(1), '마감 전에 저장한 기록의 재시도는 성공');
select throws_ok($$select public.ledger_void(pg_temp.e(1))$$, 'P0001', 'month_closed', '마감한 달의 기록은 취소 못 한다');
select lives_ok($$select public.ledger_void(pg_temp.e(2))$$, '이미 취소한 것은 그대로 성공');
select is(pg_temp.add(4, current_setting('t.today')), pg_temp.e(4), '이번 달 기록은 된다');
select is(public.ledger_list(current_setting('t.v1')::uuid) -> 'closedMonths', jsonb_build_array(current_setting('t.m')),
  '원장이 마감한 달을 알려 준다');
reset role;
select is((select voided_at from private.ledger_entries where tenant_id = current_setting('t.co')::uuid and id = pg_temp.e(1)),
  null, '거절한 취소는 흔적이 없다');

-- 3. 상담
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(format('select public.schedule_done(%L, 1)', current_setting('t.sa')), 'P0001', 'month_closed',
  '마감한 달 날짜로는 시공 완료 못 한다');
reset role;
select is((select status from public.consults where id = current_setting('t.a')::uuid), 'signed', '상태는 그대로');
select is((select done_at from private.schedules where id = current_setting('t.sa')::uuid), null, '일정도 완료 전');
select is((select cancelled_at from private.schedules where id = current_setting('t.sa2')::uuid), null, '다른 시공 일정은 취소되지 않는다');
select is((select status from public.quote_approvals where quote_id = current_setting('t.qd')::uuid), 'pending',
  '대기 링크는 그대로');

select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(format('select public.schedule_undone(%L, %s)', current_setting('t.sb'), current_setting('t.sbv')),
  'P0001', 'month_closed', '마감한 달의 완료는 못 되돌린다');
select throws_ok($$select public.consult_delete(current_setting('t.c')::uuid, pg_temp.cv('t.c'))$$, 'P0001', 'month_closed',
  '마감한 달에 완료한 상담은 못 지운다');
select lives_ok($$select public.consult_close(current_setting('t.f')::uuid, pg_temp.cv('t.f'))$$, '종료는 매출을 안 바꾼다');
select lives_ok($$select public.consult_reopen(current_setting('t.f')::uuid, pg_temp.cv('t.f'))$$, '재개도 된다');
select lives_ok($$select public.consult_delete(current_setting('t.g')::uuid, pg_temp.cv('t.g'))$$, '완료일 없는 상담은 지운다');

-- 4. 업체 격리
select tests.as_user(current_setting('t.bo')::uuid);
select public.vendor_save(current_setting('t.v2')::uuid, null, '타사 자재', 'supplier', '', true);
select is(pg_temp.add(5, current_setting('t.d'), 't.v2'), pg_temp.e(5), '다른 업체의 달은 열려 있다');

-- 5. 마감 행이 없어지면 다시 된다
reset role;
delete from private.month_closes where tenant_id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok($$select public.ledger_void(pg_temp.e(1))$$, '취소된다');
select lives_ok(format('select public.schedule_done(%L, 1)', current_setting('t.sa')), '시공 완료된다');

select * from finish();
rollback;
