-- 로그인 전 초대 확인 invite_check (0010)
begin;
select no_plan();

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.owner', tests.make_user('chk-owner@chk.test')::text, true);
select set_config('t.sus_owner', tests.make_user('chk-sus-owner@chk.test')::text, true);
select set_config('t.guest', tests.make_user('chk-guest@chk.test')::text, true);
insert into public.tenants (name, slug) values ('확인 업체', 'chk-co'), ('확인 정지 업체', 'chk-sus');
select set_config('t.co', (select id::text from public.tenants where slug = 'chk-co'), true);
select set_config('t.sus', (select id::text from public.tenants where slug = 'chk-sus'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.sus')::uuid, current_setting('t.sus_owner')::uuid, 'owner');

-- 1. 초대 네 건을 만들고, 하나는 수락, 하나는 만료, 하나는 정지 업체 것으로 둔다
select tests.as_user(current_setting('t.owner')::uuid);
select set_config('t.pending', public.invite_create('chk-p@chk.test', 'staff'), true);
select set_config('t.accept', public.invite_create('chk-guest@chk.test', 'staff'), true);
select set_config('t.expire', public.invite_create('chk-e@chk.test', 'staff'), true);
select tests.as_user(current_setting('t.sus_owner')::uuid);
select set_config('t.susinv', public.invite_create('chk-s@chk.test', 'staff'), true);

select tests.as_user(current_setting('t.guest')::uuid);
select public.invite_accept(current_setting('t.accept'));

select tests.as_service();
update public.invitations set expires_at = now() - interval '1 second'
  where token_hash = private.invite_hash(current_setting('t.expire'));
update public.tenants set status = 'suspended' where id = current_setting('t.sus')::uuid;

-- 2. 로그인 전(anon)에 확인한다
select tests.as_anon();
select is(public.invite_check(current_setting('t.pending')), true, '대기 초대는 참');
select is(public.invite_check(current_setting('t.accept')), false, '수락한 초대는 거짓');
select is(public.invite_check(current_setting('t.expire')), false, '만료·취소한 초대는 거짓');
select is(public.invite_check(current_setting('t.susinv')), false, '정지 업체 초대는 거짓');
select is(public.invite_check('없는토큰'), false, '없는 토큰은 거짓');
select is(public.invite_check(''), false, '빈 토큰은 거짓');
select is(public.invite_check(null), false, 'null 토큰은 거짓');
select is(public.invite_check(' ' || current_setting('t.pending')), false, '앞에 공백이 있으면 거짓');
select is(public.invite_check(repeat('a', 10000)), false, '아주 긴 문자열은 거짓');

-- 3. 로그인한 사용자도 부를 수 있다
select tests.as_user(current_setting('t.owner')::uuid);
select is(public.invite_check(current_setting('t.pending')), true, 'authenticated도 확인할 수 있다');

-- 4. 시그니처와 권한
select tests.as_service();
select function_returns('public', 'invite_check', array['text'], 'boolean', 'invite_check는 불리언만 돌려준다');
select ok(has_function_privilege('anon', 'public.invite_check(text)', 'EXECUTE'), 'anon은 invite_check 실행 권한이 있다');
select ok(has_function_privilege('authenticated', 'public.invite_check(text)', 'EXECUTE'), 'authenticated는 invite_check 실행 권한이 있다');

select * from finish();
rollback;
