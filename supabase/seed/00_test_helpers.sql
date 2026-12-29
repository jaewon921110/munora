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

-- 가격표 버전 한 개를 보장한다(없으면 seq 다음 값·빈 문서). 격리 시험이 B 사용자로도 부르므로 definer다.
create or replace function tests.ensure_price_version(p_tenant uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  select v.id into v_id from public.price_list_versions v
  where v.tenant_id = p_tenant order by v.seq desc limit 1;
  if v_id is null then
    insert into public.price_list_versions (tenant_id, seq, doc)
    values (p_tenant, (select coalesce(max(v.seq), 0) + 1 from public.price_list_versions v where v.tenant_id = p_tenant), '{}'::jsonb)
    returning id into v_id;
  end if;
  return v_id;
end;
$$;

revoke all on function tests.ensure_price_version(uuid) from public, anon;
grant execute on function tests.ensure_price_version(uuid) to authenticated;

-- 상담 한 건과 빈 초안 견적안 한 건을 세션(postgres) 역할에서 만든다. 견적안 id를 돌려준다.
create or replace function tests.make_quote(p_tenant uuid)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_consult uuid;
  v_id uuid;
begin
  v_consult := tests.make_consult(p_tenant);
  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
  values (p_tenant, v_consult, tests.ensure_price_version(p_tenant),
          '{"doors":[],"areaId":null,"custom":[],"discountPct":0}', gen_random_uuid())
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function tests.make_quote(uuid) from public, anon, authenticated, service_role;

-- 견적안 한 건과 그 서명본 한 건을 세션(postgres) 역할에서 만든다. 서명본 id를 돌려준다.
create or replace function tests.make_signature(p_tenant uuid)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_quote uuid;
  v_id uuid;
begin
  v_quote := tests.make_quote(p_tenant);
  insert into public.quote_signatures (tenant_id, quote_id, signed_by, signer_name, signature_png, snapshot, doc_html, supplier)
  values (p_tenant, v_quote, gen_random_uuid(), 'iso', 'data:image/png;base64,iVBORw0KGgo=', '{}'::jsonb, '', '{}'::jsonb)
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function tests.make_signature(uuid) from public, anon, authenticated, service_role;

-- 상담 한 건과 그 상담의 사진 한 장을 세션(postgres) 역할에서 만든다. 상담 id를 돌려준다(날짜 메모 격리 시험용).
create or replace function tests.make_photo_consult(p_tenant uuid)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_consult uuid;
begin
  v_consult := tests.make_consult(p_tenant);
  insert into public.consult_photos (tenant_id, consult_id, width, height, created_by)
  values (p_tenant, v_consult, 1, 1, gen_random_uuid());
  return v_consult;
end;
$$;

revoke all on function tests.make_photo_consult(uuid) from public, anon, authenticated, service_role;

-- 상담 한 건과 그 상담의 사진 한 장, 같은 상담의 견적안 한 건을 세션(postgres) 역할에서 만든다. 상담 id를 돌려준다(문 합성 격리 시험용).
create or replace function tests.make_composite_consult(p_tenant uuid)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_consult uuid;
begin
  v_consult := tests.make_consult(p_tenant);
  insert into public.consult_photos (tenant_id, consult_id, width, height, created_by)
  values (p_tenant, v_consult, 1, 1, gen_random_uuid());
  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
  values (p_tenant, v_consult, tests.ensure_price_version(p_tenant),
          '{"doors":[],"areaId":null,"custom":[],"discountPct":0}', gen_random_uuid());
  return v_consult;
end;
$$;

revoke all on function tests.make_composite_consult(uuid) from public, anon, authenticated, service_role;
-- 시공을 마친 상담 한 건(AS 이력 격리 시험용). 트리거를 잠깐 끄고 완료일을 채운다.
create or replace function tests.make_done_consult(p_tenant uuid)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_consult uuid;
begin
  v_consult := tests.make_consult(p_tenant);
  alter table public.consults disable trigger user;
  update public.consults set status = 'done', done_on = date '2026-01-01' where id = v_consult;
  alter table public.consults enable trigger user;
  return v_consult;
end;
$$;

revoke all on function tests.make_done_consult(uuid) from public, anon, authenticated, service_role;
