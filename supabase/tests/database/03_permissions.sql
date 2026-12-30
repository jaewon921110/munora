begin;
select no_plan();

-- 0. 시험 데이터: 사용자는 세션(postgres) 역할에서 먼저 모두 만든다
select set_config('t.oA', tests.make_user('pm-owner-a@pm.test')::text, true);
select set_config('t.oA2', tests.make_user('pm-owner2-a@pm.test')::text, true);
select set_config('t.aA', tests.make_user('pm-admin-a@pm.test')::text, true);
select set_config('t.aA2', tests.make_user('pm-admin2-a@pm.test')::text, true);
select set_config('t.cA', tests.make_user('pm-counselor-a@pm.test')::text, true);
select set_config('t.cM', tests.make_user('pm-counselor-members@pm.test')::text, true);
select set_config('t.cB1', tests.make_user('pm-counselor-b1@pm.test')::text, true);
select set_config('t.cG', tests.make_user('pm-counselor-g@pm.test')::text, true);
select set_config('t.cR', tests.make_user('pm-counselor-r@pm.test')::text, true);
select set_config('t.cD', tests.make_user('pm-counselor-d@pm.test')::text, true);
select set_config('t.sA', tests.make_user('pm-staff-a@pm.test')::text, true);
select set_config('t.sP', tests.make_user('pm-staff-p@pm.test')::text, true);
select set_config('t.sF', tests.make_user('pm-staff-f@pm.test')::text, true);
select set_config('t.sR', tests.make_user('pm-staff-r@pm.test')::text, true);
select set_config('t.sX', tests.make_user('pm-staff-x@pm.test')::text, true);
select set_config('t.uNone', tests.make_user('pm-none@pm.test')::text, true);
select set_config('t.oB', tests.make_user('pm-owner-b@pm.test')::text, true);
select set_config('t.cBx', tests.make_user('pm-counselor-bx@pm.test')::text, true);

insert into public.tenants (name, slug) values ('권한 A', 'perm-a'), ('권한 B', 'perm-b');
select set_config('t.ta', (select id::text from public.tenants where slug = 'perm-a'), true);
select set_config('t.tb', (select id::text from public.tenants where slug = 'perm-b'), true);

-- 권한 세트는 고정 uuid를 쓴다 (업체 A: 다섯 개, 업체 B: 하나)
insert into public.perm_sets (tenant_id, id, name, perms) values
  (current_setting('t.ta')::uuid, '5e700001-0000-4000-8000-000000000001', 'sign', '{"sign": true}'),
  (current_setting('t.ta')::uuid, '5e700001-0000-4000-8000-000000000002', 'admin-set', '{"sign": true}'),
  (current_setting('t.ta')::uuid, '5e700001-0000-4000-8000-000000000003', 'cost-off', '{"cost": false}'),
  (current_setting('t.ta')::uuid, '5e700001-0000-4000-8000-000000000004', 'fin', '{"finance": true}'),
  (current_setting('t.ta')::uuid, '5e700001-0000-4000-8000-000000000005', 'tmp', '{"sign": true}'),
  (current_setting('t.tb')::uuid, '5e700001-0000-4000-8000-000000000006', 'b-set', '{"sign": true}');

insert into public.memberships (tenant_id, user_id, role, perms, perm_set_id) values
  (current_setting('t.ta')::uuid, current_setting('t.oA')::uuid, 'owner', '{}', null),
  (current_setting('t.ta')::uuid, current_setting('t.oA2')::uuid, 'owner', '{}', null),
  (current_setting('t.ta')::uuid, current_setting('t.aA')::uuid, 'admin', '{"cost": false, "finance": false}', null),
  (current_setting('t.ta')::uuid, current_setting('t.aA2')::uuid, 'admin', '{}', '5e700001-0000-4000-8000-000000000002'),
  (current_setting('t.ta')::uuid, current_setting('t.cA')::uuid, 'counselor', '{}', '5e700001-0000-4000-8000-000000000001'),
  (current_setting('t.ta')::uuid, current_setting('t.cM')::uuid, 'counselor', '{"members": true}', null),
  (current_setting('t.ta')::uuid, current_setting('t.cB1')::uuid, 'counselor', '{}', null),
  (current_setting('t.ta')::uuid, current_setting('t.cG')::uuid, 'counselor', '{}', null),
  (current_setting('t.ta')::uuid, current_setting('t.cR')::uuid, 'counselor', '{"cost": false}', null),
  (current_setting('t.ta')::uuid, current_setting('t.cD')::uuid, 'counselor', '{}', '5e700001-0000-4000-8000-000000000003'),
  (current_setting('t.ta')::uuid, current_setting('t.sA')::uuid, 'staff', '{}', null),
  (current_setting('t.ta')::uuid, current_setting('t.sP')::uuid, 'staff', '{}', null),
  (current_setting('t.ta')::uuid, current_setting('t.sF')::uuid, 'staff', '{}', null),
  (current_setting('t.ta')::uuid, current_setting('t.sR')::uuid, 'staff', '{}', null),
  (current_setting('t.ta')::uuid, current_setting('t.sX')::uuid, 'staff', '{}', null),
  (current_setting('t.tb')::uuid, current_setting('t.oB')::uuid, 'owner', '{}', null),
  (current_setting('t.tb')::uuid, current_setting('t.cBx')::uuid, 'counselor', '{}', null);

-- 상태 지문: 거부된 호출 뒤 구성원·권한 세트가 그대로인지 본다 (서비스 역할에서 계산)
create function pg_temp.state_snap() returns text
language sql stable
as $$
  select md5(
    coalesce((select string_agg(m.tenant_id::text || '|' || m.user_id::text || '|' || m.role || '|' || m.perms::text || '|' || coalesce(m.perm_set_id::text, '-'), ';' order by m.user_id) from public.memberships m), '')
    || coalesce((select string_agg(s.tenant_id::text || '|' || s.id::text || '|' || s.name || '|' || s.perms::text, ';' order by s.id) from public.perm_sets s), '')
  )
$$;

-- 1. 구조와 기본값 표 (세션 역할)
select has_table('public', 'perm_sets', 'perm_sets 표가 있다');
select ok(
  (select c.relrowsecurity from pg_class c where c.oid = 'public.perm_sets'::regclass),
  'perm_sets는 RLS가 켜져 있다'
);
select is(
  private.perm_keys(),
  array['cost', 'sign', 'end_consult', 'end_done', 'reopen', 'delete', 'delete_signed', 'crew', 'view_all', 'edit_all', 'members', 'settings', 'stats', 'finance', 'download']::text[],
  '권한 키는 고정된 순서의 14개다'
);
select is(cardinality(private.perm_keys()), 15, '권한 키는 15개다');

-- 역할 × 키 기본값 표 (56칸). TS 시험(permissions.test.ts)과 같은 표다.
select is(private.role_perm(t.r, t.k), t.e, format('기본값 %s/%s', t.r, t.k))
from (values
  ('owner', 'cost', true), ('owner', 'sign', true), ('owner', 'end_consult', true), ('owner', 'end_done', true),
  ('owner', 'reopen', true), ('owner', 'delete', true), ('owner', 'delete_signed', true), ('owner', 'crew', true),
  ('owner', 'view_all', true), ('owner', 'edit_all', true), ('owner', 'members', true), ('owner', 'settings', true),
  ('owner', 'stats', true), ('owner', 'finance', true), ('owner', 'download', true),
  ('admin', 'cost', true), ('admin', 'sign', true), ('admin', 'end_consult', true), ('admin', 'end_done', true),
  ('admin', 'reopen', true), ('admin', 'delete', true), ('admin', 'delete_signed', true), ('admin', 'crew', true),
  ('admin', 'view_all', true), ('admin', 'edit_all', true), ('admin', 'members', true), ('admin', 'settings', true),
  ('admin', 'stats', true), ('admin', 'finance', true), ('admin', 'download', true),
  ('counselor', 'cost', true), ('counselor', 'sign', true), ('counselor', 'end_consult', true), ('counselor', 'end_done', false),
  ('counselor', 'reopen', true), ('counselor', 'delete', true), ('counselor', 'delete_signed', false), ('counselor', 'crew', true),
  ('counselor', 'view_all', false), ('counselor', 'edit_all', false), ('counselor', 'members', false), ('counselor', 'settings', false),
  ('counselor', 'stats', false), ('counselor', 'finance', false), ('counselor', 'download', false),
  ('staff', 'cost', false), ('staff', 'sign', false), ('staff', 'end_consult', false), ('staff', 'end_done', false),
  ('staff', 'reopen', false), ('staff', 'delete', false), ('staff', 'delete_signed', false), ('staff', 'crew', false),
  ('staff', 'view_all', false), ('staff', 'edit_all', false), ('staff', 'members', false), ('staff', 'settings', false),
  ('staff', 'stats', false), ('staff', 'finance', false), ('staff', 'download', false)
) as t(r, k, e);

-- 1-b. 효과 우선순위와 null 안전 (세션 역할)
select is(private.eff_perm('staff', '{}', '{"crew": true}', 'crew'), true, '세트가 역할 기본값을 덮는다');
select is(private.eff_perm('staff', '{"crew": false}', '{"crew": true}', 'crew'), false, '덮어쓰기가 세트보다 우선한다');
select is(private.eff_perm('owner', '{"settings": false}', '{}', 'settings'), true, '사장은 덮어쓰기가 거짓이어도 참이다');
select is(private.eff_perm('staff', '{"crew": null}', '{"crew": true}', 'crew'), true, '불리언이 아닌 덮어쓰기 값은 무시한다');
select is(private.eff_perm('owner', '{}', '{}', null), false, '키가 null이면 사장이어도 거짓');
select is(private.eff_perm('owner', '{}', '{}', 'boss'), false, '없는 키는 사장이어도 거짓');
select is(private.eff_perm(null, '{}', '{}', 'cost'), false, '역할이 null이면 거짓');
select is(private.role_perm(null, 'cost'), false, '역할 기본값: 역할이 null이면 거짓');
select is(private.role_perm('admin', null), false, '역할 기본값: 키가 null이면 거짓');

select set_config('request.jwt.claims', json_build_object('sub', current_setting('t.oA'), 'role', 'authenticated')::text, true);
select is(private.has_perm(null), false, 'has_perm(null)은 거짓');
select is(private.has_perm('boss'), false, 'has_perm: 없는 키는 거짓');
select is(private.covers_role(null), false, 'covers_role(null)은 거짓');
select is(private.covers_role('boss'), false, 'covers_role: 없는 역할은 거짓');
select is(private.covers_role('owner'), true, 'covers_role: 사장은 사장을 다룬다');
select set_config('request.jwt.claims', json_build_object('sub', current_setting('t.uNone'), 'role', 'authenticated')::text, true);
select is(private.has_perm('cost'), false, '멤버십 없는 사용자는 has_perm이 거짓');
select is(private.covers_role('staff'), false, '멤버십 없는 사용자는 covers_role이 거짓');
select set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);

-- 1-c. 권한 경계: RPC 6개는 authenticated만 실행, 내부 함수는 authenticated에 열리지 않는다
select is(
  (select count(*) from (values
    ('public.member_set_role(uuid,text)'), ('public.member_set_perms(uuid,jsonb)'),
    ('public.member_set_perm_set(uuid,uuid)'), ('public.member_remove(uuid)'),
    ('public.perm_set_save(uuid,text,jsonb)'), ('public.perm_set_delete(uuid)')) f(sig)
  where has_function_privilege('anon', f.sig, 'EXECUTE')),
  0::bigint,
  'anon은 RPC 6개를 실행할 수 없다'
);
select is(
  (select count(*) from (values
    ('public.member_set_role(uuid,text)'), ('public.member_set_perms(uuid,jsonb)'),
    ('public.member_set_perm_set(uuid,uuid)'), ('public.member_remove(uuid)'),
    ('public.perm_set_save(uuid,text,jsonb)'), ('public.perm_set_delete(uuid)')) f(sig)
  where has_function_privilege('authenticated', f.sig, 'EXECUTE')),
  6::bigint,
  'authenticated는 RPC 6개를 실행할 수 있다'
);
select is(
  (select count(*) from (values
    ('private.perm_keys()'), ('private.role_perm(text,text)'), ('private.eff_perm(text,jsonb,jsonb,text)'),
    ('private.covers_role(text)'), ('private.set_perms(uuid,uuid)'), ('private.assert_valid_perms(jsonb)'),
    ('private.assert_no_escalation(text,jsonb,jsonb,text,jsonb,jsonb)'), ('private.require_members()')) f(sig)
  where has_function_privilege('authenticated', f.sig, 'EXECUTE')),
  0::bigint,
  'authenticated는 내부 권한 함수를 실행할 수 없다'
);
select ok(has_function_privilege('authenticated', 'private.has_perm(text)', 'EXECUTE'), 'authenticated는 has_perm을 실행할 수 있다');
select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')
      and p.proname in ('member_set_role', 'member_set_perms', 'member_set_perm_set', 'member_remove',
                        'perm_set_save', 'perm_set_delete', 'perm_keys', 'role_perm', 'eff_perm', 'has_perm',
                        'covers_role', 'set_perms', 'assert_valid_perms', 'assert_no_escalation', 'require_members')
      and p.prosecdef and array_to_string(p.proconfig, ',') like '%search_path=%'),
  15::bigint,
  'RPC 6개와 내부 함수 9개는 security definer이고 search_path가 고정돼 있다'
);

-- perm_sets 표 권한: authenticated는 select만, anon은 없음
select ok(has_table_privilege('authenticated', 'public.perm_sets', 'SELECT'), 'authenticated는 perm_sets를 select할 수 있다');
select is(
  (select count(*) from unnest(array['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p(priv)
    where has_table_privilege('authenticated', 'public.perm_sets', p.priv)),
  0::bigint,
  'authenticated는 perm_sets에 쓸 수 없다'
);
select is(
  (select count(*) from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p(priv)
    where has_table_privilege('anon', 'public.perm_sets', p.priv)),
  0::bigint,
  'anon은 perm_sets 권한이 없다'
);

-- 2. 구성원 관리 (인증된 사용자로 전환하여 실행)

-- 2-a. 업체 B 사장: 업체 A 대상은 모두 거부 (변화 없음)
select tests.as_service();
select set_config('t.snap', pg_temp.state_snap(), true);
select tests.as_user(current_setting('t.oB')::uuid);
select throws_ok($$select public.member_set_role(current_setting('t.aA')::uuid, 'staff')$$, 'P0001', 'forbidden', '다른 업체 사장은 업체 A 구성원 역할을 못 바꾼다');
select throws_ok($$select public.member_set_perms(current_setting('t.cA')::uuid, '{}')$$, 'P0001', 'forbidden', '다른 업체 사장은 업체 A 구성원 덮어쓰기를 못 바꾼다');
select throws_ok($$select public.member_set_perm_set(current_setting('t.cA')::uuid, '5e700001-0000-4000-8000-000000000001')$$, 'P0001', 'forbidden', '다른 업체 사장은 업체 A 구성원의 세트를 못 바꾼다');
select throws_ok($$select public.member_remove(current_setting('t.cA')::uuid)$$, 'P0001', 'forbidden', '다른 업체 사장은 업체 A 구성원을 제거하지 못한다');
select throws_ok($$select public.perm_set_save('5e700001-0000-4000-8000-000000000001', 'x', '{}')$$, 'P0001', 'forbidden', '다른 업체 사장은 업체 A 세트를 저장하지 못한다');
select throws_ok($$select public.perm_set_delete('5e700001-0000-4000-8000-000000000001')$$, 'P0001', 'forbidden', '다른 업체 사장은 업체 A 세트를 지우지 못한다');
select tests.as_service();
select is(pg_temp.state_snap(), current_setting('t.snap'), '업체 B 사장의 거부된 호출은 아무것도 바꾸지 않는다');

-- 2-b. 멤버십 없는 사용자와 익명
select set_config('t.snap', pg_temp.state_snap(), true);
select tests.as_user(current_setting('t.uNone')::uuid);
select throws_ok($$select public.member_set_role(current_setting('t.cA')::uuid, 'staff')$$, 'P0001', 'forbidden', '멤버십 없는 사용자는 구성원 역할을 못 바꾼다');
select throws_ok($$select public.perm_set_save(null, 'none', '{}')$$, 'P0001', 'forbidden', '멤버십 없는 사용자는 세트를 만들지 못한다');
select tests.as_anon();
select throws_ok($$select public.member_set_role(current_setting('t.cA')::uuid, 'staff')$$, '42501', null, '익명은 member_set_role을 실행할 수 없다');
select throws_ok($$select public.member_set_perms(current_setting('t.cA')::uuid, '{}')$$, '42501', null, '익명은 member_set_perms를 실행할 수 없다');
select throws_ok($$select public.member_set_perm_set(current_setting('t.cA')::uuid, null)$$, '42501', null, '익명은 member_set_perm_set을 실행할 수 없다');
select throws_ok($$select public.member_remove(current_setting('t.cA')::uuid)$$, '42501', null, '익명은 member_remove를 실행할 수 없다');
select throws_ok($$select public.perm_set_save(null, 'anon', '{}')$$, '42501', null, '익명은 perm_set_save를 실행할 수 없다');
select throws_ok($$select public.perm_set_delete('5e700001-0000-4000-8000-000000000001')$$, '42501', null, '익명은 perm_set_delete를 실행할 수 없다');
select throws_ok($$select count(*) from public.perm_sets$$, '42501', null, '익명은 perm_sets를 select할 수 없다');
select tests.as_service();
select is(pg_temp.state_snap(), current_setting('t.snap'), '멤버십 없는 사용자와 익명의 호출은 아무것도 바꾸지 않는다');

-- 2-c. 영업팀(staff): members 권한이 없다
select set_config('t.snap', pg_temp.state_snap(), true);
select tests.as_user(current_setting('t.sX')::uuid);
select throws_ok($$select public.member_remove(current_setting('t.cA')::uuid)$$, 'P0001', 'forbidden', '영업팀은 구성원을 제거하지 못한다');
select throws_ok($$select public.member_set_perms(current_setting('t.sA')::uuid, '{"cost": true}')$$, 'P0001', 'forbidden', '영업팀은 덮어쓰기를 바꾸지 못한다');
select throws_ok($$select public.member_set_role(current_setting('t.cA')::uuid, 'staff')$$, 'P0001', 'forbidden', '영업팀은 역할을 바꾸지 못한다');
select throws_ok($$select public.perm_set_save(null, 'staff', '{}')$$, 'P0001', 'forbidden', '영업팀은 세트를 만들지 못한다');
select tests.as_service();
select is(pg_temp.state_snap(), current_setting('t.snap'), '영업팀의 거부된 호출은 아무것도 바꾸지 않는다');

-- 2-d. 구성원 관리 권한만 덮어쓰기로 받은 상담사: 자기가 덮는 대상이 없으므로 아무도 바꾸지 못한다
select set_config('t.snap', pg_temp.state_snap(), true);
select tests.as_user(current_setting('t.cM')::uuid);
select is(private.has_perm('members'), true, '상담사는 members 덮어쓰기로 members 권한을 가진다');
select throws_ok($$select public.member_set_role(current_setting('t.cA')::uuid, 'staff')$$, 'P0001', 'forbidden', 'members 덮어쓰기 상담사도 상담사 역할을 바꾸지 못한다');
select throws_ok($$select public.member_set_perms(current_setting('t.sA')::uuid, '{}')$$, 'P0001', 'forbidden', 'members 덮어쓰기 상담사도 영업팀 덮어쓰기를 바꾸지 못한다');
select throws_ok($$select public.member_set_perm_set(current_setting('t.sA')::uuid, '5e700001-0000-4000-8000-000000000001')$$, 'P0001', 'forbidden', 'members 덮어쓰기 상담사도 영업팀 세트를 바꾸지 못한다');
select throws_ok($$select public.member_remove(current_setting('t.sX')::uuid)$$, 'P0001', 'forbidden', 'members 덮어쓰기 상담사도 영업팀을 제거하지 못한다');
select throws_ok($$select public.perm_set_save('5e700001-0000-4000-8000-000000000001', 'x', '{}')$$, 'P0001', 'forbidden', 'members 덮어쓰기 상담사도 담당 밖 세트를 저장하지 못한다');
select throws_ok($$select public.perm_set_delete('5e700001-0000-4000-8000-000000000001')$$, 'P0001', 'forbidden', 'members 덮어쓰기 상담사도 담당 밖 세트를 지우지 못한다');
select throws_ok($$select public.perm_set_save('5e700001-0000-4000-8000-000000000004', 'x', '{}')$$, 'P0001', 'forbidden', 'members 덮어쓰기 상담사도 담당 구성원이 없는 세트를 저장하지 못한다');
select throws_ok($$select public.perm_set_delete('5e700001-0000-4000-8000-000000000004')$$, 'P0001', 'forbidden', 'members 덮어쓰기 상담사도 담당 구성원이 없는 세트를 지우지 못한다');
select tests.as_service();
select is(pg_temp.state_snap(), current_setting('t.snap'), 'members 덮어쓰기 상담사의 거부된 호출은 아무것도 바꾸지 않는다');

-- 2-e. 관리자(aA: 비용·재무 덮어쓰기 거짓)의 에스컬레이션 차단
select set_config('t.snap', pg_temp.state_snap(), true);
select tests.as_user(current_setting('t.aA')::uuid);
-- 사장 강등, 다른 관리자 편집, 자기 편집
select throws_ok($$select public.member_set_role(current_setting('t.oA')::uuid, 'staff')$$, 'P0001', 'forbidden', '관리자는 사장을 강등하지 못한다');
select throws_ok($$select public.member_remove(current_setting('t.oA')::uuid)$$, 'P0001', 'forbidden', '관리자는 사장을 제거하지 못한다');
select throws_ok($$select public.member_set_perms(current_setting('t.oA')::uuid, '{}')$$, 'P0001', 'forbidden', '관리자는 사장의 덮어쓰기를 바꾸지 못한다');
select throws_ok($$select public.member_set_role(current_setting('t.aA2')::uuid, 'counselor')$$, 'P0001', 'forbidden', '관리자는 다른 관리자의 역할을 바꾸지 못한다');
select throws_ok($$select public.member_set_perms(current_setting('t.aA2')::uuid, '{}')$$, 'P0001', 'forbidden', '관리자는 다른 관리자의 덮어쓰기를 바꾸지 못한다');
select throws_ok($$select public.member_set_perm_set(current_setting('t.aA2')::uuid, null)$$, 'P0001', 'forbidden', '관리자는 다른 관리자의 세트를 바꾸지 못한다');
select throws_ok($$select public.member_set_perms(current_setting('t.aA')::uuid, '{}')$$, 'P0001', 'forbidden', '관리자는 자기 덮어쓰기를 바꾸지 못한다');
select throws_ok($$select public.member_set_role(current_setting('t.aA')::uuid, 'counselor')$$, 'P0001', 'forbidden', '관리자는 자기 역할을 내리지 못한다');
-- 상담사를 관리자·사장으로 올리기
select throws_ok($$select public.member_set_role(current_setting('t.cA')::uuid, 'admin')$$, 'P0001', 'forbidden', '관리자는 상담사를 관리자로 올리지 못한다');
select throws_ok($$select public.member_set_role(current_setting('t.cA')::uuid, 'owner')$$, 'P0001', 'forbidden', '관리자는 상담사를 사장으로 올리지 못한다');
-- 자기에게 없는 권한을 남에게 주기 (재무, 비용)
select throws_ok($$select public.member_set_perms(current_setting('t.cG')::uuid, '{"finance": true}')$$, 'P0001', 'forbidden', '관리자는 자기에게 없는 재무 권한을 주지 못한다');
select throws_ok($$select public.member_set_perms(current_setting('t.sA')::uuid, '{"cost": true}')$$, 'P0001', 'forbidden', '관리자는 자기에게 없는 비용 권한을 주지 못한다');
select throws_ok($$select public.member_set_perm_set(current_setting('t.sF')::uuid, '5e700001-0000-4000-8000-000000000004')$$, 'P0001', 'forbidden', '관리자는 재무 권한이 든 세트를 붙이지 못한다');
-- 자기에게 없는 권한을 되돌리기 (덮어쓰기 제거로 비용이 켜지는 경우)
select throws_ok($$select public.member_set_perms(current_setting('t.cR')::uuid, '{}')$$, 'P0001', 'forbidden', '관리자는 자기에게 없는 비용 권한을 덮어쓰기 제거로 되살리지 못한다');
-- 세트 내용에 자기에게 없는 참 키가 있으면 저장하지 못한다
select throws_ok($$select public.perm_set_save(null, 'fin-new', '{"finance": true}')$$, 'P0001', 'forbidden', '관리자는 재무 참 키가 든 새 세트를 만들지 못한다');
select throws_ok($$select public.perm_set_save('5e700001-0000-4000-8000-000000000001', 'sign-1', '{"sign": true, "cost": true}')$$, 'P0001', 'forbidden', '관리자는 비용 참 키를 기존 세트에 넣지 못한다');
-- 세트 삭제로 권한이 켜지는 경우 (비용 끈 세트를 지우면 상담사 비용이 켜진다)
select throws_ok($$select public.perm_set_delete('5e700001-0000-4000-8000-000000000003')$$, 'P0001', 'forbidden', '관리자는 세트 삭제로 자기에게 없는 권한이 켜지면 지우지 못한다');
-- 다른 관리자가 쓰는 세트
select throws_ok($$select public.perm_set_save('5e700001-0000-4000-8000-000000000002', 'admin-x', '{}')$$, 'P0001', 'forbidden', '관리자는 다른 관리자에게 붙은 세트를 저장하지 못한다');
select throws_ok($$select public.perm_set_delete('5e700001-0000-4000-8000-000000000002')$$, 'P0001', 'forbidden', '관리자는 다른 관리자에게 붙은 세트를 지우지 못한다');
-- 제거: 관리자가 관리자·사장을 제거하지 못함
select throws_ok($$select public.member_remove(current_setting('t.aA2')::uuid)$$, 'P0001', 'forbidden', '관리자는 다른 관리자를 제거하지 못한다');
-- 다른 업체 대상, 다른 업체 세트
select throws_ok($$select public.member_set_role(current_setting('t.cBx')::uuid, 'staff')$$, 'P0001', 'forbidden', '관리자는 다른 업체 구성원의 역할을 바꾸지 못한다');
select throws_ok($$select public.member_set_perm_set(current_setting('t.sP')::uuid, '5e700001-0000-4000-8000-000000000006')$$, 'P0001', 'forbidden', '관리자는 다른 업체의 세트를 붙이지 못한다 (forbidden, FK 오류 아님)');
select throws_ok($$select public.perm_set_save('5e700001-0000-4000-8000-000000000006', 'stolen', '{}')$$, 'P0001', 'forbidden', '관리자는 다른 업체 세트를 저장하지 못한다');
select throws_ok($$select public.perm_set_delete('5e700001-0000-4000-8000-000000000006')$$, 'P0001', 'forbidden', '관리자는 다른 업체 세트를 지우지 못한다');
-- 입력 검증 (권한 검사 뒤에 입력 검사)
select throws_ok($$select public.member_set_role(current_setting('t.cB1')::uuid, 'boss')$$, 'P0001', 'invalid role', '없는 역할은 거부된다');
select throws_ok($$select public.member_set_perms(current_setting('t.cB1')::uuid, '[]')$$, 'P0001', 'invalid perms: must be an object', '덮어쓰기는 객체여야 한다');
select throws_ok($$select public.member_set_perms(current_setting('t.cB1')::uuid, null)$$, 'P0001', 'invalid perms: must be an object', '덮어쓰기는 null이면 안 된다');
select throws_ok($$select public.member_set_perms(current_setting('t.cB1')::uuid, '{"boss": true}')$$, 'P0001', 'invalid perms: unknown key boss', '덮어쓰기 키는 권한 키 목록에 있어야 한다');
select throws_ok($$select public.member_set_perms(current_setting('t.cB1')::uuid, '{"cost": "yes"}')$$, 'P0001', 'invalid perms: values must be boolean', '덮어쓰기 값은 불리언이어야 한다');
select throws_ok($$select public.perm_set_save(null, '', '{}')$$, 'P0001', 'invalid name: 1-40 characters', '세트 이름은 비어 있으면 안 된다');
select throws_ok($$select public.perm_set_save(null, 'bad', '{"boss": true}')$$, 'P0001', 'invalid perms: unknown key boss', '세트 키도 권한 키 목록이어야 한다');
select tests.as_service();
select is(pg_temp.state_snap(), current_setting('t.snap'), '관리자의 거부된 호출과 입력 오류는 아무것도 바꾸지 않는다');

-- 2-f. 관리자의 허용된 변경
select tests.as_user(current_setting('t.aA')::uuid);
select lives_ok(
  $$select public.member_set_perms(current_setting('t.cB1')::uuid, '{"crew": false}')$$,
  '관리자는 상담사의 덮어쓰기를 끌 수 있다 (줄이기)'
);
select lives_ok(
  $$select public.member_set_role(current_setting('t.cB1')::uuid, 'staff')$$,
  '관리자는 상담사를 영업팀으로 내릴 수 있다'
);
select lives_ok(
  $$select public.member_set_perm_set(current_setting('t.sP')::uuid, '5e700001-0000-4000-8000-000000000001')$$,
  '관리자는 자기가 가진 서명 권한 세트를 영업팀에 붙일 수 있다'
);
select lives_ok(
  $$select public.member_set_perm_set(current_setting('t.sP')::uuid, null)$$,
  '세트 해제는 권한을 줄이므로 허용된다'
);
select lives_ok(
  $$select public.perm_set_save(null, 'new-set', '{"sign": true}')$$,
  '관리자는 자기가 가진 키로 새 세트를 만들 수 있다'
);
select throws_ok(
  $$select public.perm_set_save(null, 'new-set', '{}')$$,
  'P0001', 'name already used', '같은 업체 안의 중복 세트 이름은 거부된다'
);
select lives_ok(
  $$select public.perm_set_save('5e700001-0000-4000-8000-000000000001', 'sign-1', '{"sign": true, "crew": true}')$$,
  '관리자는 자기가 가진 키로 기존 세트를 고칠 수 있다 (상담사 권한이 켜지지 않는 경우)'
);
select lives_ok(
  $$select public.perm_set_delete('5e700001-0000-4000-8000-000000000005')$$,
  '담당 구성원이 없는 세트는 지울 수 있다'
);
select lives_ok(
  $$select public.member_remove(current_setting('t.sR')::uuid)$$,
  '관리자는 영업팀 구성원을 제거할 수 있다'
);
select tests.as_service();
select is((select count(*) from public.memberships where user_id = current_setting('t.sR')::uuid), 0::bigint, '제거된 구성원의 멤버십이 지워졌다');
select is((select count(*) from public.perm_sets where id = '5e700001-0000-4000-8000-000000000005'), 0::bigint, '지운 세트가 사라졌다');
select is((select perm_set_id from public.memberships where user_id = current_setting('t.sP')::uuid), null::uuid, '해제한 세트 연결은 null이다');
select is((select role from public.memberships where user_id = current_setting('t.cB1')::uuid), 'staff', '역할 변경이 반영됐다');

-- 제거된 구성원은 같은 세션에서 바로 업체가 보이지 않는다
select tests.as_user(current_setting('t.sR')::uuid);
select ok(private.current_tenant() is null, '제거된 구성원의 current_tenant는 null');
select is(private.has_perm('cost'), false, '제거된 구성원은 권한이 없다');
select tests.as_service();

-- 2-g. 사장: 마지막 사장 규칙 (동시 강등은 업체 행 잠금으로 직렬화되므로 순차 시험으로 불변식을 확인)
select tests.as_user(current_setting('t.oA')::uuid);
select lives_ok(
  $$select public.member_set_role(current_setting('t.oA2')::uuid, 'admin')$$,
  '사장이 다른 사장을 강등할 수 있다 (사장이 둘일 때)'
);
select throws_ok($$select public.member_set_role(current_setting('t.oA')::uuid, 'admin')$$, 'P0001', 'last owner', '마지막 사장은 스스로 강등할 수 없다');
select throws_ok($$select public.member_remove(current_setting('t.oA')::uuid)$$, 'P0001', 'last owner', '마지막 사장은 제거할 수 없다');
select lives_ok(
  $$select public.member_set_perms(current_setting('t.oA')::uuid, '{"finance": false}')$$,
  '사장은 자기 덮어쓰기를 바꿀 수 있다'
);
select is(private.has_perm('finance'), true, '사장은 덮어쓰기가 거짓이어도 재무 권한이 있다');
select lives_ok(
  $$select public.member_set_perms(current_setting('t.cA')::uuid, '{"finance": true}')$$,
  '사장은 상담사에게 재무 권한을 줄 수 있다'
);
select lives_ok(
  $$select public.perm_set_delete('5e700001-0000-4000-8000-000000000001')$$,
  '사장은 상담사가 쓰는 세트를 지울 수 있다'
);
select tests.as_service();
select is((select perm_set_id from public.memberships where user_id = current_setting('t.cA')::uuid), null::uuid, '세트 삭제는 구성원의 perm_set_id만 비운다');
select is((select tenant_id from public.memberships where user_id = current_setting('t.cA')::uuid), current_setting('t.ta')::uuid, '세트 삭제는 구성원의 tenant_id를 건드리지 않는다');

-- 2-h. 상담사: 재무 덮어쓰기가 실제로 권한을 준다 (TS와 같은 우선순위)
select tests.as_user(current_setting('t.cA')::uuid);
select is(private.has_perm('finance'), true, '상담사는 사장이 준 재무 덮어쓰기를 가진다');
select is(private.has_perm('cost'), true, '상담사는 역할 기본값 비용 권한을 가진다');
select tests.as_service();

-- 3. 권한 세트 격리: 같은 업체 구성원만 본다
insert into public.perm_sets (tenant_id, name, perms) values (current_setting('t.tb')::uuid, 'b-extra', '{}');
select tests.as_user(current_setting('t.cBx')::uuid);
select is((select count(*) from public.perm_sets where tenant_id = current_setting('t.ta')::uuid), 0::bigint, '다른 업체 구성원은 업체 A 세트를 0건 본다');
select ok((select count(*) from public.perm_sets where tenant_id = current_setting('t.tb')::uuid) >= 1, '업체 B 구성원은 업체 B 세트를 본다');
select throws_ok($$insert into public.perm_sets (tenant_id, name) values (current_setting('t.tb')::uuid, 'direct')$$, '42501', null, '구성원은 perm_sets에 직접 쓸 수 없다');
select throws_ok($$update public.perm_sets set name = 'x'$$, '42501', null, '구성원은 perm_sets를 직접 고칠 수 없다');
select throws_ok($$delete from public.perm_sets$$, '42501', null, '구성원은 perm_sets를 직접 지울 수 없다');
select tests.as_service();

-- 4. 복합 외래키: 구성원의 세트는 같은 업체 세트여야 한다
select throws_ok(
  $$update public.memberships set perm_set_id = '5e700001-0000-4000-8000-000000000006' where user_id = current_setting('t.sA')::uuid$$,
  '23503', null, '다른 업체 세트는 구성원에게 붙일 수 없다 (복합 외래키)'
);

select * from finish();
rollback;
