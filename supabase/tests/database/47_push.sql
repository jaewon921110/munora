-- 일정 알림 토큰과 대상 (0053)
begin;
select no_plan();
set local client_min_messages = warning;

select set_config('t.owner', tests.make_user('pu-owner@pu.test')::text, true);
select set_config('t.crew', tests.make_user('pu-crew@pu.test')::text, true);
select set_config('t.out', tests.make_user('pu-out@pu.test')::text, true);
select set_config('t.other', tests.make_user('pu-other@pu.test')::text, true);
insert into public.tenants (name, slug) values ('알림 업체', 'pu-co'), ('남의 업체', 'pu-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'pu-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.crew')::uuid, 'staff'),
  (current_setting('t.co')::uuid, current_setting('t.out')::uuid, 'staff'),
  ((select id from public.tenants where slug = 'pu-other'), current_setting('t.other')::uuid, 'owner');
select set_config('t.c', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid)::text, true);

select tests.as_user(current_setting('t.crew')::uuid);
select lives_ok($$ select public.push_token_save('tok-crew') $$, '자기 기기를 넣는다');
select throws_ok($$ select public.push_schedule(current_setting('t.crew')::uuid, gen_random_uuid(), '{}') $$, '42501', null, '대상은 알림 서버만 읽는다');
select throws_ok($$ select public.push_token_gone('tok-crew') $$, '42501', null, '남의 토큰 지우기는 알림 서버만');
select tests.as_user(current_setting('t.out')::uuid);
select public.push_token_save('tok-out');
select public.push_token_drop('tok-crew');
select tests.as_user(current_setting('t.other')::uuid);
select public.push_token_save('tok-other');
select tests.as_user(current_setting('t.owner')::uuid);
select public.push_token_save('tok-owner');
select set_config('t.s', public.schedule_save(null, null, current_setting('t.c')::uuid, 'install', '2027-03-02', '14:00', '비밀 메모',
  array[current_setting('t.crew')::uuid, current_setting('t.owner')::uuid])::text, true);

select tests.as_service();
select is(
  public.push_schedule(current_setting('t.owner')::uuid, current_setting('t.s')::uuid,
    array[current_setting('t.out')::uuid, current_setting('t.other')::uuid, current_setting('t.crew')::uuid]),
  '{"kind":"install","onDate":"2027-03-02","atTime":"14:00","cancelled":false,"tokens":["tok-crew"],"removedTokens":["tok-out"]}'::jsonb,
  '담당자(본인 제외)와 빠진 같은 업체 사람만. 남의 업체·메모·고객 정보는 없다. 남이 지우려던 토큰은 남는다');
select throws_ok($$ select public.push_schedule(current_setting('t.crew')::uuid, current_setting('t.s')::uuid, '{}') $$, 'P0001', 'not_found', '상담을 못 고치는 사람은 알림을 못 보낸다');
select throws_ok($$ select public.push_schedule(current_setting('t.other')::uuid, current_setting('t.s')::uuid, '{}') $$, 'P0001', 'not_found', '다른 업체 일정');
select public.push_token_gone('tok-crew');
select is(public.push_schedule(current_setting('t.owner')::uuid, current_setting('t.s')::uuid, '{}') -> 'tokens', '[]'::jsonb, '없는 기기는 지운다');

select ok(has_function_privilege('service_role', 'public.push_schedule(uuid, uuid, uuid[])', 'execute')
  and has_function_privilege('service_role', 'public.push_token_gone(text)', 'execute'), '알림 서버는 부를 수 있다');

select * from finish();
rollback;
