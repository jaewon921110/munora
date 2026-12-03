begin;
select plan(10);

-- 1. 기본 스키마와 시험 도우미 존재
select has_table('auth', 'users', 'auth.users 테이블이 있다');

-- 사용자 생성은 세션(postgres) 역할에서만 한다
select ok(tests.make_user('smoke@example.com') is not null, '세션 역할에서 시험용 사용자를 만들 수 있다');
select set_config('smoke.uid', tests.make_user('smoke-user@example.com')::text, true);

-- 2. authenticated 전환과 JWT sub 설정
select tests.as_user(current_setting('smoke.uid')::uuid);
select is(current_user::text, 'authenticated', 'as_user 후 역할이 authenticated다');
select is(auth.uid(), current_setting('smoke.uid')::uuid, 'as_user 후 auth.uid()가 사용자 id와 같다');

-- 3. authenticated에서는 make_user를 호출할 수 없다
select throws_ok(
  $$select tests.make_user('smoke-2@example.com')$$,
  '42501',
  null,
  'authenticated 상태에서 make_user는 권한 거부된다'
);

-- 4. anon 전환, anon에서도 make_user는 거부된다
select tests.as_anon();
select is(current_user::text, 'anon', 'as_anon 후 역할이 anon이다');
select throws_ok(
  $$select tests.make_user('smoke-3@example.com')$$,
  '42501',
  null,
  'anon 상태에서 make_user는 권한 거부된다'
);

-- 5. anon에서 사용자 역할로 다시 전환할 수 있다
select tests.as_user(current_setting('smoke.uid')::uuid);
select is(current_user::text, 'authenticated', 'anon에서 as_user로 authenticated 복귀');

-- 6. 세션 역할로 되돌리면 make_user가 다시 동작한다
select tests.as_service();
select is(current_user::text, session_user::text, 'as_service 후 원래 역할로 되돌아간다');
select ok(tests.make_user('smoke-4@example.com') is not null, 'as_service 후 make_user가 다시 동작한다');

select * from finish();
rollback;
