-- 상담 종료·재개·삭제 RPC (0018)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.owner', tests.make_user('state-owner@state.test')::text, true);
select set_config('t.c1', tests.make_user('state-c1@state.test')::text, true);
select set_config('t.c2', tests.make_user('state-c2@state.test')::text, true);
select set_config('t.c3', tests.make_user('state-c3@state.test')::text, true);
select set_config('t.st', tests.make_user('state-staff@state.test')::text, true);
select set_config('t.other_owner', tests.make_user('state-other-owner@state.test')::text, true);
insert into public.tenants (name, slug) values ('상태 업체', 'state-co'), ('상태 타사', 'state-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'state-co'), true);
select set_config('t.other', (select id::text from public.tenants where slug = 'state-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.c2')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.c3')::uuid, 'counselor'),
  (current_setting('t.other')::uuid, current_setting('t.other_owner')::uuid, 'owner');
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.st')::uuid, 'staff');

select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);

-- X: c1의 열린 상담(견적안 1개, 초안). version 1.
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.x')::uuid, current_setting('t.pv')::uuid,
        '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.c1')::uuid);
select set_config('t.qx', (select id::text from public.quotes where consult_id = current_setting('t.x')::uuid), true);

-- Z: c1의 서명 완료 상담. 서명 뒤 version 2.
select set_config('t.z', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.z')::uuid, current_setting('t.pv')::uuid,
        '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.c1')::uuid);
select set_config('t.qz', (select id::text from public.quotes where consult_id = current_setting('t.z')::uuid), true);

-- S: 영업팀(staff)이 만든 상담
select set_config('t.s', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.st')::uuid)::text, true);

-- 서명 도우미(서비스 역할에서만 부른다)
select set_config('t.png', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', true);
select set_config('t.snap', '{"input":{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0},"result":{"total":1000}}', true);
select set_config('t.costs', '{"total":600}', true);

create function pg_temp.sign(p_user uuid, p_quote uuid, p_version integer) returns uuid
language sql
as $$
  select public.quote_sign_commit(p_user, p_quote, p_version, '김고객', current_setting('t.png'),
                                  current_setting('t.snap')::jsonb, current_setting('t.costs')::jsonb,
                                  '<html></html>', '{"name":"아네모네"}'::jsonb)
$$;

select tests.as_service();
select set_config('t.sz', pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.qz')::uuid, 1)::text, true);

-- 1. 실행 권한
select ok(has_function_privilege('authenticated', 'public.consult_close(uuid,integer)', 'execute'), 'authenticated는 consult_close를 부른다');
select ok(has_function_privilege('authenticated', 'public.consult_reopen(uuid,integer)', 'execute'), 'authenticated는 consult_reopen을 부른다');
select ok(has_function_privilege('authenticated', 'public.consult_delete(uuid,integer)', 'execute'), 'authenticated는 consult_delete를 부른다');
select ok(not has_function_privilege('anon', 'public.consult_close(uuid,integer)', 'execute'), 'anon은 consult_close를 못 부른다');
select ok(not has_function_privilege('anon', 'public.consult_reopen(uuid,integer)', 'execute'), 'anon은 consult_reopen을 못 부른다');
select ok(not has_function_privilege('anon', 'public.consult_delete(uuid,integer)', 'execute'), 'anon은 consult_delete를 못 부른다');
select ok(not has_function_privilege('service_role', 'public.consult_close(uuid,integer)', 'execute'), 'service_role은 consult_close를 못 부른다');
select ok(not has_function_privilege('service_role', 'public.consult_reopen(uuid,integer)', 'execute'), 'service_role은 consult_reopen을 못 부른다');
select ok(not has_function_privilege('service_role', 'public.consult_delete(uuid,integer)', 'execute'), 'service_role은 consult_delete를 못 부른다');
select ok(not has_function_privilege('authenticated', 'private.consult_for_action(uuid,integer,text)', 'execute'), 'consult_for_action은 API 역할이 못 부른다');
select ok(not has_function_privilege('service_role', 'private.consult_for_action(uuid,integer,text)', 'execute'), 'consult_for_action은 service_role도 못 부른다');
select ok(not has_function_privilege('anon', 'private.consult_for_action(uuid,integer,text)', 'execute'), 'consult_for_action은 anon도 못 부른다');

-- 2. 종료·재개 (X: v1 열림, Z: v2 서명 완료)
-- 중지 업체: 쓰기 범위가 꺼지므로 forbidden
select tests.as_service();
select set_config('t.co_status', (select status from public.tenants where id = current_setting('t.co')::uuid), true);
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(format('select public.consult_close(%L, 1)', current_setting('t.x')), 'P0001', 'forbidden', '중지된 업체는 종료할 수 없다');
select tests.as_service();
update public.tenants set status = current_setting('t.co_status') where id = current_setting('t.co')::uuid;

select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(format('select public.consult_close(%L, 1)', current_setting('t.x')), '영업팀은 본인 상담을 종료한다');   -- X: v1 -> v2
select tests.as_service();
select is((select status from public.consults where id = current_setting('t.x')::uuid), 'closed', '종료됨');
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(format('select public.consult_close(%L, 1)', current_setting('t.x')), 'P0001', 'conflict', '오래된 version');
select throws_ok(format('select public.consult_close(%L, 2)', current_setting('t.x')), 'P0001', 'conflict', '이미 종료된 상담은 다시 종료할 수 없다');
select throws_ok(format('select public.consult_close(%L, null::integer)', current_setting('t.x')), 'P0001', 'conflict', 'version이 null이면 거부(종료)');
select tests.as_user(current_setting('t.st')::uuid);
select throws_ok(format('select public.consult_close(%L, 1)', current_setting('t.s')), 'P0001', 'forbidden', 'end_consult 없는 영업팀은 본인 상담도 종료 못 한다');
select tests.as_user(current_setting('t.c2')::uuid);
select throws_ok(format('select public.consult_close(%L, 2)', current_setting('t.x')), 'P0001', 'not_found', '안 보이는 상담');
select tests.as_user(current_setting('t.other_owner')::uuid);
select throws_ok(format('select public.consult_close(%L, 2)', current_setting('t.x')), 'P0001', 'not_found', '다른 업체 사장에게는 없는 상담');

select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(format('select public.consult_reopen(%L, 2)', current_setting('t.x')), '재개');   -- X: v2 -> v3
select tests.as_service();
select is((select status from public.consults where id = current_setting('t.x')::uuid), 'open', '서명본 없으면 open으로');
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(format('select public.consult_reopen(%L, 3)', current_setting('t.x')), 'P0001', 'conflict', '열린 상담은 재개할 수 없다');

-- Z: 종료 후 재개하면 서명 상태로 돌아간다
select lives_ok(format('select public.consult_close(%L, 2)', current_setting('t.z')), '서명 상담도 종료한다');   -- Z: v2 -> v3
select lives_ok(format('select public.consult_reopen(%L, 3)', current_setting('t.z')), '서명 상담을 재개한다');   -- Z: v3 -> v4
select tests.as_service();
select is((select status from public.consults where id = current_setting('t.z')::uuid), 'signed', '서명본이 있으면 signed로');
select is((select signed_quote_id from public.consults where id = current_setting('t.z')::uuid), current_setting('t.qz')::uuid, '서명 연결은 그대로');

-- 감사 기록: 성공한 종료 2회(X, Z)와 재개 2회(X, Z)
select tests.as_user(current_setting('t.owner')::uuid);
select is((select count(*) from public.audit_log where action in ('consult.close', 'consult.reopen')), 4::bigint, '감사 기록: 성공한 종료·재개 4건');

-- 3. 삭제
-- 영업팀 사장은 서명 없는 상담(X)을 지운다. 권한이 있어도 version이 맞아야 한다.
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(format('select public.consult_delete(%L, 0)', current_setting('t.s')), 'P0001', 'conflict', '오래된 version으로 삭제 거부');
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(format('select public.consult_delete(%L, 3)', current_setting('t.x')), 'delete 권한으로 서명 없는 상담 삭제');   -- X: v3 -> deleted
select tests.as_service();
select is((select actor from public.audit_log where action = 'consult.delete' and entity_id = current_setting('t.x')), current_setting('t.c1')::uuid, '삭제 감사 기록의 actor는 삭제한 사용자');
select tests.as_user(current_setting('t.c1')::uuid);
select is((select count(*) from public.consults where id = current_setting('t.x')::uuid), 0::bigint, '삭제한 상담은 안 보인다');
select is((select count(*) from public.quotes where consult_id = current_setting('t.x')::uuid), 0::bigint, '그 견적안도 안 보인다');
select throws_ok(format('select public.consult_close(%L, 3)', current_setting('t.x')), 'P0001', 'not_found', '삭제한 상담은 종료할 수 없다');
select throws_ok(format('select public.consult_delete(%L, 4)', current_setting('t.z')), 'P0001', 'forbidden', '서명 확정 상담은 delete_signed가 필요하다');
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok(format('select public.consult_delete(%L, 4)', current_setting('t.z')), '사장은 서명 확정 상담을 지운다');   -- Z: v4 -> deleted
select tests.as_service();
select is((select count(*) from public.quote_signatures where quote_id = current_setting('t.qz')::uuid), 1::bigint, '서명본 행은 남는다');
select tests.as_user(current_setting('t.c1')::uuid);
select is((select count(*) from public.consults where id = current_setting('t.z')::uuid), 0::bigint, '서명 확정 상담도 지우면 안 보인다');

-- 4. 구성원 제거(Review Focus 1): c3가 담당인 상담 W를 서명받고 종료한 뒤 c3를 제거한다
select tests.as_service();
insert into public.consults (tenant_id, customer_name, created_by, assignee_id)
values (current_setting('t.co')::uuid, '담당W', current_setting('t.c1')::uuid, current_setting('t.c3')::uuid);
select set_config('t.w', (select id::text from public.consults where customer_name = '담당W'), true);
insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.w')::uuid, current_setting('t.pv')::uuid,
        '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.c1')::uuid);
select set_config('t.qw', (select id::text from public.quotes where consult_id = current_setting('t.w')::uuid), true);
select set_config('t.sc3', pg_temp.sign(current_setting('t.c3')::uuid, current_setting('t.qw')::uuid, 1)::text, true);   -- W: v1 -> v2
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok(format('select public.consult_close(%L, 2)', current_setting('t.w')), '서명된 담당 상담을 종료한다');   -- W: v2 -> v3
select lives_ok(format('select public.member_remove(%L)', current_setting('t.c3')), '서명자·종료 상담 담당자도 제거된다');
select tests.as_service();
select is((select assignee_id from public.consults where id = current_setting('t.w')::uuid), null, '담당자가 비워진다');
select is((select signed_by from public.quote_signatures where id = current_setting('t.sc3')::uuid), current_setting('t.c3')::uuid, '서명자 기록은 남는다');

select * from finish();
rollback;
