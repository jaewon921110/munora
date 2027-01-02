-- 일정 알림 기기 등록과 (일정, 기기) 대기열 (0053, 0054)
begin;
select no_plan();
set local client_min_messages = warning;

select set_config('t.owner', tests.make_user('pu-owner@pu.test')::text, true);
select set_config('t.crew', tests.make_user('pu-crew@pu.test')::text, true);
select set_config('t.late', tests.make_user('pu-late@pu.test')::text, true);
select set_config('t.other', tests.make_user('pu-other@pu.test')::text, true);
insert into public.tenants (name, slug) values ('알림 업체', 'pu-co'), ('남의 업체', 'pu-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'pu-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.crew')::uuid, 'staff'),
  (current_setting('t.co')::uuid, current_setting('t.late')::uuid, 'staff'),
  ((select id from public.tenants where slug = 'pu-other'), current_setting('t.other')::uuid, 'owner');
select set_config('t.c', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid)::text, true);

-- 기기 등록은 살아 있는 로그인 세션에 묶인다. 실제 요청처럼 세션 번호가 있는 토큰으로 부른다
create function pg_temp.login(p_user uuid) returns uuid language plpgsql as $$
declare v uuid := gen_random_uuid();
begin
  reset role;
  insert into auth.sessions (id, user_id, created_at) values (v, p_user, now());
  perform tests.as_user(p_user);
  perform set_config('request.jwt.claims', (current_setting('request.jwt.claims')::jsonb || jsonb_build_object('session_id', v))::text, true);
  return v;
end $$;
grant execute on function pg_temp.login(uuid) to authenticated, service_role;

select pg_temp.login(current_setting('t.crew')::uuid);
select lives_ok($$ select public.push_token_save('tok-crew') $$, '자기 기기를 넣는다');
select throws_ok($$ select public.push_claim(null) $$, '42501', null, '대기열은 알림 서버만 읽는다');
select throws_ok($$ select public.push_done(gen_random_uuid(), 1, 'sent') $$, '42501', null, '보낸 결과도 알림 서버만');
select set_config('t.late_sid', pg_temp.login(current_setting('t.late')::uuid)::text, true);
select public.push_token_save('tok-late');
select public.push_token_drop('tok-crew');
select pg_temp.login(current_setting('t.late')::uuid);
select public.push_token_drop('tok-late');
select pg_temp.login(current_setting('t.other')::uuid);
select public.push_token_save('tok-other');
select pg_temp.login(current_setting('t.owner')::uuid);
select public.push_token_save('tok-owner');
reset role;
select is((select array_agg(token order by token) from private.push_tokens),
  array['tok-crew', 'tok-late', 'tok-other', 'tok-owner'], '남의 것이나 다른 세션에서 등록한 것은 못 지운다');

-- 대기열 보기(시험 전용)
create function pg_temp.queued() returns text[] language sql security definer as $$
  select coalesce(array_agg(token order by token), '{}') from private.push_queue;
$$;
grant execute on function pg_temp.queued() to authenticated, service_role;

select pg_temp.login(current_setting('t.owner')::uuid);
select set_config('t.s', public.schedule_save(null, null, current_setting('t.c')::uuid, 'install', '2027-03-02', '14:00', '비밀 메모',
  array[current_setting('t.crew')::uuid, current_setting('t.owner')::uuid])::text, true);
select is(pg_temp.queued(), array['tok-crew'], '담당자의 기기마다 한 건, 고친 사람은 뺀다');

reset role;
delete from private.push_queue;
select pg_temp.login(current_setting('t.owner')::uuid);
select public.schedule_save(current_setting('t.s')::uuid, 1, current_setting('t.c')::uuid, 'install', '2027-03-02', '14:00', '비밀 메모',
  array[current_setting('t.crew')::uuid, current_setting('t.late')::uuid]);
select is(pg_temp.queued(), array['tok-late'], '내용이 같으면 새로 배정된 사람과 빠진 사람에게만');

reset role;
delete from private.push_queue;
select pg_temp.login(current_setting('t.owner')::uuid);
select public.schedule_save(current_setting('t.s')::uuid, 2, current_setting('t.c')::uuid, 'install', '2027-03-03', '14:00', '비밀 메모',
  array[current_setting('t.late')::uuid]);
select is(pg_temp.queued(), array['tok-crew', 'tok-late'], '내용이 바뀌면 담당 모두와 빠진 사람');

-- 앱 호출은 다른 업체의 버릴 행(지운 상담, 다섯 번 실패)을 건드리지 않는다
reset role;
update public.consults set deleted_at = now() where id = current_setting('t.c')::uuid;
update private.push_queue set attempts = 5 where token = 'tok-crew';
select tests.as_service();
select public.push_claim(current_setting('t.other')::uuid);
reset role;
select is((select count(*)::int from private.push_queue), 2, '다른 업체의 호출은 이 업체의 대기 행을 버리지 않는다');
update public.consults set deleted_at = null where id = current_setting('t.c')::uuid;
update private.push_queue set attempts = 0;

-- 하나씩 가져간다
select tests.as_service();
select is(public.push_claim(current_setting('t.other')::uuid), null, '앱 호출은 자기 업체 것만 가져간다');
select set_config('t.a', public.push_claim(current_setting('t.owner')::uuid)::text, true);
select set_config('t.b', public.push_claim(null)::text, true);
select isnt(current_setting('t.a')::jsonb ->> 'token', current_setting('t.b')::jsonb ->> 'token', '가져간 것은 다시 주지 않는다');
select is(public.push_claim(null), null, '남은 것이 없다');
select ok(not (current_setting('t.a')::jsonb ?| array['kind', 'onDate', 'memo']), '일정 내용은 돌려주지 않는다');

-- 실패하면 잠시 뒤에 다시, 성공하면 지운다
select public.push_done((current_setting('t.a')::jsonb ->> 'claim')::uuid, (current_setting('t.a')::jsonb ->> 'event')::bigint, 'retry');
select is(public.push_claim(null), null, '바로 다시 보내지 않는다');
reset role;
update private.push_queue set retry_at = now() where claim is null;
select tests.as_service();
select set_config('t.a', public.push_claim(null)::text, true);
select public.push_done((current_setting('t.a')::jsonb ->> 'claim')::uuid, (current_setting('t.a')::jsonb ->> 'event')::bigint, 'sent');
reset role;
select is((select count(*)::int from private.push_queue), 1, '보낸 것은 지운다');

-- 보내는 사이에 새 변경이 오면: 겹쳐 보내지 않고, 옛 결과는 점유만 푼다
delete from private.push_queue;
select pg_temp.login(current_setting('t.owner')::uuid);
select public.schedule_save(current_setting('t.s')::uuid, 3, current_setting('t.c')::uuid, 'install', '2027-03-04', '14:00', '', null);
select tests.as_service();
select set_config('t.a', public.push_claim(null)::text, true);
select pg_temp.login(current_setting('t.owner')::uuid);
select public.schedule_save(current_setting('t.s')::uuid, 4, current_setting('t.c')::uuid, 'install', '2027-03-05', '14:00', '', null);
select tests.as_service();
select is(public.push_claim(null), null, '보내는 중인 기기는 끝날 때까지 주지 않는다');
select public.push_done((current_setting('t.a')::jsonb ->> 'claim')::uuid, (current_setting('t.a')::jsonb ->> 'event')::bigint, 'sent');
select set_config('t.b', public.push_claim(null)::text, true);
select is(current_setting('t.b')::jsonb ->> 'token', 'tok-late', '새 변경은 남아 바로 다시 보낸다');
select ok((current_setting('t.b')::jsonb ->> 'event')::bigint > (current_setting('t.a')::jsonb ->> 'event')::bigint, '새 번호');
select public.push_done((current_setting('t.a')::jsonb ->> 'claim')::uuid, (current_setting('t.b')::jsonb ->> 'event')::bigint, 'gone');
reset role;
select is((select count(*)::int from private.push_tokens where token = 'tok-late'), 1, '점유가 넘어간 뒤의 늦은 결과는 아무것도 안 한다');

-- 로그인 세션이 끝난 기기에는 보내지 않는다
update private.push_queue set claim = null, claimed_until = null;
delete from auth.sessions where user_id = current_setting('t.late')::uuid;
select tests.as_service();
select is(public.push_claim(null), null, '로그아웃한 기기');
reset role;
select is((select count(*)::int from private.push_queue), 0, '대기 행도 버린다');
select tests.as_user(current_setting('t.late')::uuid);
select set_config('request.jwt.claims',
  (current_setting('request.jwt.claims')::jsonb || jsonb_build_object('session_id', current_setting('t.late_sid')))::text, true);
select public.push_token_save('tok-stale');
reset role;
select is((select count(*)::int from private.push_tokens where token = 'tok-stale'), 0, '끝난 세션에서 늦게 닿은 등록은 받지 않는다');

-- 취소는 담당에게 알리고, 다섯 번 실패하면 버리고 기록한다
select pg_temp.login(current_setting('t.late')::uuid);
select public.push_token_save('tok-late');
select pg_temp.login(current_setting('t.owner')::uuid);
select public.schedule_cancel(current_setting('t.s')::uuid, 5);
select is(pg_temp.queued(), array['tok-late'], '취소 알림');
reset role;
update private.push_queue set attempts = 5;
select tests.as_service();
select is(public.push_claim(null), null, '다섯 번 실패한 것은 보내지 않는다');
reset role;
select is((select count(*)::int from private.client_errors where route = 'push-schedule'), 1, '버린 것을 오류 기록에 남긴다');

-- 상담을 지우면 보내지 않는다. FCM이 없다고 한 기기는 지운다
select private.push_note(current_setting('t.co')::uuid, current_setting('t.s')::uuid, array[current_setting('t.late')::uuid]);
update public.consults set deleted_at = now() where id = current_setting('t.c')::uuid;
select tests.as_service();
select is(public.push_claim(null), null, '지운 상담의 알림');
reset role;
update public.consults set deleted_at = null where id = current_setting('t.c')::uuid;
select private.push_note(current_setting('t.co')::uuid, current_setting('t.s')::uuid, array[current_setting('t.crew')::uuid]);
select tests.as_service();
select set_config('t.a', public.push_claim(null)::text, true);
select public.push_done((current_setting('t.a')::jsonb ->> 'claim')::uuid, (current_setting('t.a')::jsonb ->> 'event')::bigint, 'gone');
reset role;
select is((select count(*)::int from private.push_tokens where token = 'tok-crew'), 0, '없는 기기는 지운다');

-- 보내는 사이에 같은 기기가 새 세션으로 다시 등록하면, 앞 등록의 늦은 '없는 기기'는 새 등록을 지우지 않는다
select pg_temp.login(current_setting('t.owner')::uuid);
reset role;
select private.push_note(current_setting('t.co')::uuid, current_setting('t.s')::uuid, array[current_setting('t.late')::uuid]);
select tests.as_service();
select set_config('t.a', public.push_claim(null)::text, true);
select pg_temp.login(current_setting('t.late')::uuid);
select public.push_token_save('tok-late');
select tests.as_service();
select public.push_done((current_setting('t.a')::jsonb ->> 'claim')::uuid, (current_setting('t.a')::jsonb ->> 'event')::bigint, 'gone');
reset role;
select is((select count(*)::int from private.push_tokens where token = 'tok-late'), 1, '새 등록은 남는다');
select is((select count(*)::int from private.push_queue where token = 'tok-late' and claim is null), 1, '알림은 새 등록으로 다시 보낸다');

select lives_ok($$ select private.push_tick() $$, '비밀 값이 없으면 예약 작업은 아무것도 하지 않는다');
select is((select count(*)::int from cron.job where jobname = 'push-schedule'), 1, '5분마다 발송 함수를 부른다');

select * from finish();
rollback;
