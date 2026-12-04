begin;
select no_plan();

-- 0. 시험 데이터: 사장 두 명과 직원 한 명 (세션 postgres 역할)
select set_config('t.o1', tests.make_user('lo-o1@lo.test')::text, true);
select set_config('t.o2', tests.make_user('lo-o2@lo.test')::text, true);
select set_config('t.s1', tests.make_user('lo-s1@lo.test')::text, true);
insert into public.tenants (name, slug) values ('LO 업체', 'lo-co');
select set_config('t.lo', (select id::text from public.tenants where slug = 'lo-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.lo')::uuid, current_setting('t.o1')::uuid, 'owner'),
  (current_setting('t.lo')::uuid, current_setting('t.s1')::uuid, 'staff');

-- 1. 마지막 사장의 계정 삭제(auth.users -> memberships 연쇄 삭제)는 거부된다
select throws_ok(
  $$delete from auth.users where id = current_setting('t.o1')::uuid$$,
  'P0001', 'last owner', '마지막 사장의 계정 삭제는 연쇄 삭제까지 거부된다'
);
select is(
  (select count(*) from public.memberships where user_id = current_setting('t.o1')::uuid),
  1::bigint,
  '거부 뒤 마지막 사장의 멤버십은 그대로 남는다'
);

-- 2. 마지막 사장의 memberships 직접 삭제도 거부된다
select throws_ok(
  $$delete from public.memberships where user_id = current_setting('t.o1')::uuid$$,
  'P0001', 'last owner', '마지막 사장의 멤버십 직접 삭제는 거부된다'
);

-- 3. 사장이 둘이면 member_remove로 한 명 제거는 된다
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.lo')::uuid, current_setting('t.o2')::uuid, 'owner');
select tests.as_user(current_setting('t.o1')::uuid);
select lives_ok(
  $$select public.member_remove(current_setting('t.o2')::uuid)$$,
  '사장이 둘이면 member_remove로 다른 사장을 제거할 수 있다'
);
select tests.as_service();
select is(
  (select count(*) from public.memberships where user_id = current_setting('t.o2')::uuid),
  0::bigint,
  '제거된 사장의 멤버십은 사라진다'
);

-- 4. 직원 계정 삭제는 그대로 된다
select lives_ok(
  $$delete from auth.users where id = current_setting('t.s1')::uuid$$,
  '사장이 아닌 구성원의 계정 삭제는 된다'
);
select is(
  (select count(*) from public.memberships where user_id = current_setting('t.s1')::uuid),
  0::bigint,
  '직원 계정 삭제 뒤 멤버십이 사라진다'
);

select * from finish();
rollback;
