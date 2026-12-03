begin;
select plan(8);

-- 1. 기본 스키마와 시험 도우미 존재
select has_table('auth', 'users', 'auth.users 테이블이 있다');
select ok(tests.make_user('smoke@example.com') is not null, '시험용 사용자를 만들 수 있다');

-- 2. authenticated 역할로 전환하고 JWT sub가 설정되는지 확인
select set_config('smoke.uid', tests.make_user('smoke-user@example.com')::text, true);
select tests.as_user(current_setting('smoke.uid')::uuid);
select is(current_user::text, 'authenticated', 'as_user 후 역할이 authenticated다');
select is(auth.uid(), current_setting('smoke.uid')::uuid, 'as_user 후 auth.uid()가 사용자 id와 같다');

-- 3. authenticated 상태에서도 도우미를 호출할 수 있다
select ok(tests.make_user('smoke-2@example.com') is not null, 'authenticated 상태에서 make_user 호출 가능');

-- 4. anon으로 전환했다가 다시 사용자로 돌아올 수 있다
select tests.as_anon();
select is(current_user::text, 'anon', 'as_anon 후 역할이 anon이다');
select ok(tests.make_user('smoke-3@example.com') is not null, 'anon 상태에서 make_user 호출 가능');
select tests.as_user(current_setting('smoke.uid')::uuid);

-- 5. service 복귀
select tests.as_service();
select is(current_user::text, session_user::text, 'as_service 후 원래 역할로 되돌아간다');

select * from finish();
rollback;
