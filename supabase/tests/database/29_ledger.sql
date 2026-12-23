-- 거래처 원장 기록·취소·조회 (0027)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터
select set_config('t.owner', tests.make_user('lg-owner@lg.test')::text, true);
select set_config('t.c1', tests.make_user('lg-c1@lg.test')::text, true);
select set_config('t.bo', tests.make_user('lg-bowner@lg.test')::text, true);
insert into public.tenants (name, slug) values ('원장 업체', 'lg-co'), ('원장 타사', 'lg-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'lg-co'), true);
select set_config('t.co2', (select id::text from public.tenants where slug = 'lg-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor'),
  (current_setting('t.co2')::uuid, current_setting('t.bo')::uuid, 'owner');
update public.profiles set display_name = '김사장' where id = current_setting('t.owner')::uuid;
select set_config('t.today', ((now() at time zone 'Asia/Seoul')::date)::text, true);

select set_config('t.v1', 'b0000000-0000-4000-8000-000000000001', true);
select set_config('t.v2', 'b0000000-0000-4000-8000-000000000002', true);
select set_config('t.v3', 'b0000000-0000-4000-8000-000000000003', true);
select set_config('t.e1', 'c0000000-0000-4000-8000-000000000001', true);

-- n번째 기록 id
create function pg_temp.e(n integer) returns uuid
language sql
as $$ select ('c0000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.d(p_days integer) returns date
language sql
as $$ select current_setting('t.today')::date + p_days $$;
create function pg_temp.add(n integer, p_vendor text, p_date date, p_kind text, p_amount bigint, p_memo text default '')
returns uuid
language sql
as $$ select public.ledger_add(pg_temp.e(n), current_setting(p_vendor)::uuid, p_date, p_kind, p_amount, p_memo) $$;
create function pg_temp.list(p_vendor text default 't.v1') returns jsonb
language sql
as $$ select public.ledger_list(current_setting(p_vendor)::uuid) $$;
grant execute on function pg_temp.e(integer), pg_temp.d(integer),
  pg_temp.add(integer, text, date, text, bigint, text), pg_temp.list(text) to authenticated;

-- 1. 권한
select ok(not has_function_privilege('anon', 'public.ledger_add(uuid,uuid,date,text,bigint,text)', 'execute'), 'anon 추가 불가');
select ok(not has_function_privilege('anon', 'public.ledger_void(uuid)', 'execute'), 'anon 취소 불가');
select ok(not has_function_privilege('anon', 'public.ledger_list(uuid)', 'execute'), 'anon 조회 불가');

select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok('select * from private.ledger_entries', '42501', null, '표는 직접 못 읽는다');
select public.vendor_save(current_setting('t.v1')::uuid, null, '가자재', 'supplier', '', true);
select public.vendor_save(current_setting('t.v2')::uuid, null, '나고객', 'customer', '', true);
select public.vendor_save(current_setting('t.v3')::uuid, null, '다업체', 'both', '', true);

-- 2. 기록과 잔액
select is(pg_temp.add(1, 't.v1', pg_temp.d(-3), 'purchase', 1000000, ' 유리 '), pg_temp.e(1), '매입');
select pg_temp.add(2, 't.v1', pg_temp.d(0), 'payment', 100000);
select pg_temp.add(3, 't.v1', pg_temp.d(0), 'payment', 300000);
select pg_temp.add(4, 't.v2', pg_temp.d(0), 'sale', 3000000);
select pg_temp.add(5, 't.v2', pg_temp.d(0), 'receipt', 1000000);
select is(pg_temp.list() #>> '{vendor,payable}', '600000', '보낼 돈 = 매입 - 지급');
select is(pg_temp.list('t.v2') #>> '{vendor,receivable}', '2000000', '받을 돈 = 매출 - 입금');
select is(pg_temp.list() ->> 'today', current_setting('t.today'), '업체의 오늘');
select is((select array_agg(x ->> 'id') from jsonb_array_elements(pg_temp.list() -> 'entries') x),
  array[pg_temp.e(3)::text, pg_temp.e(2)::text, pg_temp.e(1)::text], '날짜 내림차순, 같은 날은 나중 것이 먼저');
select is((pg_temp.list() #> '{entries,2}') - 'id' - 'date',
  '{"kind":"purchase","amount":1000000,"memo":"유리","createdByName":"김사장","voidedAt":null}'::jsonb, '기록 한 줄');

-- 3. 재호출과 충돌
select is(pg_temp.add(1, 't.v1', pg_temp.d(-3), 'purchase', 1000000, '유리'), pg_temp.e(1), '같은 내용(메모 공백만 다름)은 성공');
select throws_ok($$select pg_temp.add(1, 't.v1', pg_temp.d(-3), 'purchase', 1000001, '유리')$$, 'P0001', 'conflict', '다른 금액');
select throws_ok($$select pg_temp.add(1, 't.v1', pg_temp.d(-2), 'purchase', 1000000, '유리')$$, 'P0001', 'conflict', '다른 날짜');
select throws_ok($$select pg_temp.add(1, 't.v1', pg_temp.d(-3), 'payment', 1000000, '유리')$$, 'P0001', 'conflict', '다른 종류');
select throws_ok($$select pg_temp.add(1, 't.v3', pg_temp.d(-3), 'purchase', 1000000, '유리')$$, 'P0001', 'conflict', '다른 거래처');
select is(jsonb_array_length(pg_temp.list() -> 'entries'), 3, '행 수는 그대로');

-- 4. 입력 검사 (성공하는 경계 기록은 v3에)
select throws_ok($$select public.ledger_add(null, current_setting('t.v3')::uuid, pg_temp.d(0), 'sale', 1, '')$$, 'P0001', 'invalid_input', 'id 없음');
select throws_ok($$select pg_temp.add(10, 't.v3', pg_temp.d(0), 'sale', 0)$$, 'P0001', 'invalid_input', '0원');
select throws_ok($$select pg_temp.add(10, 't.v3', pg_temp.d(0), 'sale', -1)$$, 'P0001', 'invalid_input', '음수');
select throws_ok($$select pg_temp.add(10, 't.v3', pg_temp.d(0), 'sale', 100000000001)$$, 'P0001', 'invalid_input', '상한 초과');
select throws_ok($$select pg_temp.add(10, 't.v3', pg_temp.d(0), 'sale', null)$$, 'P0001', 'invalid_input', '금액 없음');
select throws_ok($$select pg_temp.add(10, 't.v3', pg_temp.d(0), 'refund', 1)$$, 'P0001', 'invalid_input', '모르는 종류');
select throws_ok($$select pg_temp.add(10, 't.v3', pg_temp.d(0), 'sale', 1, repeat('a', 301))$$, 'P0001', 'invalid_input', '301자 메모');
select throws_ok($$select pg_temp.add(10, 't.v3', date '2019-12-31', 'sale', 1)$$, 'P0001', 'invalid_input', '너무 옛날');
select throws_ok($$select pg_temp.add(10, 't.v3', pg_temp.d(32), 'sale', 1)$$, 'P0001', 'invalid_input', '32일 뒤');
select throws_ok($$select pg_temp.add(10, 't.v3', null, 'sale', 1)$$, 'P0001', 'invalid_input', '날짜 없음');
select is(pg_temp.add(10, 't.v3', pg_temp.d(0), 'sale', 100000000000), pg_temp.e(10), '상한');
select is(pg_temp.add(11, 't.v3', date '2020-01-01', 'sale', 1), pg_temp.e(11), '2020-01-01');
select is(pg_temp.add(12, 't.v3', pg_temp.d(31), 'sale', 1), pg_temp.e(12), '31일 뒤');

-- 5. 업체 시간대의 오늘 (두 곳의 날짜는 늘 다르다)
reset role;
update public.tenants set timezone = 'Pacific/Kiritimati' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select is(pg_temp.list() ->> 'today', ((now() at time zone 'Pacific/Kiritimati')::date)::text, 'Kiritimati의 오늘');
reset role;
update public.tenants set timezone = 'Pacific/Pago_Pago' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select is(pg_temp.list() ->> 'today', ((now() at time zone 'Pacific/Pago_Pago')::date)::text, 'Pago_Pago의 오늘');
reset role;
update public.tenants set timezone = 'Asia/Seoul' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);

-- 6. 사용 중지 거래처와 취소
select public.vendor_save(current_setting('t.v1')::uuid, 1, '가자재', 'supplier', '', false);
select is(pg_temp.add(1, 't.v1', pg_temp.d(-3), 'purchase', 1000000, '유리'), pg_temp.e(1), '중지 뒤의 재시도는 성공');
select throws_ok($$select pg_temp.add(20, 't.v1', pg_temp.d(0), 'purchase', 1)$$, 'P0001', 'vendor_inactive', '중지 거래처에 추가 불가');
select lives_ok($$select public.ledger_void(pg_temp.e(1))$$, '중지 거래처의 기록도 취소한다');
select is(pg_temp.list() #>> '{vendor,payable}', '-400000', '취소한 기록은 잔액에서 빠진다');
select isnt(pg_temp.list() #>> '{entries,2,voidedAt}', null, '취소 표시');
select is(jsonb_array_length(pg_temp.list() -> 'entries'), 3, '행은 남는다');
select lives_ok($$select public.ledger_void(pg_temp.e(1))$$, '다시 취소해도 성공');
select is(pg_temp.add(1, 't.v1', pg_temp.d(-3), 'purchase', 1000000, '유리'), pg_temp.e(1), '취소한 id의 재호출은 새로 쓰지 않는다');
select throws_ok($$select public.ledger_void(pg_temp.e(99))$$, 'P0001', 'not_found', '없는 기록');

-- 7. 업체 격리와 권한
select tests.as_user(current_setting('t.bo')::uuid);
select throws_ok('select pg_temp.list()', 'P0001', 'not_found', '남의 원장 조회');
select throws_ok($$select pg_temp.add(30, 't.v1', pg_temp.d(0), 'purchase', 1)$$, 'P0001', 'not_found', '남의 거래처에 추가');
select throws_ok($$select public.ledger_void(pg_temp.e(2))$$, 'P0001', 'not_found', '남의 기록 취소');
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok('select pg_temp.list()', 'P0001', 'forbidden', '상담 역할 조회');
select throws_ok($$select pg_temp.add(30, 't.v2', pg_temp.d(0), 'sale', 1)$$, 'P0001', 'forbidden', '상담 역할 추가');
select throws_ok($$select public.ledger_void(pg_temp.e(2))$$, 'P0001', 'forbidden', '상담 역할 취소');

-- 8. 중지 업체
reset role;
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok('select pg_temp.list()', '중지 업체도 읽는다');
select throws_ok($$select pg_temp.add(30, 't.v2', pg_temp.d(0), 'sale', 1)$$, 'P0001', 'forbidden', '중지 업체 추가');
select throws_ok($$select public.ledger_void(pg_temp.e(2))$$, 'P0001', 'forbidden', '중지 업체 취소');
reset role;

-- 9. 감사
select is((select count(*)::integer from public.audit_log
           where tenant_id = current_setting('t.co')::uuid and action = 'ledger.add'), 8, '쓴 기록만');
select is((select count(*)::integer from public.audit_log
           where tenant_id = current_setting('t.co')::uuid and action = 'ledger.void'), 1, '취소는 한 번');
select is((select array_agg(distinct k order by k) from public.audit_log a, jsonb_object_keys(a.detail) k
           where a.entity = 'ledger_entry'), array['kind', 'vendorId'], 'detail은 종류와 거래처 id뿐');

select * from finish();
rollback;
