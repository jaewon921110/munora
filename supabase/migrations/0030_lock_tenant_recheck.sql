-- 0030: 업체 잠금 뒤 호출자의 업체를 다시 확인한다 (require_members, require_settings)
-- create or replace는 기존 실행 권한(grant)을 유지한다.

create or replace function private.require_members() returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  v_status text;
begin
  if v_tenant is null then
    raise exception 'forbidden';
  end if;
  select t.status into v_status from public.tenants t where t.id = v_tenant for update;
  if private.current_tenant() is distinct from v_tenant
     or v_status = 'suspended' or private.has_perm('members') is not true then
    raise exception 'forbidden';
  end if;
  return v_tenant;
end;
$$;

create or replace function private.require_settings() returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  v_status text;
begin
  if v_tenant is null then
    raise exception 'forbidden';
  end if;
  select t.status into v_status from public.tenants t where t.id = v_tenant for update;
  if private.current_tenant() is distinct from v_tenant
     or v_status = 'suspended' or private.can_read_pricing() is not true then
    raise exception 'forbidden';
  end if;
  return v_tenant;
end;
$$;
