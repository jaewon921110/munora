-- 길이·건수 상한과 중지 업체 동결 (0008)
begin;
select no_plan();

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.owner', tests.make_user('lim-owner@lim.test')::text, true);
select set_config('t.staff', tests.make_user('lim-staff@lim.test')::text, true);
insert into public.tenants (name, slug) values ('상한 업체', 'lim-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'lim-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.staff')::uuid, 'staff');

-- 1. 표시 이름은 100자까지
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok(
  $$update public.profiles set display_name = repeat('가', 100) where id = current_setting('t.owner')::uuid$$,
  '표시 이름 100자는 저장된다'
);
select throws_ok(
  $$update public.profiles set display_name = repeat('가', 101) where id = current_setting('t.owner')::uuid$$,
  '23514', null, '표시 이름 101자는 거부'
);

-- 2. 초대 이메일은 254자까지
select throws_ok(
  $$select public.invite_create(repeat('a', 246) || '@lim.test', 'staff')$$,
  '23514', null, '255자 초대 이메일은 거부'
);

-- 3. 대기 중 초대(미수락·미만료)는 업체당 50건까지
select lives_ok(
  $$select public.invite_create('p' || g || '@lim.test', 'staff') from generate_series(1, 49) g$$,
  '대기 초대 49건까지 만든다'
);
select lives_ok(
  $$select public.invite_create(repeat('a', 245) || '@lim.test', 'staff')$$,
  '50번째 초대(254자 이메일)는 만들어진다'
);
select throws_ok(
  $$select public.invite_create('p51@lim.test', 'staff')$$,
  'P0001', 'too many pending invitations', '51번째 대기 초대는 거부'
);

select tests.as_service();
update public.invitations set expires_at = now() - interval '1 second'
  where tenant_id = current_setting('t.co')::uuid and email = 'p1@lim.test';
update public.invitations set accepted_at = now()
  where tenant_id = current_setting('t.co')::uuid and email = 'p2@lim.test';
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok(
  $$select public.invite_create('p51@lim.test', 'staff'), public.invite_create('p52@lim.test', 'staff')$$,
  '만료·수락된 초대는 대기 건수에서 빠진다'
);
select throws_ok(
  $$select public.invite_create('p53@lim.test', 'staff')$$,
  'P0001', 'too many pending invitations', '빠진 만큼만 다시 만들 수 있다'
);

-- 4. 중지된 업체: 구성원·권한 세트 변경(제거 포함)은 모두 거부, 조회는 유지
select set_config('t.set', public.perm_set_save(null, '기존 세트', '{}')::text, true);
select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);

select throws_ok($$select public.member_set_role(current_setting('t.staff')::uuid, 'counselor')$$,
  'P0001', 'forbidden', '중지 업체는 역할을 바꾸지 못한다');
select throws_ok($$select public.member_set_perms(current_setting('t.staff')::uuid, '{}')$$,
  'P0001', 'forbidden', '중지 업체는 권한 덮어쓰기를 바꾸지 못한다');
select throws_ok($$select public.member_set_perm_set(current_setting('t.staff')::uuid, current_setting('t.set')::uuid)$$,
  'P0001', 'forbidden', '중지 업체는 권한 세트를 배정하지 못한다');
select throws_ok($$select public.member_remove(current_setting('t.staff')::uuid)$$,
  'P0001', 'forbidden', '중지 업체는 구성원을 제거하지 못한다');
select throws_ok($$select public.perm_set_save(null, '새 세트', '{}')$$,
  'P0001', 'forbidden', '중지 업체는 권한 세트를 만들지 못한다');
select throws_ok($$select public.perm_set_save(current_setting('t.set')::uuid, '바꾼 이름', '{}')$$,
  'P0001', 'forbidden', '중지 업체는 권한 세트를 고치지 못한다');
select throws_ok($$select public.perm_set_delete(current_setting('t.set')::uuid)$$,
  'P0001', 'forbidden', '중지 업체는 권한 세트를 지우지 못한다');
select is(
  (select count(*) from public.memberships where tenant_id = current_setting('t.co')::uuid),
  2::bigint,
  '중지 업체의 구성원 데이터는 그대로이고 조회된다'
);

select tests.as_service();
update public.tenants set status = 'active' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok($$select public.member_remove(current_setting('t.staff')::uuid)$$,
  '중지를 풀면 다시 제거할 수 있다');

select * from finish();
rollback;
