-- 구성원 제거 시 대기 초대 만료와 수락 잠금 순서 (0009)
begin;
select no_plan();

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.owner', tests.make_user('rev-owner@rev.test')::text, true);
select set_config('t.x', tests.make_user('rev-x@rev.test')::text, true);
select set_config('t.y', tests.make_user('rev-y@rev.test')::text, true);
select set_config('t.second', tests.make_user('second@rev.test')::text, true);
select set_config('t.bb_owner', tests.make_user('rev-bb-owner@rev.test')::text, true);
select set_config('t.empty_owner', tests.make_user('rev-empty-owner@rev.test')::text, true);
select set_config('t.empty_staff', tests.make_user('rev-empty-staff@rev.test')::text, true);
insert into public.tenants (name, slug) values
  ('철회 업체', 'rev-co'), ('철회 BB 업체', 'rev-bb'), ('철회 빈 업체', 'rev-empty');
select set_config('t.co', (select id::text from public.tenants where slug = 'rev-co'), true);
select set_config('t.bb', (select id::text from public.tenants where slug = 'rev-bb'), true);
select set_config('t.empty', (select id::text from public.tenants where slug = 'rev-empty'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.y')::uuid, 'staff'),
  (current_setting('t.bb')::uuid, current_setting('t.bb_owner')::uuid, 'owner'),
  (current_setting('t.empty')::uuid, current_setting('t.empty_owner')::uuid, 'owner'),
  (current_setting('t.empty')::uuid, current_setting('t.empty_staff')::uuid, 'staff');

-- 1. 제거 전: 사장이 초대 네 건과 rev-bb 초대 한 건을 만든다. x는 t2를 수락한다.
select tests.as_user(current_setting('t.owner')::uuid);
select set_config('t.t1', public.invite_create('rev-x@rev.test', 'staff'), true);
select set_config('t.t2', public.invite_create('rev-x@rev.test', 'staff'), true);
select set_config('t.t3', public.invite_create('other@rev.test', 'staff'), true);
select set_config('t.t4', public.invite_create('second@rev.test', 'staff'), true);

select tests.as_user(current_setting('t.bb_owner')::uuid);
select set_config('t.tbb', public.invite_create('rev-bb-pending@rev.test', 'staff'), true);

select tests.as_user(current_setting('t.x')::uuid);
select is(
  public.invite_accept(current_setting('t.t2'))::text,
  current_setting('t.co'),
  '제거 전에는 x가 t2를 수락해 업체에 들어간다'
);

select tests.as_service();
select set_config('t.t2_exp', (select expires_at::text from public.invitations
  where token_hash = encode(extensions.digest(current_setting('t.t2'), 'sha256'), 'hex')), true);

-- 2. 사장이 x를 제거한다
select tests.as_user(current_setting('t.owner')::uuid);
select public.member_remove(current_setting('t.x')::uuid);

-- 3. 제거 뒤: 같은 업체의 남은 초대는 모두 수락할 수 없다
select tests.as_user(current_setting('t.x')::uuid);
select throws_ok(
  $$select public.invite_accept(current_setting('t.t1'))$$,
  'P0001', 'invalid invite', '제거 전 만든 초대 t1로는 다시 들어올 수 없다'
);

-- x가 이메일을 other@rev.test로 바꿔도 제거 전 초대 t3는 만료되어 수락되지 않는다
select tests.as_service();
update auth.users set email = 'other@rev.test' where id = current_setting('t.x')::uuid;
select tests.as_user(current_setting('t.x')::uuid);
select throws_ok(
  $$select public.invite_accept(current_setting('t.t3'))$$,
  'P0001', 'invalid invite', '이메일을 바꿔도 제거 전 초대 t3는 invalid invite'
);

-- 제거 전에 second@rev.test로 만든 t4는 이메일이 맞는 계정이 수락해도 만료되어 invalid invite
-- (이메일 검사가 아니라 만료 트리거가 거부하는지 보려고 계정 이메일을 초대와 같게 둔다)
select tests.as_user(current_setting('t.second')::uuid);
select throws_ok(
  $$select public.invite_accept(current_setting('t.t4'))$$,
  'P0001', 'invalid invite', '제거 전 초대 t4는 이메일이 맞아도 만료되어 invalid invite'
);

-- 4. 제거 뒤 사장이 x에게 새로 만든 초대는 정상이다
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok(
  $$select public.invite_create('rev-x@rev.test', 'staff')$$,
  '제거 뒤 같은 사람에게 새 초대를 만들 수 있다'
);

-- 5. 범위: 다른 업체의 대기 초대는 그대로, 수락된 초대의 만료 시각도 그대로
select tests.as_service();
select ok(
  (select expires_at > now() from public.invitations
    where token_hash = encode(extensions.digest(current_setting('t.tbb'), 'sha256'), 'hex')),
  'rev-bb의 대기 초대는 여전히 유효하다'
);
select is(
  (select expires_at::text from public.invitations
    where token_hash = encode(extensions.digest(current_setting('t.t2'), 'sha256'), 'hex')),
  current_setting('t.t2_exp'),
  '수락된 초대(t2)의 expires_at은 제거 전 값 그대로다'
);

-- 6. 감사: 만료 건수가 0보다 크면 invite.expire_all 한 건, count는 만료된 건수(t1, t3, t4)
select is(
  (select count(*) from public.audit_log
    where tenant_id = current_setting('t.co')::uuid and action = 'invite.expire_all'),
  1::bigint,
  'rev-co에는 invite.expire_all 감사 행이 한 건 남는다'
);
select is(
  (select (detail->>'count')::int from public.audit_log
    where tenant_id = current_setting('t.co')::uuid and action = 'invite.expire_all'),
  3,
  'invite.expire_all의 count는 만료된 대기 초대 수(3)다'
);

-- 6-b. 만료할 대기 초대가 없으면 감사 기록을 남기지 않는다(count 0은 기록 없음)
select tests.as_service();
select set_config('t.empty_audit_before', (
  select count(*)::text from public.audit_log
  where tenant_id = current_setting('t.empty')::uuid and action = 'invite.expire_all'
), true);
select tests.as_user(current_setting('t.empty_owner')::uuid);
select lives_ok(
  $$select public.member_remove(current_setting('t.empty_staff')::uuid)$$,
  '대기 초대가 없는 업체에서도 구성원 제거는 성공한다'
);
select tests.as_service();
select is(
  (select count(*) from public.memberships where user_id = current_setting('t.empty_staff')::uuid),
  0::bigint,
  '제거 대상이 실제로 멤버십에서 빠졌다(시험이 빈 검사가 아님)'
);
select is(
  (select count(*)::text from public.audit_log
    where tenant_id = current_setting('t.empty')::uuid and action = 'invite.expire_all'),
  current_setting('t.empty_audit_before'),
  '만료 건수 0이면 invite.expire_all 감사 기록이 늘지 않는다'
);

-- 7. 연쇄 삭제: 직원 계정을 지우면 auth.users -> memberships 연쇄 삭제도 같은 만료 규칙을 탄다
select tests.as_user(current_setting('t.owner')::uuid);
select public.invite_create('cascade@rev.test', 'staff');

select tests.as_service();
delete from auth.users where id = current_setting('t.y')::uuid;
select is(
  (select count(*) from public.invitations
    where tenant_id = current_setting('t.co')::uuid and accepted_at is null and expires_at > now()),
  0::bigint,
  '직원 계정 연쇄 삭제 뒤 업체의 대기 초대는 0건이다'
);

select * from finish();
rollback;
