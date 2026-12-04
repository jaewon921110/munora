begin;
select no_plan();

-- 0. 시험 데이터: 사용자와 업체는 세션(postgres) 역할에서 먼저 만든다
select set_config('t.oA', tests.make_user('audit-owner-a@audit.test')::text, true);
select set_config('t.sA', tests.make_user('audit-staff-a@audit.test')::text, true);
select set_config('t.tgt', tests.make_user('audit-target-a@audit.test')::text, true);
select set_config('t.oB', tests.make_user('audit-owner-b@audit.test')::text, true);

insert into public.tenants (name, slug) values ('감사 A', 'audit-a'), ('감사 B', 'audit-b');
select set_config('t.ta', (select id::text from public.tenants where slug = 'audit-a'), true);
select set_config('t.tb', (select id::text from public.tenants where slug = 'audit-b'), true);

insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.ta')::uuid, current_setting('t.oA')::uuid, 'owner'),
  (current_setting('t.ta')::uuid, current_setting('t.sA')::uuid, 'staff'),
  (current_setting('t.ta')::uuid, current_setting('t.tgt')::uuid, 'staff'),
  (current_setting('t.tb')::uuid, current_setting('t.oB')::uuid, 'owner');

-- 1. 표·RLS·권한 경계 (세션 역할)
select has_table('public', 'audit_log', 'audit_log 표가 있다');
select ok(
  (select c.relrowsecurity from pg_class c where c.oid = 'public.audit_log'::regclass),
  'audit_log는 RLS가 켜져 있다'
);
select has_function('private', 'audit', array['uuid', 'text', 'text', 'text', 'jsonb'], 'private.audit 함수가 있다');
select is(
  (select count(*) from (values ('anon'), ('authenticated')) r(role)
    cross join (values ('INSERT'), ('UPDATE'), ('DELETE'), ('TRUNCATE')) p(priv)
    where has_table_privilege(r.role, 'public.audit_log', p.priv)),
  0::bigint,
  'anon과 authenticated는 audit_log에 쓰기 권한(INSERT·UPDATE·DELETE·TRUNCATE)이 없다'
);
select ok(
  has_table_privilege('authenticated', 'public.audit_log', 'SELECT'),
  'authenticated는 audit_log를 select할 수 있다'
);
select is(
  (select count(*) from (values ('anon'), ('authenticated')) r(role)
    where has_function_privilege(r.role, 'private.audit(uuid,text,text,text,jsonb)', 'EXECUTE')),
  0::bigint,
  'anon과 authenticated는 private.audit을 실행할 수 없다'
);

-- 2. 구성원·세트 변경 여섯 RPC: 성공할 때마다 정확히 한 행, 이전·이후 값을 담는다
select tests.as_user(current_setting('t.oA')::uuid);
select public.member_set_role(current_setting('t.tgt')::uuid, 'counselor');
select public.member_set_perms(current_setting('t.tgt')::uuid, '{"cost": true}');
select set_config('t.set', public.perm_set_save(null, 'desk', '{"reopen": true}')::text, true);
select public.member_set_perm_set(current_setting('t.tgt')::uuid, current_setting('t.set')::uuid);
select public.perm_set_save(current_setting('t.set')::uuid, 'desk2', '{"reopen": true}');
select public.member_set_perm_set(current_setting('t.tgt')::uuid, null);
select public.perm_set_delete(current_setting('t.set')::uuid);
select public.member_remove(current_setting('t.tgt')::uuid);

select tests.as_service();
select is(
  (select string_agg(a.action, ',' order by a.id) from public.audit_log a where a.tenant_id = current_setting('t.ta')::uuid),
  'member.role,member.perms,perm_set.save,member.perm_set,perm_set.save,member.perm_set,perm_set.delete,member.remove',
  '성공한 RPC마다 감사 행이 하나씩, 호출 순서대로 쌓인다'
);
select is(
  (select count(*) from public.audit_log a where a.tenant_id = current_setting('t.ta')::uuid and a.actor = current_setting('t.oA')::uuid),
  8::bigint,
  '모든 감사 행의 actor는 호출한 사장(auth.uid)이다'
);
select is(
  (select detail->'before'->>'role' from public.audit_log where action = 'member.role'),
  'staff',
  'member.role: 이전 역할이 detail에 있다'
);
select is(
  (select detail->'after'->>'role' from public.audit_log where action = 'member.role'),
  'counselor',
  'member.role: 이후 역할이 detail에 있다'
);
select is(
  (select entity_id from public.audit_log where action = 'member.role'),
  current_setting('t.tgt'),
  'member.role: entity_id는 대상 구성원 id다'
);
select is(
  (select detail->'before'->'perms' from public.audit_log where action = 'member.perms'),
  '{}'::jsonb,
  'member.perms: 이전 덮어쓰기가 detail에 있다'
);
select is(
  (select detail->'after'->'perms' from public.audit_log where action = 'member.perms'),
  '{"cost": true}'::jsonb,
  'member.perms: 이후 덮어쓰기가 detail에 있다'
);
select is(
  (select jsonb_typeof(detail->'before') from public.audit_log where action = 'perm_set.save' order by id limit 1),
  'null',
  'perm_set.save(새로 만듦): before는 null이다'
);
select is(
  (select detail->'after'->>'name' from public.audit_log where action = 'perm_set.save' order by id limit 1),
  'desk',
  'perm_set.save(새로 만듦): after에 이름이 있다'
);
select is(
  (select detail->'after'->>'perm_set_id' from public.audit_log where action = 'member.perm_set' order by id limit 1),
  current_setting('t.set'),
  'member.perm_set: after에 붙인 세트 id가 있다'
);
select is(
  (select detail->'before'->>'name' from public.audit_log where action = 'perm_set.save' order by id desc limit 1),
  'desk',
  'perm_set.save(고침): before에 이전 이름이 있다'
);
select is(
  (select detail->'after'->'perms' from public.audit_log where action = 'perm_set.save' order by id desc limit 1),
  '{"reopen": true}'::jsonb,
  'perm_set.save(고침): after에 이후 내용이 있다'
);
select is(
  (select detail->'before'->>'role' from public.audit_log where action = 'member.remove'),
  'counselor',
  'member.remove: 제거 전 역할이 detail에 있다'
);
select is(
  (select jsonb_typeof(detail->'after') from public.audit_log where action = 'member.remove'),
  'null',
  'member.remove: after는 null이다'
);
select is(
  (select detail->'before'->>'name' from public.audit_log where action = 'perm_set.delete'),
  'desk2',
  'perm_set.delete: 지우기 전 이름이 detail에 있다'
);

-- 3. 읽기 범위: 같은 업체의 settings 권한자만 본다
select tests.as_user(current_setting('t.oA')::uuid);
select is((select count(*) from public.audit_log), 8::bigint, '사장(settings 있음)은 같은 업체 기록 8건을 본다');

select tests.as_user(current_setting('t.sA')::uuid);
select is((select count(*) from public.audit_log), 0::bigint, '영업팀(settings 없음)은 기록을 0건 본다');

select tests.as_user(current_setting('t.oB')::uuid);
select is(
  (select count(*) from public.audit_log where tenant_id = current_setting('t.ta')::uuid),
  0::bigint,
  '다른 업체 사장은 업체 A 기록을 0건 본다'
);

-- 4. 거부·실패한 호출은 감사 행을 남기지 않는다
select tests.as_service();
select set_config('t.before', (select count(*)::text from public.audit_log), true);

select tests.as_user(current_setting('t.sA')::uuid);
select throws_ok(
  $$select public.member_set_role(current_setting('t.oA')::uuid, 'staff')$$,
  'P0001', 'forbidden', '영업팀의 역할 변경 거부는 감사 행이 없다'
);

select tests.as_user(current_setting('t.oA')::uuid);
select throws_ok(
  $$select public.member_set_role(current_setting('t.oA')::uuid, 'admin')$$,
  'P0001', 'last owner', '마지막 사장 강등 거부는 감사 행이 없다'
);
select throws_ok(
  $$select public.member_set_role(current_setting('t.tgt')::uuid, 'boss')$$,
  'P0001', 'invalid role', '잘못된 역할 거부는 감사 행이 없다'
);
select throws_ok(
  $$select public.perm_set_save(null, 'bad', '{"boss": true}')$$,
  'P0001', 'invalid perms: unknown key boss', '잘못된 권한 키 거부는 감사 행이 없다'
);

select tests.as_service();
select is(
  (select count(*) from public.audit_log)::text,
  current_setting('t.before'),
  '거부·실패한 호출 뒤 감사 행 수가 그대로다'
);

-- 5. 추가 전용: service(postgres)와 service_role 모두 수정·삭제·비우기가 막힌다
select throws_ok(
  $$update public.audit_log set action = 'tampered'$$,
  'P0001', 'audit log is append-only', 'postgres는 감사 행을 수정할 수 없다'
);
select throws_ok(
  $$delete from public.audit_log$$,
  'P0001', 'audit log is append-only', 'postgres는 감사 행을 삭제할 수 없다'
);
select throws_ok(
  $$truncate public.audit_log$$,
  'P0001', 'audit log is append-only', 'postgres는 감사 표를 비울 수 없다'
);

set local role service_role;
select throws_ok(
  $$update public.audit_log set action = 'tampered'$$,
  'P0001', 'audit log is append-only', 'service_role도 감사 행을 수정할 수 없다'
);
select throws_ok(
  $$delete from public.audit_log$$,
  'P0001', 'audit log is append-only', 'service_role도 감사 행을 삭제할 수 없다'
);
select throws_ok(
  $$truncate public.audit_log$$,
  'P0001', 'audit log is append-only', 'service_role도 감사 표를 비울 수 없다'
);
select tests.as_service();

select is(
  (select count(*) from public.audit_log where tenant_id = current_setting('t.ta')::uuid),
  8::bigint,
  '추가 전용 시험 뒤에도 업체 A 기록 8건이 그대로다'
);

-- 5. 색인: 업체별 최신순 조회용 복합 색인
select ok(
  exists (select 1 from pg_indexes where schemaname = 'public' and tablename = 'audit_log'
          and indexname = 'audit_log_tenant_at_idx' and indexdef like '%(tenant_id, at DESC)%'),
  'audit_log (tenant_id, at desc) 색인이 있다'
);

select * from finish();
rollback;
