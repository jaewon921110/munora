begin;
select plan(71);

-- 0. 시험 데이터: 사용자는 세션(postgres) 역할에서 만든다
select set_config('t.a', tests.make_user('a@aa.test')::text, true);
select set_config('t.a2', tests.make_user('a2@aa.test')::text, true);
select set_config('t.b', tests.make_user('b@bb.test')::text, true);
select set_config('t.c', tests.make_user('c@none.test')::text, true);

insert into public.tenants (name, slug) values ('AA 업체', 'aa-co'), ('BB 업체', 'bb-co');
select set_config('t.aa', (select id from public.tenants where slug = 'aa-co')::text, true);
select set_config('t.bb', (select id from public.tenants where slug = 'bb-co')::text, true);

insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.aa')::uuid, current_setting('t.a')::uuid, 'owner'),
  (current_setting('t.aa')::uuid, current_setting('t.a2')::uuid, 'staff'),
  (current_setting('t.bb')::uuid, current_setting('t.b')::uuid, 'owner');

-- 1. 표, RLS, 기본값, 제약 (세션 역할)
select has_table('public', 'tenants', 'tenants 표가 있다');
select has_table('public', 'profiles', 'profiles 표가 있다');
select has_table('public', 'memberships', 'memberships 표가 있다');
select has_table('public', 'platform_admins', 'platform_admins 표가 있다');
select is(
  (select count(*) from pg_class c
    where c.oid in ('public.tenants'::regclass, 'public.profiles'::regclass,
                    'public.memberships'::regclass, 'public.platform_admins'::regclass)
      and c.relrowsecurity),
  4::bigint,
  '네 표 모두 RLS가 켜져 있다'
);

insert into public.tenants (name, slug) values ('TZ 업체', 'tz-co');
select is((select timezone from public.tenants where slug = 'tz-co'), 'Asia/Seoul', '업체 기본 시간대는 Asia/Seoul');
select is((select status from public.tenants where slug = 'tz-co'), 'trial', '업체 기본 상태는 trial');

select throws_ok($$insert into public.tenants (name, slug) values ('', 'empty-name')$$, '23514', null, '이름 빈 문자열은 거부');
select throws_ok($$insert into public.tenants (name, slug) values (repeat('a', 61), 'long-name')$$, '23514', null, '이름 61자는 거부');
select throws_ok($$insert into public.tenants (name, slug) values ('   ', 'blank-name')$$, '23514', null, '공백만 있는 이름은 거부');
select throws_ok($$insert into public.tenants (name, slug) values ('a' || repeat(' ', 60), 'padded-name')$$, '23514', null, '글자 뒤에 공백 60개가 붙은 이름은 전체 길이 61자로 거부');
select throws_ok($$insert into public.tenants (name, slug) values ('x', 'AA')$$, '23514', null, '대문자 slug는 거부');
select throws_ok($$insert into public.tenants (name, slug) values ('x', 'a b')$$, '23514', null, '공백 slug는 거부');
select throws_ok($$insert into public.tenants (name, slug) values ('x', 'admin')$$, '23514', null, '예약어 admin은 거부');
select throws_ok($$insert into public.tenants (name, slug) values ('x', 'api')$$, '23514', null, '예약어 api는 거부');
select throws_ok($$insert into public.tenants (name, slug, status) values ('x', 'bad-status', 'bogus')$$, '23514', null, '허용되지 않은 status는 거부');
select throws_ok(
  $$insert into public.memberships (tenant_id, user_id, role) values (current_setting('t.bb')::uuid, current_setting('t.c')::uuid, 'boss')$$,
  '23514', null, '허용되지 않은 role은 거부'
);
select throws_ok(
  $$insert into public.memberships (tenant_id, user_id, role) values (current_setting('t.bb')::uuid, current_setting('t.a')::uuid, 'staff')$$,
  '23505', null, '같은 사용자에게 두 번째 멤버십은 unique 위반'
);

-- 함수 존재와 속성 (private 스키마, security definer, stable, search_path 고정)
select has_function('private', 'current_tenant', 'private.current_tenant() 함수가 있다');
select has_function('private', 'my_role', 'private.my_role() 함수가 있다');
select has_function('private', 'is_platform_admin', 'private.is_platform_admin() 함수가 있다');
select is(
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'private'
      and p.proname in ('current_tenant', 'my_role', 'is_platform_admin')
      and p.prosecdef and p.provolatile = 's'
      and array_to_string(p.proconfig, ',') like '%search_path=%'),
  3::bigint,
  '세 함수 모두 security definer, stable, search_path 고정'
);

-- 권한 경계: private 스키마와 함수는 authenticated만 쓴다
select ok(has_schema_privilege('authenticated', 'private', 'USAGE'), 'authenticated는 private 스키마 usage를 가진다');
select ok(not has_schema_privilege('anon', 'private', 'USAGE'), 'anon은 private 스키마 usage가 없다');
select is(
  (select count(*) from (values ('private.current_tenant()'), ('private.my_role()'), ('private.is_platform_admin()')) f(sig)
    where has_function_privilege('anon', f.sig, 'EXECUTE')),
  0::bigint,
  'anon은 private 함수를 실행할 수 없다'
);
select is(
  (select count(*) from (values ('private.current_tenant()'), ('private.my_role()'), ('private.is_platform_admin()')) f(sig)
    where has_function_privilege('authenticated', f.sig, 'EXECUTE')),
  3::bigint,
  'authenticated는 private 함수 3개를 실행할 수 있다'
);

-- 표 권한 행렬: authenticated는 tenants·memberships·profiles select만, anon은 아무것도 없다
select is(
  (select count(*) from (values ('public.tenants'), ('public.memberships'), ('public.profiles'), ('public.platform_admins')) t(n),
    unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p(priv)
    where has_table_privilege('authenticated', t.n, p.priv)),
  3::bigint,
  'authenticated 표 권한은 select 3건뿐이다(쓰기·platform_admins 없음)'
);
select is(
  (select count(*) from (values ('public.tenants'), ('public.memberships'), ('public.profiles'), ('public.platform_admins')) t(n),
    unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p(priv)
    where has_table_privilege('anon', t.n, p.priv)),
  0::bigint,
  'anon은 네 표에 어떤 권한도 없다'
);
select is(
  (select count(*) from unnest(array['id', 'created_at']) c(col)
    where has_column_privilege('authenticated', 'public.profiles', c.col, 'UPDATE')),
  0::bigint,
  'profiles의 id·created_at은 UPDATE 불가'
);
select ok(
  has_column_privilege('authenticated', 'public.profiles', 'display_name', 'UPDATE'),
  'profiles.display_name만 UPDATE 가능'
);

-- 1-b. 기본 권한 회귀 방지: 이후 마이그레이션이 만든 표·시퀀스·함수가 anon/authenticated/PUBLIC에 열리지 않아야 한다
-- probe_nobody는 아무 권한도 받지 않은 임의 역할이며, PUBLIC 권한 상속까지 함께 확인한다
create role probe_nobody;
create table public.probe_t (id int);
create sequence public.probe_seq;
create function public.probe_pub() returns int language sql as $$ select 1 $$;
create function private.probe_priv() returns int language sql as $$ select 1 $$;
select is(
  (select count(*) from (values ('anon'), ('authenticated'), ('probe_nobody')) r(role),
    unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE']) p(priv)
    where has_table_privilege(r.role, 'public.probe_t', p.priv)),
  0::bigint,
  '새 표는 anon·authenticated·PUBLIC에 권한이 없다'
);
select is(
  (select count(*) from (values ('anon'), ('authenticated'), ('probe_nobody')) r(role),
    unnest(array['USAGE', 'SELECT', 'UPDATE']) p(priv)
    where has_sequence_privilege(r.role, 'public.probe_seq', p.priv)),
  0::bigint,
  '새 시퀀스는 anon·authenticated·PUBLIC에 권한이 없다'
);
select is(
  (select count(*) from (values ('anon'), ('authenticated'), ('probe_nobody')) r(role)
    where has_function_privilege(r.role, 'public.probe_pub()', 'EXECUTE')),
  0::bigint,
  '새 public 함수는 anon·authenticated·PUBLIC이 실행할 수 없다'
);
select is(
  (select count(*) from (values ('anon'), ('authenticated'), ('probe_nobody')) r(role)
    where has_function_privilege(r.role, 'private.probe_priv()', 'EXECUTE')),
  0::bigint,
  '새 private 함수는 anon·authenticated·PUBLIC이 실행할 수 없다'
);

-- 2. anon: 네 표 모두 select 거부
select tests.as_anon();
select throws_ok($$select count(*) from public.tenants$$, '42501', null, 'anon은 tenants를 select할 수 없다');
select throws_ok($$select count(*) from public.memberships$$, '42501', null, 'anon은 memberships를 select할 수 없다');
select throws_ok($$select count(*) from public.profiles$$, '42501', null, 'anon은 profiles를 select할 수 없다');
select throws_ok($$select count(*) from public.platform_admins$$, '42501', null, 'anon은 platform_admins를 select할 수 없다');

-- 3. 사용자 A (aa-co owner, 구성원 2명)
select tests.as_user(current_setting('t.a')::uuid);
select is((select count(*) from public.tenants), 1::bigint, 'A는 자기 업체 1곳만 본다');
select is((select count(*) from public.memberships), 2::bigint, 'A는 aa-co 구성원 2명을 본다');
select is((select count(*) from public.memberships where tenant_id = current_setting('t.bb')::uuid), 0::bigint, 'A는 bb-co 멤버십을 보지 못한다');
select is((select count(*) from public.profiles), 2::bigint, 'A는 같은 업체 구성원 프로필 2건을 본다');
select is((select count(*) from public.profiles where id = current_setting('t.b')::uuid), 0::bigint, 'A는 타 업체 프로필을 보지 못한다');
select is(private.current_tenant(), current_setting('t.aa')::uuid, 'A의 현재 업체는 aa-co');
select is(private.my_role(), 'owner', 'A의 역할은 owner');
select ok(not private.is_platform_admin(), 'A는 플랫폼 운영자가 아니다');

select lives_ok(
  $$update public.profiles set display_name = '에이' where id = current_setting('t.a')::uuid$$,
  'A는 자기 프로필 display_name을 고칠 수 있다'
);
select is((select display_name from public.profiles where id = current_setting('t.a')::uuid), '에이', '자기 프로필 display_name 변경이 반영된다');

select throws_ok($$insert into public.tenants (name, slug) values ('x', 'new-co')$$, '42501', null, 'authenticated는 tenants를 insert할 수 없다');
select throws_ok($$update public.tenants set name = 'x'$$, '42501', null, 'authenticated는 tenants를 update할 수 없다');
select throws_ok($$delete from public.tenants$$, '42501', null, 'authenticated는 tenants를 delete할 수 없다');
select throws_ok(
  $$insert into public.memberships (tenant_id, user_id, role) values (current_setting('t.aa')::uuid, current_setting('t.c')::uuid, 'staff')$$,
  '42501', null, 'authenticated는 memberships를 insert할 수 없다'
);
select throws_ok($$update public.memberships set role = 'admin'$$, '42501', null, 'authenticated는 memberships를 update할 수 없다');
select throws_ok($$delete from public.memberships$$, '42501', null, 'authenticated는 memberships를 delete할 수 없다');
select throws_ok($$update public.profiles set created_at = now()$$, '42501', null, 'profiles.created_at은 수정할 수 없다');
select throws_ok(
  $$update public.profiles set id = gen_random_uuid() where id = current_setting('t.a')::uuid$$,
  '42501', null, 'profiles.id는 수정할 수 없다'
);
select throws_ok($$insert into public.profiles (id) values (gen_random_uuid())$$, '42501', null, 'authenticated는 profiles를 insert할 수 없다');
select throws_ok($$delete from public.profiles$$, '42501', null, 'authenticated는 profiles를 delete할 수 없다');
-- A가 구성원 A2의 프로필 갱신을 시도한다: 오류 없이 0행이어야 하며, 결과는 6단계에서 확인
select lives_ok(
  $$update public.profiles set display_name = 'hacked' where id = current_setting('t.a2')::uuid$$,
  '타인 프로필 갱신 시도는 오류 없이 걸러진다'
);

-- 4. 사용자 B (bb-co owner): aa-co와 분리되어 있다
select tests.as_user(current_setting('t.b')::uuid);
select is((select count(*) from public.memberships where tenant_id = current_setting('t.aa')::uuid), 0::bigint, 'B는 aa-co 멤버십을 0건 본다');
select throws_ok(
  $$insert into public.memberships (tenant_id, user_id, role) values (current_setting('t.aa')::uuid, current_setting('t.c')::uuid, 'staff')$$,
  '42501', null, 'B는 aa-co에 멤버십을 추가할 수 없다'
);

-- 5. 사용자 C (멤버십 없음): 어떤 표도 타인 행을 보지 못한다
select tests.as_user(current_setting('t.c')::uuid);
select ok(private.current_tenant() is null, '멤버십 없는 사용자의 current_tenant는 null');
select is((select count(*) from public.tenants), 0::bigint, '멤버십 없는 사용자는 tenants 0건');
select is((select count(*) from public.memberships), 0::bigint, '멤버십 없는 사용자는 memberships 0건');
select is((select count(*) from public.profiles where id <> current_setting('t.c')::uuid), 0::bigint, '멤버십 없는 사용자는 타인 프로필 0건');
select is((select count(*) from public.profiles), 1::bigint, '멤버십 없는 사용자는 자기 프로필 1건만 본다');

-- 6. 멤버십 삭제 직후 같은 세션에서 업체가 보이지 않는다 (Review Focus 3)
select tests.as_service();
select is((select display_name from public.profiles where id = current_setting('t.a2')::uuid), null::text, 'A가 A2 프로필을 바꾸지 못했다');
insert into public.memberships (tenant_id, user_id, role) values (current_setting('t.aa')::uuid, current_setting('t.c')::uuid, 'owner');
delete from public.memberships where user_id = current_setting('t.a')::uuid;
select tests.as_user(current_setting('t.a')::uuid);
select is((select count(*) from public.tenants), 0::bigint, '멤버십 삭제 직후 같은 세션에서 tenants 0건');
select ok(private.current_tenant() is null, '멤버십 삭제 후 current_tenant는 null');

-- 7. 플랫폼 운영자는 모든 업체를 본다
select tests.as_service();
insert into public.platform_admins (user_id) values (current_setting('t.c')::uuid);
select tests.as_user(current_setting('t.c')::uuid);
select is((select count(*) from public.tenants), 3::bigint, '플랫폼 운영자는 시험 업체 3곳 전부를 본다');
select ok(private.is_platform_admin(), '플랫폼 운영자 판별이 참이다');

select * from finish();
rollback;
