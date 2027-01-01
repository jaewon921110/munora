begin;
select no_plan();

-- 0. 시험 데이터: 사용자는 세션(postgres) 역할에서 먼저 만든다
select set_config('t.owner_aa', tests.make_user('inv-owner-aa@inv.test')::text, true);
select set_config('t.admin_aa', tests.make_user('inv-admin-aa@inv.test')::text, true);
select set_config('t.sales_aa', tests.make_user('inv-sales-aa@inv.test')::text, true);
select set_config('t.owner_bb', tests.make_user('inv-owner-bb@inv.test')::text, true);
select set_config('t.platform', tests.make_user('inv-platform@inv.test')::text, true);
select set_config('t.new1', tests.make_user('inv-new1@inv.test')::text, true);
select set_config('t.new2', tests.make_user('inv-new2@inv.test')::text, true);
select set_config('t.new3', tests.make_user('inv-new3@inv.test')::text, true);
select set_config('t.new4', tests.make_user('inv-new4@inv.test')::text, true);
select set_config('t.unconf', tests.make_user('inv-unconf@inv.test')::text, true);
select set_config('t.removed', tests.make_user('inv-removed@inv.test')::text, true);
select set_config('t.plat_owner', tests.make_user('inv-plat-owner@inv.test')::text, true);
select set_config('t.admin2', tests.make_user('inv-admin2@inv.test')::text, true);
select set_config('t.cost_user', tests.make_user('inv-cost-user@inv.test')::text, true);
select set_config('t.staff2', tests.make_user('inv-staff2@inv.test')::text, true);
select set_config('t.owner_sus', tests.make_user('inv-owner-sus@inv.test')::text, true);
select set_config('t.sus_new', tests.make_user('inv-sus-new@inv.test')::text, true);

insert into public.tenants (name, slug) values ('AA 업체', 'aa-co'), ('BB 업체', 'bb-co');
select set_config('t.aa', (select id::text from public.tenants where slug = 'aa-co'), true);
select set_config('t.bb', (select id::text from public.tenants where slug = 'bb-co'), true);
insert into public.tenants (name, slug) values ('SUS 업체', 'sus-co');
select set_config('t.sus', (select id::text from public.tenants where slug = 'sus-co'), true);

insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.aa')::uuid, current_setting('t.owner_aa')::uuid, 'owner'),
  (current_setting('t.aa')::uuid, current_setting('t.admin_aa')::uuid, 'admin'),
  (current_setting('t.aa')::uuid, current_setting('t.admin2')::uuid, 'admin'),
  (current_setting('t.aa')::uuid, current_setting('t.sales_aa')::uuid, 'staff'),
  (current_setting('t.bb')::uuid, current_setting('t.owner_bb')::uuid, 'owner'),
  (current_setting('t.sus')::uuid, current_setting('t.owner_sus')::uuid, 'owner');

insert into public.platform_admins (user_id) values (current_setting('t.platform')::uuid);

-- 1. tenant_create: 플랫폼 운영자와 service 역할만 (일반 사용자·익명은 forbidden)
select tests.as_user(current_setting('t.owner_aa')::uuid);
select throws_ok(
  $$select public.tenant_create('외부 업체', 'ext-co', 'x@inv.test')$$,
  'P0001', 'forbidden', '일반 사장은 업체를 만들 수 없다'
);

select tests.as_anon();
select throws_ok(
  $$select public.tenant_create('익명 업체', 'anon-co', 'y@inv.test')$$,
  '42501', null, '익명은 tenant_create를 실행할 수 없다(anon 실행 권한 회수)'
);
select ok(not has_function_privilege('anon', 'public.tenant_create(text,text,text)', 'EXECUTE'), 'anon은 tenant_create 실행 권한이 없다');
select ok(has_function_privilege('authenticated', 'public.tenant_create(text,text,text)', 'EXECUTE'), 'authenticated는 tenant_create 실행 권한을 유지한다');
select ok(has_function_privilege('service_role', 'public.tenant_create(text,text,text)', 'EXECUTE'), 'service_role은 tenant_create 실행 권한을 유지한다');

select tests.as_user(current_setting('t.platform')::uuid);
select set_config(
  't.tok_plat',
  public.tenant_create('플랫폼 업체', 'plat-co', '  INV-PLAT-OWNER@inv.TEST '),
  true
);

-- service_role 역할(PostgREST 서비스 키가 쓰는 역할)로 호출한다
select tests.as_service();
set local role service_role;
select set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
select set_config('t.tok_svc', public.tenant_create('서비스 업체', 'svc-co', 'svc-owner@inv.test'), true);
select tests.as_service();

select set_config('t.plat_id', (select id::text from public.tenants where slug = 'plat-co'), true);
select ok(
  current_setting('t.tok_plat') ~ '^[A-Za-z0-9_-]{43}$',
  '토큰은 base64url 43자이다'
);
select ok(
  exists (
    select 1 from public.invitations i
    join public.tenants t on t.id = i.tenant_id
    where t.slug = 'plat-co' and i.role = 'owner'
      and i.email = 'inv-plat-owner@inv.test'
      and i.created_by is null and i.platform
  ),
  'tenant_create는 정규화된 이메일로 사장 초대를 만들고 작성자가 없는 플랫폼 초대로 표시한다'
);
select ok(
  exists (select 1 from public.invitations i join public.tenants t on t.id = i.tenant_id
          where t.slug = 'svc-co' and i.platform and i.created_by is null),
  'service 역할로 만든 업체도 플랫폼 초대다'
);
select ok(
  exists (
    select 1 from public.audit_log a join public.tenants t on t.id = a.tenant_id
    where t.slug = 'plat-co' and a.action = 'invite.create'
      and a.actor = current_setting('t.platform')::uuid
  ),
  '플랫폼 운영자의 tenant_create는 invite.create 감사 행을 남긴다'
);

-- 2. invite_create: 권한·역할 경계와 소문자 저장
select tests.as_user(current_setting('t.owner_aa')::uuid);
select set_config('t.tok_new1', public.invite_create('  INV-NEW1@Inv.TEST ', 'staff'), true);
select set_config('t.tok_new2', public.invite_create('inv-new2@inv.test', 'staff'), true);
select set_config('t.tok_new3', public.invite_create('inv-new3@inv.test', 'staff'), true);
select set_config('t.tok_unconf', public.invite_create('inv-unconf@inv.test', 'staff'), true);
select throws_ok(
  $$select public.invite_create('inv-x@inv.test', 'boss')$$,
  'P0001', 'bad role', '허용되지 않은 역할은 bad role'
);
select throws_ok(
  $$select public.invite_create('not-an-email', 'staff')$$,
  'P0001', 'invalid email', '이메일 형식이 틀리면 거부'
);
select throws_ok(
  $$select public.invite_create(' INV-Owner-AA@inv.test ', 'staff')$$,
  'P0001', 'email is member', '우리 업체 구성원의 이메일은 초대하지 않는다(0049)'
);

select tests.as_user(current_setting('t.admin_aa')::uuid);
select set_config('t.tok_removed', public.invite_create('inv-removed@inv.test', 'counselor'), true);
select throws_ok(
  $$select public.invite_create('inv-y@inv.test', 'owner')$$,
  'P0001', 'forbidden', '관리자가 사장 초대를 만들면 forbidden(covers_role)'
);

-- 2-a. 역할이 가진 권한 키를 작성자가 가져야 한다: cost를 잃은 관리자는 상담사(cost 포함)를 초대할 수 없다
select tests.as_user(current_setting('t.admin2')::uuid);
select set_config('t.tok_cost', public.invite_create('inv-cost-user@inv.test', 'counselor'), true);
select tests.as_user(current_setting('t.owner_aa')::uuid);
select public.member_set_perms(current_setting('t.admin2')::uuid, '{"cost": false}');
select tests.as_user(current_setting('t.admin2')::uuid);
select throws_ok(
  $$select public.invite_create('inv-x2@inv.test', 'counselor')$$,
  'P0001', 'forbidden', 'cost 권한이 없는 관리자는 상담사를 초대할 수 없다'
);
select set_config('t.tok_staff2', public.invite_create('inv-staff2@inv.test', 'staff'), true);

select tests.as_user(current_setting('t.sales_aa')::uuid);
select throws_ok(
  $$select public.invite_create('inv-z@inv.test', 'staff')$$,
  'P0001', 'forbidden', '영업팀은 초대를 만들 수 없다'
);

select tests.as_user(current_setting('t.owner_bb')::uuid);
select set_config('t.tok_bb', public.invite_create('inv-owner-aa@inv.test', 'staff'), true);

select tests.as_user(current_setting('t.owner_sus')::uuid);
select set_config('t.tok_sus', public.invite_create('inv-sus-new@inv.test', 'staff'), true);

-- 3. 저장 형태: 해시만 저장, 평문 토큰 없음, 이메일 소문자
select tests.as_service();
select ok(
  exists (select 1 from public.invitations
          where token_hash = encode(extensions.digest(current_setting('t.tok_new1'), 'sha256'), 'hex')),
  'token_hash는 평문 토큰의 sha256 16진수다'
);
select ok(
  not exists (select 1 from public.invitations i where i::text like '%' || current_setting('t.tok_new1') || '%'),
  '초대 표 어디에도 평문 토큰이 없다'
);
select is(
  (select email from public.invitations where token_hash = encode(extensions.digest(current_setting('t.tok_new1'), 'sha256'), 'hex')),
  'inv-new1@inv.test',
  '초대 이메일은 trim과 소문자 처리 후 저장된다'
);

-- 4. 읽기 범위와 열 권한: members 권한자만 같은 업체 초대를 보고, token_hash는 누구도 select하지 못한다
select tests.as_user(current_setting('t.sales_aa')::uuid);
select is((select count(*) from public.invitations), 0::bigint, '영업팀(members 없음)은 초대를 0건 본다');

select tests.as_user(current_setting('t.owner_bb')::uuid);
select is(
  (select count(*) from public.invitations where tenant_id = current_setting('t.aa')::uuid),
  0::bigint,
  '다른 업체 사장은 업체 A 초대를 0건 본다'
);

select tests.as_user(current_setting('t.owner_aa')::uuid);
select ok((select count(*) from public.invitations) >= 1, '사장은 자기 업체 초대를 본다');
select throws_ok(
  $$select token_hash from public.invitations$$,
  '42501', null, 'authenticated는 token_hash를 읽을 수 없다'
);
select ok(
  not has_column_privilege('authenticated', 'public.invitations', 'token_hash', 'SELECT'),
  'authenticated에는 token_hash 열 권한이 없다'
);
select is(
  (select count(*) from (values ('INSERT'), ('UPDATE'), ('DELETE')) p(priv)
    where has_table_privilege('authenticated', 'public.invitations', p.priv)),
  0::bigint,
  'authenticated는 초대 표에 쓰기 권한이 없다'
);
select ok(
  not has_table_privilege('anon', 'public.invitations', 'SELECT'),
  'anon은 초대 표를 읽을 수 없다'
);

-- 5. 함수 권한: 수락·생성 RPC는 authenticated만, 내부 해시·토큰 함수는 열지 않는다
select is(
  (select count(*) from (values ('anon'), ('authenticated')) r(role)
    cross join (values ('public.invite_create(text,text)'), ('public.invite_accept(text)')) f(sig)
    where has_function_privilege(r.role, f.sig, 'EXECUTE')),
  2::bigint,
  '초대 생성·수락 RPC는 authenticated만 실행할 수 있다'
);
select is(
  (select count(*) from (values ('anon'), ('authenticated')) r(role)
    cross join (values ('private.invite_token()'), ('private.invite_hash(text)'), ('private.role_covers(text,text)')) f(sig)
    where has_function_privilege(r.role, f.sig, 'EXECUTE')),
  0::bigint,
  '내부 토큰·해시·역할 함수는 API 역할이 실행할 수 없다'
);

-- 6. invite_accept: 토큰을 먼저 검사하고, 실패한 수락은 초대를 소모하지 않는다
select tests.as_user(current_setting('t.new1')::uuid);
select is(
  public.invite_accept(current_setting('t.tok_new1'))::text,
  current_setting('t.aa'),
  '이메일이 같은 사용자의 수락은 업체 id를 돌려준다'
);

select tests.as_service();
select is(
  (select role from public.memberships where user_id = current_setting('t.new1')::uuid),
  'staff',
  '수락 뒤 같은 업체에 초대된 역할로 멤버십이 생긴다'
);
select ok(
  exists (select 1 from public.invitations i
          where i.token_hash = encode(extensions.digest(current_setting('t.tok_new1'), 'sha256'), 'hex')
            and i.accepted_at is not null and i.accepted_by = current_setting('t.new1')::uuid),
  '수락 시각과 수락자가 초대에 기록된다'
);
select ok(
  exists (select 1 from public.profiles where id = current_setting('t.new1')::uuid),
  '수락 뒤 profiles 행이 있다'
);

-- 6-a. 재사용: 이미 멤버가 된 같은 사용자가 같은 토큰을 내밀면 already member가 아니라 invalid invite
select tests.as_user(current_setting('t.new1')::uuid);
select throws_ok(
  $$select public.invite_accept(current_setting('t.tok_new1'))$$,
  'P0001', 'invalid invite', '사용한 토큰 재사용은 invalid invite(already member가 아님)'
);

-- 6-b. 만료: 만료된 초대는 invalid invite이고 소모되지 않는다
select tests.as_service();
update public.invitations set expires_at = now() - interval '1 minute'
  where token_hash = encode(extensions.digest(current_setting('t.tok_new2'), 'sha256'), 'hex');

select tests.as_user(current_setting('t.new2')::uuid);
select throws_ok(
  $$select public.invite_accept(current_setting('t.tok_new2'))$$,
  'P0001', 'invalid invite', '만료된 초대는 invalid invite'
);
select throws_ok(
  $$select public.invite_accept('not-a-real-token')$$,
  'P0001', 'invalid invite', '없는 토큰도 같은 invalid invite'
);

-- 6-c. 다른 이메일: 초대 이메일과 다른 사용자는 invalid invite이고 초대를 소모하지 못한다
select tests.as_user(current_setting('t.new4')::uuid);
select throws_ok(
  $$select public.invite_accept(current_setting('t.tok_new3'))$$,
  'P0001', 'invalid invite', '다른 이메일 사용자의 수락은 invalid invite'
);

-- 6-d. 이메일 미확인 사용자는 invalid invite
select tests.as_service();
update auth.users set email_confirmed_at = null where id = current_setting('t.unconf')::uuid;
select tests.as_user(current_setting('t.unconf')::uuid);
select throws_ok(
  $$select public.invite_accept(current_setting('t.tok_unconf'))$$,
  'P0001', 'invalid invite', '이메일이 확인되지 않은 사용자는 invalid invite'
);

-- 6-e. 작성자 제거: 관리자가 만든 초대는 관리자가 제거되면 더 이상 쓸 수 없다
select tests.as_user(current_setting('t.owner_aa')::uuid);
select public.member_remove(current_setting('t.admin_aa')::uuid);

-- 제거가 aa의 대기 초대를 모두 만료시키므로(0009), 작성자 제거 검사를 시험하려고 tok_removed를 되살린다
select tests.as_service();
update public.invitations set expires_at = now() + interval '7 days'
  where token_hash = encode(extensions.digest(current_setting('t.tok_removed'), 'sha256'), 'hex');

select tests.as_user(current_setting('t.removed')::uuid);
select throws_ok(
  $$select public.invite_accept(current_setting('t.tok_removed'))$$,
  'P0001', 'invalid invite', '작성자가 제거된 관리자 초대는 invalid invite'
);

-- 6-i·6-j가 작성자 권한 검사를 시험하도록 tok_cost, tok_staff2도 되살린다(위 제거로 만료되었음)
select tests.as_service();
update public.invitations set expires_at = now() + interval '7 days'
  where token_hash in (
    encode(extensions.digest(current_setting('t.tok_cost'), 'sha256'), 'hex'),
    encode(extensions.digest(current_setting('t.tok_staff2'), 'sha256'), 'hex')
  );

-- 6-f. 이미 다른 업체 구성원: 토큰이 유효하면 already member, 초대는 소모되지 않는다
select tests.as_user(current_setting('t.owner_aa')::uuid);
select throws_ok(
  $$select public.invite_accept(current_setting('t.tok_bb'))$$,
  'P0001', 'already member', '이미 aa 구성원인 사용자가 bb 초대를 수락하면 already member'
);

select tests.as_service();
select is(
  (select count(*) from public.memberships where user_id = current_setting('t.owner_aa')::uuid),
  1::bigint,
  'already member 뒤에도 멤버십은 하나 그대로다'
);
select is(
  (select tenant_id::text from public.memberships where user_id = current_setting('t.owner_aa')::uuid),
  current_setting('t.aa'),
  'already member 뒤에도 기존 업체 멤버십이 그대로다'
);
select ok(
  exists (select 1 from public.invitations
          where token_hash = encode(extensions.digest(current_setting('t.tok_bb'), 'sha256'), 'hex')
            and accepted_at is null),
  'already member 실패는 초대를 소모하지 않는다'
);

-- 6-g. 순서: 만료된 초대는 이미 멤버여도 already member가 아니라 invalid invite
update public.invitations set expires_at = now() - interval '1 minute'
  where token_hash = encode(extensions.digest(current_setting('t.tok_bb'), 'sha256'), 'hex');
select tests.as_user(current_setting('t.owner_aa')::uuid);
select throws_ok(
  $$select public.invite_accept(current_setting('t.tok_bb'))$$,
  'P0001', 'invalid invite', '만료된 초대는 이미 멤버여도 invalid invite가 먼저다'
);

-- 6-h. 플랫폼 초대(작성자 없음)는 작성자 검사 없이 수락된다
select tests.as_user(current_setting('t.plat_owner')::uuid);
select is(
  public.invite_accept(current_setting('t.tok_plat'))::text,
  current_setting('t.plat_id'),
  '플랫폼 초대는 작성자 검사 없이 수락된다'
);

-- 6-i. 작성자가 수락 전에 상담사를 초대할 권한(cost)을 잃었다: 그 초대는 invalid invite
select tests.as_user(current_setting('t.cost_user')::uuid);
select throws_ok(
  $$select public.invite_accept(current_setting('t.tok_cost'))$$,
  'P0001', 'invalid invite', '작성자가 초대 뒤 권한 키를 잃었으면 초대는 invalid invite'
);

-- 6-j. 작성자가 역할 키를 가지고 있는 직원 초대는 그대로 수락된다
select tests.as_user(current_setting('t.staff2')::uuid);
select is(
  public.invite_accept(current_setting('t.tok_staff2'))::text,
  current_setting('t.aa'),
  '권한을 잃은 작성자라도 직원 초대(키 없는 역할)는 수락된다'
);

-- 6-k. 정지된 업체: 초대 생성은 forbidden, 수락은 invalid invite이고 초대를 소모하지 않는다
select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.sus')::uuid;

select tests.as_user(current_setting('t.owner_sus')::uuid);
select throws_ok(
  $$select public.invite_create('inv-sus-x@inv.test', 'staff')$$,
  'P0001', 'forbidden', '정지된 업체는 초대를 만들 수 없다'
);

select tests.as_user(current_setting('t.sus_new')::uuid);
select throws_ok(
  $$select public.invite_accept(current_setting('t.tok_sus'))$$,
  'P0001', 'invalid invite', '정지된 업체의 기존 초대는 수락되지 않는다'
);

select tests.as_service();
select ok(
  exists (select 1 from public.invitations
          where token_hash = encode(extensions.digest(current_setting('t.tok_sus'), 'sha256'), 'hex')
            and accepted_at is null),
  '정지 때문에 실패한 수락은 초대를 소모하지 않는다'
);

-- 7. 감사: 생성·수락 기록이 있고, 어디에도 토큰이나 해시가 없다
select tests.as_service();
select is(
  (select count(*) from public.audit_log
    where tenant_id = current_setting('t.aa')::uuid and action = 'invite.create'),
  7::bigint,
  'aa의 초대 생성 감사 기록은 일곱 건이다(실패한 호출은 없다)'
);
select is(
  (select count(*) from public.audit_log where action = 'invite.accept'),
  3::bigint,
  '성공한 수락만 감사 기록을 남긴다(new1, 직원 초대, 플랫폼 초대)'
);
select is(
  (select actor from public.audit_log where action = 'invite.accept' and detail->>'email' = 'inv-new1@inv.test'),
  current_setting('t.new1')::uuid,
  'invite.accept 감사의 actor는 수락한 사용자다'
);
select ok(
  not exists (
    select 1 from public.audit_log a
    cross join unnest(array[
      current_setting('t.tok_new1'), current_setting('t.tok_new2'), current_setting('t.tok_new3'),
      current_setting('t.tok_unconf'), current_setting('t.tok_removed'), current_setting('t.tok_bb'),
      current_setting('t.tok_plat'), current_setting('t.tok_cost'), current_setting('t.tok_staff2'),
      current_setting('t.tok_sus')
    ]) as t(tok)
    where a.detail::text like '%' || t.tok || '%'
       or a.detail::text like '%' || encode(extensions.digest(t.tok, 'sha256'), 'hex') || '%'
  ),
  '감사 기록 어디에도 토큰과 토큰 해시가 없다'
);

-- 6. 색인: 수락자 조회용 부분 색인 (accepted_by가 null이 아닌 행만)
select ok(
  exists (select 1 from pg_indexes where schemaname = 'public' and tablename = 'invitations'
          and indexname = 'invitations_accepted_by_idx' and indexdef like '%(accepted_by)%'
          and indexdef like '%WHERE (accepted_by IS NOT NULL)%'),
  'invitations (accepted_by) 부분 색인(accepted_by is not null)이 있다'
);

-- 8. 감사 읽기: 초대 감사 행(이메일·역할이 담김)은 members 권한자만 본다. settings만 있는 구성원은 0건.
select tests.as_service();
select set_config('t.setonly_aa', tests.make_user('inv-setonly-aa@inv.test')::text, true);
insert into public.memberships (tenant_id, user_id, role, perms) values
  (current_setting('t.aa')::uuid, current_setting('t.setonly_aa')::uuid, 'staff', '{"settings": true}');

select tests.as_user(current_setting('t.setonly_aa')::uuid);
select is(
  (select count(*) from public.audit_log where entity = 'invitation'),
  0::bigint,
  'settings만 있고 members가 없는 구성원은 초대 감사 행을 0건 본다'
);
select ok(
  (select count(*) from public.audit_log where entity <> 'invitation') >= 1,
  'settings 구성원은 초대 밖의 감사 행은 그대로 본다'
);

select tests.as_user(current_setting('t.owner_aa')::uuid);
select ok(
  (select count(*) from public.audit_log where entity = 'invitation') >= 1,
  '사장(members 있음)은 초대 감사 행을 본다'
);

select * from finish();
rollback;
