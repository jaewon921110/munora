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

-- 8. 초대 취소(invite_revoke)와 구성원 목록(member_list) (0009)
-- 8-0. 시험 데이터 (세션 postgres 역할). 생성 시각을 달리해 목록 순서를 검사할 수 있게 한다.
select set_config('t.rv_owner', tests.make_user('rv-owner@rev.test')::text, true);
select set_config('t.rv_admin', tests.make_user('rv-admin@rev.test')::text, true);
select set_config('t.rv_sales', tests.make_user('rv-sales@rev.test')::text, true);
select set_config('t.rv_build', tests.make_user('rv-build@rev.test')::text, true);
select set_config('t.rv_susp_owner', tests.make_user('rv-susp-owner@rev.test')::text, true);
select set_config('t.rv_target', tests.make_user('rv-target@rev.test')::text, true);
select set_config('t.rv_acc', tests.make_user('rv-acc@rev.test')::text, true);
select set_config('t.rv_late', tests.make_user('rv-late@rev.test')::text, true);
select set_config('t.rv_nomem', tests.make_user('rv-nomem@rev.test')::text, true);
insert into public.tenants (name, slug) values ('RV 업체', 'rev-rv'), ('RV 중지 업체', 'rev-rvsus');
select set_config('t.rv', (select id::text from public.tenants where slug = 'rev-rv'), true);
select set_config('t.rvsus', (select id::text from public.tenants where slug = 'rev-rvsus'), true);
insert into public.memberships (tenant_id, user_id, role, perms, created_at) values
  (current_setting('t.rv')::uuid, current_setting('t.rv_owner')::uuid, 'owner', '{}', '2026-01-03'),
  (current_setting('t.rv')::uuid, current_setting('t.rv_admin')::uuid, 'admin', '{}', '2026-01-01'),
  (current_setting('t.rv')::uuid, current_setting('t.rv_sales')::uuid, 'staff', '{"members": true}', '2026-01-02'),
  (current_setting('t.rv')::uuid, current_setting('t.rv_build')::uuid, 'staff', '{}', '2026-01-04'),
  (current_setting('t.rvsus')::uuid, current_setting('t.rv_susp_owner')::uuid, 'owner', '{}', '2026-01-01'),
  -- admin이지만 members 덮어쓰기가 false: 역할 검사는 통과하고 members 관문에서만 막혀야 한다
  (current_setting('t.rv')::uuid, current_setting('t.rv_nomem')::uuid, 'admin', '{"members": false}', '2026-01-05');

-- 8-1. 구성원 목록: 사장은 자기 업체 4명을 생성 순서로 받는다(이메일 일치, 다른 업체 사용자 없음)
select tests.as_user(current_setting('t.rv_owner')::uuid);
select is(
  array_to_string(array(select l.role || ':' || l.email from public.member_list() l), ','),
  'admin:rv-admin@rev.test,staff:rv-sales@rev.test,owner:rv-owner@rev.test,staff:rv-build@rev.test,admin:rv-nomem@rev.test',
  '사장의 member_list()는 자기 업체 5명을 created_at 순으로 이메일과 함께 준다'
);
select tests.as_user(current_setting('t.rv_sales')::uuid);
select lives_ok(
  $$select * from public.member_list()$$,
  'members 권한을 준 영업팀도 member_list()를 쓸 수 있다'
);
select tests.as_user(current_setting('t.rv_build')::uuid);
select throws_ok(
  $$select * from public.member_list()$$,
  'P0001', 'forbidden', 'members 없는 시공팀의 member_list()는 forbidden'
);

-- 8-2. 시험용 초대 만들기: 사장이 만들고, 다른 업체(rev-bb)의 초대는 bb 사장이 만든다
select tests.as_user(current_setting('t.rv_owner')::uuid);
select set_config('t.rv_tok_staff', public.invite_create('rv-target@rev.test', 'staff'), true);
select set_config('t.rv_tok_owner', public.invite_create('rv-target2@rev.test', 'owner'), true);
select set_config('t.rv_tok_cancel', public.invite_create('rv-cancel@rev.test', 'staff'), true);
select set_config('t.rv_tok_acc', public.invite_create('rv-acc@rev.test', 'staff'), true);
select tests.as_user(current_setting('t.bb_owner')::uuid);
select set_config('t.rv_tok_other', public.invite_create('rv-other@rev.test', 'staff'), true);
select tests.as_user(current_setting('t.rv_susp_owner')::uuid);
select set_config('t.rv_tok_susp', public.invite_create('rv-susp-inv@rev.test', 'staff'), true);

select tests.as_service();
select set_config('t.rv_id_staff', (select id::text from public.invitations
  where token_hash = encode(extensions.digest(current_setting('t.rv_tok_staff'), 'sha256'), 'hex')), true);
select set_config('t.rv_id_owner', (select id::text from public.invitations
  where token_hash = encode(extensions.digest(current_setting('t.rv_tok_owner'), 'sha256'), 'hex')), true);
select set_config('t.rv_id_cancel', (select id::text from public.invitations
  where token_hash = encode(extensions.digest(current_setting('t.rv_tok_cancel'), 'sha256'), 'hex')), true);
select set_config('t.rv_id_acc', (select id::text from public.invitations
  where token_hash = encode(extensions.digest(current_setting('t.rv_tok_acc'), 'sha256'), 'hex')), true);
select set_config('t.rv_id_other', (select id::text from public.invitations
  where token_hash = encode(extensions.digest(current_setting('t.rv_tok_other'), 'sha256'), 'hex')), true);
select set_config('t.rv_id_susp', (select id::text from public.invitations
  where token_hash = encode(extensions.digest(current_setting('t.rv_tok_susp'), 'sha256'), 'hex')), true);

-- 8-3. 권한: 관리자는 staff 초대를 취소할 수 있고, 그 토큰은 수락되지 않는다
select tests.as_user(current_setting('t.rv_admin')::uuid);
select lives_ok(
  $$select public.invite_revoke(current_setting('t.rv_id_staff')::uuid)$$,
  '관리자가 staff 초대를 취소한다'
);
select tests.as_user(current_setting('t.rv_target')::uuid);
select throws_ok(
  $$select public.invite_accept(current_setting('t.rv_tok_staff'))$$,
  'P0001', 'invalid invite', '취소한 초대 토큰은 수락할 수 없다'
);
select tests.as_service();
select is(
  (select count(*) from public.audit_log
    where tenant_id = current_setting('t.rv')::uuid and action = 'invite.revoke'
      and entity_id = current_setting('t.rv_id_staff')),
  1::bigint,
  '초대 취소는 invite.revoke 감사 기록을 한 건 남긴다'
);
select is(
  (select detail->>'email' || '/' || (detail->>'role') from public.audit_log
    where tenant_id = current_setting('t.rv')::uuid and action = 'invite.revoke'
      and entity_id = current_setting('t.rv_id_staff')),
  'rv-target@rev.test/staff',
  'invite.revoke 감사 detail은 email과 role을 담는다'
);

-- 8-4. 권한: 관리자는 owner 초대를 취소할 수 없고, 영업팀(members만)은 어떤 초대도 취소할 수 없다
select tests.as_user(current_setting('t.rv_admin')::uuid);
select throws_ok(
  $$select public.invite_revoke(current_setting('t.rv_id_owner')::uuid)$$,
  'P0001', 'forbidden', '관리자는 owner 초대를 취소할 수 없다'
);
select tests.as_user(current_setting('t.rv_sales')::uuid);
select throws_ok(
  $$select public.invite_revoke(current_setting('t.rv_id_cancel')::uuid)$$,
  'P0001', 'forbidden', 'members 권한만 가진 영업팀은 초대를 취소할 수 없다'
);

-- 역할 검사는 통과하고(admin은 staff을 덮을 수 있다) members 덮어쓰기만 false인 관리자
-- 관문(require_members)에서만 막혀야 한다. 관문을 빼면 이 취소가 성공해 시험이 실패한다.
select tests.as_user(current_setting('t.rv_nomem')::uuid);
select throws_ok(
  $$select public.invite_revoke(current_setting('t.rv_id_cancel')::uuid)$$,
  'P0001', 'forbidden', 'members를 끈 관리자는 역할이 되어도 초대를 취소할 수 없다'
);
select throws_ok(
  $$select * from public.member_list()$$,
  'P0001', 'forbidden', 'members를 끈 관리자는 member_list()도 forbidden'
);

-- 8-5. 무효 id: 다른 업체의 초대, 이미 취소한 초대, 수락된 초대는 모두 invalid invite
select tests.as_user(current_setting('t.rv_admin')::uuid);
select throws_ok(
  $$select public.invite_revoke(current_setting('t.rv_id_other')::uuid)$$,
  'P0001', 'invalid invite', '다른 업체의 초대 id는 invalid invite'
);

select tests.as_user(current_setting('t.rv_owner')::uuid);
select lives_ok(
  $$select public.invite_revoke(current_setting('t.rv_id_cancel')::uuid)$$,
  '사장이 대기 초대를 취소한다'
);
select throws_ok(
  $$select public.invite_revoke(current_setting('t.rv_id_cancel')::uuid)$$,
  'P0001', 'invalid invite', '이미 취소한 초대 id는 invalid invite'
);

select tests.as_user(current_setting('t.rv_acc')::uuid);
select is(
  public.invite_accept(current_setting('t.rv_tok_acc'))::text,
  current_setting('t.rv'),
  '수락 준비: rv-acc가 초대를 수락한다'
);
select tests.as_user(current_setting('t.rv_owner')::uuid);
select throws_ok(
  $$select public.invite_revoke(current_setting('t.rv_id_acc')::uuid)$$,
  'P0001', 'invalid invite', '수락된 초대 id는 invalid invite'
);

-- 8-5b. 잠금 대기 뒤 만료 검사: 수락 트랜잭션의 now()는 트랜잭션 시작 시각이라 취소 시각보다 앞선다.
-- 초대의 expires_at을 이 트랜잭션의 clock_timestamp()로 두면(now()보다 나중, 이미 지난 시각),
-- 수락은 수락 시점의 clock_timestamp()로 보고 거부해야 한다.
select tests.as_user(current_setting('t.rv_owner')::uuid);
select set_config('t.rv_tok_late', public.invite_create('rv-late@rev.test', 'staff'), true);
select tests.as_service();
select set_config('t.rv_id_late', (select id::text from public.invitations
  where token_hash = encode(extensions.digest(current_setting('t.rv_tok_late'), 'sha256'), 'hex')), true);
update public.invitations set expires_at = clock_timestamp()
  where id = current_setting('t.rv_id_late')::uuid;
select tests.as_user(current_setting('t.rv_late')::uuid);
select throws_ok(
  $$select public.invite_accept(current_setting('t.rv_tok_late'))$$,
  'P0001', 'invalid invite', '만료 시각이 이미 지난(잠금 뒤 검사) 초대는 수락할 수 없다'
);

-- 8-5c. 잠금 대기 뒤 만료 검사(취소): 구성원 제거가 대기 초대를 만료시킨 뒤 취소가 들어오면 invalid invite.
-- 취소 트랜잭션의 now()는 트랜잭션 시작 시각이라 제거가 찍은 만료 시각보다 앞선다.
-- 그래서 now()로 비교하면 취소가 성공하고 잘못된 감사 기록이 남는다. clock_timestamp()로 비교해야 거부된다.
select tests.as_user(current_setting('t.rv_owner')::uuid);
select set_config('t.rv_tok_race', public.invite_create('rv-race@rev.test', 'staff'), true);
select tests.as_service();
select set_config('t.rv_id_race', (select id::text from public.invitations
  where token_hash = encode(extensions.digest(current_setting('t.rv_tok_race'), 'sha256'), 'hex')), true);
update public.invitations set expires_at = clock_timestamp()
  where id = current_setting('t.rv_id_race')::uuid;
select tests.as_user(current_setting('t.rv_admin')::uuid);
select throws_ok(
  $$select public.invite_revoke(current_setting('t.rv_id_race')::uuid)$$,
  'P0001', 'invalid invite', '방금 만료된(제거가 만료시킨) 초대는 취소할 수 없다'
);
select tests.as_service();
select is(
  (select count(*) from public.audit_log
    where tenant_id = current_setting('t.rv')::uuid and action = 'invite.revoke'
      and entity_id = current_setting('t.rv_id_race')),
  0::bigint,
  '거부된 취소는 invite.revoke 감사 기록을 남기지 않는다'
);

-- 8-6. 중지 업체: 사장은 취소할 수 없고(forbidden), 목록은 볼 수 있다(lives_ok)
select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.rvsus')::uuid;
select tests.as_user(current_setting('t.rv_susp_owner')::uuid);
select throws_ok(
  $$select public.invite_revoke(current_setting('t.rv_id_susp')::uuid)$$,
  'P0001', 'forbidden', '중지 업체의 사장은 초대를 취소할 수 없다'
);
select lives_ok(
  $$select * from public.member_list()$$,
  '중지 업체 사장의 member_list()는 된다'
);

-- 8-7. 비로그인: 두 RPC 모두 실행 권한이 없다
select tests.as_anon();
select throws_ok(
  $$select public.invite_revoke(gen_random_uuid())$$,
  '42501', null, '익명은 invite_revoke를 실행할 수 없다'
);
select throws_ok(
  $$select * from public.member_list()$$,
  '42501', null, '익명은 member_list를 실행할 수 없다'
);
select ok(not has_function_privilege('anon', 'public.invite_revoke(uuid)', 'EXECUTE'), 'anon은 invite_revoke 실행 권한이 없다');
select ok(has_function_privilege('authenticated', 'public.invite_revoke(uuid)', 'EXECUTE'), 'authenticated는 invite_revoke 실행 권한이 있다');
select ok(not has_function_privilege('anon', 'public.member_list()', 'EXECUTE'), 'anon은 member_list 실행 권한이 없다');
select ok(has_function_privilege('authenticated', 'public.member_list()', 'EXECUTE'), 'authenticated는 member_list 실행 권한이 있다');

select * from finish();
rollback;
