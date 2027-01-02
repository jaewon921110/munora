-- 시공 완료 상태와 견적 잠금 (0024)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.c1', tests.make_user('done-c1@done.test')::text, true);
insert into public.tenants (name, slug) values ('완료 업체', 'done-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'done-co'), true);
-- 원가 잠금 시험용 청구 항목(견적에 줄이 없어도 원가 키가 된다)
insert into public.work_items (tenant_id, id, name, amount, unit, work, billed)
values (current_setting('t.co')::uuid, '00000000-0000-0000-0000-0000000000c9', '잠금 시험', 0, 'site', 'install', true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor');
select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);

-- Z: c1의 서명 완료 상담. 서명본 견적 1개(qz)와 그 뒤에 만든 초안 1개(qd).
select set_config('t.z', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.z')::uuid, current_setting('t.pv')::uuid,
        '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.c1')::uuid);
select set_config('t.qz', (select id::text from public.quotes where consult_id = current_setting('t.z')::uuid), true);

select set_config('t.png', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', true);
select set_config('t.snap', '{"input":{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0},"result":{"total":1000}}', true);
select set_config('t.costs', '{"total":600}', true);

create function pg_temp.sign(p_quote uuid, p_version integer) returns uuid
language sql
as $$
  select public.quote_sign_commit(current_setting('t.c1')::uuid, p_quote, p_version, '김고객', current_setting('t.png'),
                                  current_setting('t.snap')::jsonb, current_setting('t.costs')::jsonb,
                                  '<html></html>', '{"name":"아네모네"}'::jsonb)
$$;

select tests.as_service();
select pg_temp.sign(current_setting('t.qz')::uuid, 1);
select set_config('t.qd', gen_random_uuid()::text, true);
insert into public.quotes (tenant_id, id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.qd')::uuid, current_setting('t.z')::uuid, current_setting('t.pv')::uuid,
        '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.c1')::uuid);

-- 완료로 만든다(완료 함수는 0025. 여기서는 잠금만 본다)
select lives_ok(format('update public.consults set status = %L, done_on = current_date, done_schedule_id = gen_random_uuid() where id = %L',
                       'done', current_setting('t.z')), 'done 상태와 완료일을 넣을 수 있다');

-- 1. 제약
select throws_ok(format('update public.consults set status = %L where id = %L', 'open', current_setting('t.z')),
                 '23514', null, 'done_on은 done·closed에만');
select throws_ok(format('update public.consults set done_on = null where id = %L', current_setting('t.z')),
                 '23514', null, 'done에는 done_on이 있어야 한다');

-- 2. 견적 잠금 (상담 작성자)
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(format($q$insert into public.quotes (consult_id, price_list_version_id, input) values (%L, %L, '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}')$q$,
                        current_setting('t.z'), current_setting('t.pv')),
                 'P0001', 'consult_done', '완료 상담에는 새 견적안이 없다');
select throws_ok(format($q$update public.quotes set input = '{"doors":[{"w":1000}],"areaId":null,"custom":[],"discountPct":0}' where id = %L$q$,
                        current_setting('t.qd')),
                 'P0001', 'consult_done', '초안도 못 고친다');
select throws_ok(format('delete from public.quotes where id = %L', current_setting('t.qd')),
                 'P0001', 'consult_done', '초안도 못 지운다');
select throws_ok(format('select public.quote_cost_set(%L, %L, null, 1)', current_setting('t.qd'), '00000000-0000-0000-0000-0000000000c9'),
                 'P0001', 'consult_done', '원가도 못 쓴다');
select throws_ok(format('select public.quote_requote(%L)', current_setting('t.qz')), 'P0001', 'consult_done', '재견적 불가');
select lives_ok(format('update public.consults set memo = %L where id = %L', '완료 뒤 메모', current_setting('t.z')),
                '상담 메모는 계속 쓴다');
select throws_ok(format('update public.consults set done_on = current_date where id = %L', current_setting('t.z')),
                 '42501', null, '완료일은 직접 못 고친다');

-- 3. 서명·승인 요청 (서버 키)
select tests.as_service();
select throws_ok(format('select pg_temp.sign(%L, 1)', current_setting('t.qd')), 'P0001', 'consult_done', '현장 서명 불가');
select throws_ok(format('select public.quote_approval_create(%L, %L, 1, %L::jsonb, %L::jsonb, %L, %L::jsonb)',
                        current_setting('t.c1'), current_setting('t.qd'), current_setting('t.snap'), current_setting('t.costs'),
                        '<html></html>', '{"name":"아네모네"}'),
                 'P0001', 'consult_done', '온라인 승인 요청 불가');

-- 4. 종료 → 재개
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(format('select public.consult_close(%L, (select version from public.consults where id = %L))',
                       current_setting('t.z'), current_setting('t.z')), '완료 상담은 종료할 수 있다');
select is((select done_on from public.consults where id = current_setting('t.z')::uuid), current_date, '종료해도 완료일이 남는다');
select lives_ok(format('select public.consult_reopen(%L, (select version from public.consults where id = %L))',
                       current_setting('t.z'), current_setting('t.z')), '재개');
select is((select status from public.consults where id = current_setting('t.z')::uuid), 'done', '완료일이 있으면 done으로');

select * from finish();
rollback;
