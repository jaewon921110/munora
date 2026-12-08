-- 이 파일은 로컬 데이터베이스 전용이다. --include-seed로 원격에 적용하지 말 것.
-- pgTAP 시험 도우미. 시드 파일에서만 정의한다(마이그레이션 금지).
-- 역할 전환 함수는 호출자의 역할(authenticated/anon)에서도 동작해야 하므로
-- security invoker로 두고, auth.users 삽입이 필요한 make_user만 security definer로 둔다.

create schema if not exists tests;

grant usage on schema tests to anon, authenticated, service_role;

-- 최소 사용자 행을 만든다(이미 있으면 기존 id를 돌려준다). 세션(postgres) 역할 전용이다.
create or replace function tests.make_user(p_email text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select u.id into v_id from auth.users u where u.email = p_email;
  if v_id is null then
    v_id := gen_random_uuid();
    insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at, created_at, updated_at)
    values (
      v_id,
      '00000000-0000-0000-0000-000000000000',
      'authenticated',
      'authenticated',
      p_email,
      now(),
      now(),
      now()
    );
  end if;

  -- Task 3 이후 public.profiles가 있으면 같은 id로 행을 만든다.
  if to_regclass('public.profiles') is not null then
    execute 'insert into public.profiles (id) values ($1) on conflict (id) do nothing' using v_id;
  end if;

  return v_id;
end;
$$;

-- authenticated 역할로 전환하고 JWT sub를 사용자 id로 설정한다.
create or replace function tests.as_user(p_user uuid)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  set local role authenticated;
  perform set_config(
    'request.jwt.claims',
    json_build_object('sub', p_user, 'role', 'authenticated')::text,
    true
  );
end;
$$;

-- anon 역할로 전환한다.
create or replace function tests.as_anon()
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  set local role anon;
  perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
end;
$$;

-- 원래 세션 역할로 되돌린다(service 권한 확보용).
-- 세션 사용자(session_user)가 postgres일 때만 동작한다. PostgREST 등 다른 세션 사용자는 거부된다.
create or replace function tests.as_service()
returns void
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if session_user <> 'postgres' then
    raise exception 'as_service requires the postgres session';
  end if;
  reset role;
  perform set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
end;
$$;

-- make_user는 어떤 API/시험 역할에도 노출하지 않는다(auth.users 삽입 권한을 가진 정의자 함수).
revoke all on function tests.make_user(text) from public, anon, authenticated, service_role;

-- 역할 전환 도우미만 명시적으로 부여한다(향후 도우미는 기본 노출되지 않음).
grant execute on function tests.as_user(uuid) to anon, authenticated, service_role;
grant execute on function tests.as_anon() to anon, authenticated, service_role;
grant execute on function tests.as_service() to anon, authenticated, service_role;

-- 상담 한 건(open)을 세션(postgres) 역할에서 만든다. 작성자는 p_created_by로 직접 준다(auth.uid()가 null이므로).
create or replace function tests.make_consult(p_tenant uuid, p_created_by uuid default gen_random_uuid())
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_id uuid;
begin
  insert into public.consults (tenant_id, customer_name, created_by)
  values (p_tenant, 'iso', p_created_by)
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function tests.make_consult(uuid, uuid) from public, anon, authenticated, service_role;
