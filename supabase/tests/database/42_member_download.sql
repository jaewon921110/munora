-- ZIP 내려받기 권한(download)만 켜고 끈다 (0041)
begin;
select no_plan();
set local client_min_messages = warning;

select set_config('t.owner', tests.make_user('mdl-owner@mdl.test')::text, true);
select set_config('t.staff', tests.make_user('mdl-staff@mdl.test')::text, true);
insert into public.tenants (name, slug) values ('내려받기 업체', 'mdl-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'mdl-co'), true);
insert into public.memberships (tenant_id, user_id, role, perms) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner', '{}'),
  (current_setting('t.co')::uuid, current_setting('t.staff')::uuid, 'staff', '{"crew":true}');

create function pg_temp.perms() returns jsonb
language sql security definer
as $$ select m.perms from public.memberships m where m.user_id = current_setting('t.staff')::uuid $$;
grant execute on function pg_temp.perms() to authenticated;

select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok(format('select public.member_set_download(%L, true)', current_setting('t.staff')), '사장은 ZIP 권한을 켠다');
select is(pg_temp.perms(), '{"crew":true,"download":true}'::jsonb, '다른 덮어쓰기는 그대로다');
select lives_ok(format('select public.member_set_download(%L, false)', current_setting('t.staff')), '끈다');
select is(pg_temp.perms(), '{"crew":true}'::jsonb, '역할 기본값과 같으면 덮어쓰기를 남기지 않는다');

-- 역할이 이미 주는 권한은 false를 남겨야 꺼진다
reset role;
update public.memberships set role = 'admin' where user_id = current_setting('t.staff')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok(format('select public.member_set_download(%L, false)', current_setting('t.staff')), '관리자의 ZIP 권한을 끈다');
select is(pg_temp.perms(), '{"crew":true,"download":false}'::jsonb, '관리자는 false를 남긴다');

reset role;
update public.memberships set role = 'staff', perms = '{}' where user_id = current_setting('t.staff')::uuid;
select tests.as_user(current_setting('t.staff')::uuid);
select throws_ok(format('select public.member_set_download(%L, true)', current_setting('t.staff')), 'P0001', 'forbidden', '구성원 관리 권한이 없으면 거부한다');

reset role;
select ok(not has_function_privilege('anon', 'public.member_set_download(uuid,boolean)', 'EXECUTE'), 'anon은 실행할 수 없다');
select ok(has_function_privilege('authenticated', 'public.member_set_download(uuid,boolean)', 'EXECUTE'), 'authenticated는 실행할 수 있다');

select * from finish();
rollback;
