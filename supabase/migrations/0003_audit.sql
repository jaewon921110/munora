-- 0003: 추가 전용 감사 기록과 구성원·권한 변경 기록
-- 감사 행은 RPC가 성공한 직후에만 쓰인다(private.audit). 표에는 쓰기 권한을 주지 않는다.
-- UPDATE·DELETE·TRUNCATE는 모든 역할(service_role·postgres 포함)에서 트리거가 막는다.
-- 0002는 수정하지 않는다. 구성원 RPC 여섯 개는 아래에서 create or replace로 같은 본문에 감사 호출만 더한다.

-- 감사 기록 표. actor는 auth.users를 참조하지 않는다(사용자 삭제가 추가 전용 트리거에 막히지 않게).
create table public.audit_log (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants (id),
  actor uuid,
  action text not null,
  entity text not null,
  entity_id text,
  detail jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);

-- 추가 전용: 행 단위 수정·삭제와 표 단위 비우기를 막는다
create function private.audit_block() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'audit log is append-only';
end;
$$;

create trigger audit_log_no_change
  before update or delete on public.audit_log
  for each row execute function private.audit_block();

create trigger audit_log_no_truncate
  before truncate on public.audit_log
  for each statement execute function private.audit_block();

-- 감사 기록 함수: actor는 호출자(auth.uid)다. RPC 안에서만 호출한다.
create function private.audit(p_tenant uuid, p_action text, p_entity text, p_entity_id text, p_detail jsonb)
returns void
language sql security definer set search_path = ''
as $$
  insert into public.audit_log (tenant_id, actor, action, entity, entity_id, detail)
  values (p_tenant, auth.uid(), p_action, p_entity, p_entity_id, coalesce(p_detail, '{}'::jsonb))
$$;

-- 감사 기록 표: 같은 업체이면서 settings 권한이 있는 사람만 읽는다. 쓰기는 정의자 함수로만.
alter table public.audit_log enable row level security;
revoke all on public.audit_log from public, anon, authenticated;
grant select on public.audit_log to authenticated;
create policy audit_log_select on public.audit_log
  for select to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and (select private.has_perm('settings'))
  );

-- 함수 권한: 감사 함수와 트리거 함수는 아무에게도 열지 않는다
revoke all on function private.audit(uuid, text, text, text, jsonb), private.audit_block()
from public, anon, authenticated;

-- 구성원 RPC 여섯 개: 0002 본문과 같고, 이전 값을 붙잡아 성공 직전에 감사 호출만 더했다.

-- 구성원의 역할 변경
create or replace function public.member_set_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_old public.memberships%rowtype;
  v_set jsonb;
  v_owners integer;
begin
  v_tenant := private.require_members();
  if p_role is null or p_role not in ('owner', 'admin', 'counselor', 'staff') then
    raise exception 'invalid role';
  end if;

  select * into v_old from public.memberships m
    where m.tenant_id = v_tenant and m.user_id = p_user for update;
  if not found then
    raise exception 'forbidden';
  end if;
  if private.covers_role(v_old.role) is not true or private.covers_role(p_role) is not true then
    raise exception 'forbidden';
  end if;

  if v_old.role = 'owner' and p_role <> 'owner' then
    select count(*) into v_owners from public.memberships m
      where m.tenant_id = v_tenant and m.role = 'owner';
    if v_owners <= 1 then
      raise exception 'last owner';
    end if;
  end if;

  v_set := private.set_perms(v_tenant, v_old.perm_set_id);
  perform private.assert_no_escalation(v_old.role, v_old.perms, v_set, p_role, v_old.perms, v_set);

  update public.memberships m set role = p_role
    where m.tenant_id = v_tenant and m.user_id = p_user;

  perform private.audit(v_tenant, 'member.role', 'membership', p_user::text,
    jsonb_build_object(
      'before', jsonb_build_object('role', v_old.role),
      'after', jsonb_build_object('role', p_role)));
end;
$$;

-- 구성원별 덮어쓰기 (객체 전체를 바꾼다. {} 이면 덮어쓰기 없음)
create or replace function public.member_set_perms(p_user uuid, p_perms jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_old public.memberships%rowtype;
  v_set jsonb;
begin
  v_tenant := private.require_members();
  perform private.assert_valid_perms(p_perms);

  select * into v_old from public.memberships m
    where m.tenant_id = v_tenant and m.user_id = p_user for update;
  if not found then
    raise exception 'forbidden';
  end if;
  if private.covers_role(v_old.role) is not true then
    raise exception 'forbidden';
  end if;

  v_set := private.set_perms(v_tenant, v_old.perm_set_id);
  perform private.assert_no_escalation(v_old.role, v_old.perms, v_set, v_old.role, p_perms, v_set);

  update public.memberships m set perms = p_perms
    where m.tenant_id = v_tenant and m.user_id = p_user;

  perform private.audit(v_tenant, 'member.perms', 'membership', p_user::text,
    jsonb_build_object(
      'before', jsonb_build_object('perms', v_old.perms),
      'after', jsonb_build_object('perms', p_perms)));
end;
$$;

-- 구성원에게 권한 세트를 붙이거나(같은 업체 세트만), null로 뗀다
create or replace function public.member_set_perm_set(p_user uuid, p_set_id uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_old public.memberships%rowtype;
  v_old_set jsonb;
  v_new_set jsonb := '{}'::jsonb;
begin
  v_tenant := private.require_members();

  select * into v_old from public.memberships m
    where m.tenant_id = v_tenant and m.user_id = p_user for update;
  if not found then
    raise exception 'forbidden';
  end if;

  if p_set_id is not null then
    select ps.perms into v_new_set from public.perm_sets ps
      where ps.tenant_id = v_tenant and ps.id = p_set_id;
    if not found then
      raise exception 'forbidden';
    end if;
  end if;

  if private.covers_role(v_old.role) is not true then
    raise exception 'forbidden';
  end if;

  v_old_set := private.set_perms(v_tenant, v_old.perm_set_id);
  perform private.assert_no_escalation(v_old.role, v_old.perms, v_old_set, v_old.role, v_old.perms, v_new_set);

  update public.memberships m set perm_set_id = p_set_id
    where m.tenant_id = v_tenant and m.user_id = p_user;

  perform private.audit(v_tenant, 'member.perm_set', 'membership', p_user::text,
    jsonb_build_object(
      'before', jsonb_build_object('perm_set_id', v_old.perm_set_id, 'perms', v_old_set),
      'after', jsonb_build_object('perm_set_id', p_set_id, 'perms', v_new_set)));
end;
$$;

-- 구성원 제거 (멤버십을 지우면 같은 세션에서도 바로 접근이 끊긴다)
create or replace function public.member_remove(p_user uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_old public.memberships%rowtype;
  v_owners integer;
begin
  v_tenant := private.require_members();

  select * into v_old from public.memberships m
    where m.tenant_id = v_tenant and m.user_id = p_user for update;
  if not found then
    raise exception 'forbidden';
  end if;
  if private.covers_role(v_old.role) is not true then
    raise exception 'forbidden';
  end if;

  if v_old.role = 'owner' then
    select count(*) into v_owners from public.memberships m
      where m.tenant_id = v_tenant and m.role = 'owner';
    if v_owners <= 1 then
      raise exception 'last owner';
    end if;
  end if;

  delete from public.memberships m
    where m.tenant_id = v_tenant and m.user_id = p_user;

  perform private.audit(v_tenant, 'member.remove', 'membership', p_user::text,
    jsonb_build_object(
      'before', jsonb_build_object('role', v_old.role, 'perms', v_old.perms, 'perm_set_id', v_old.perm_set_id),
      'after', null::jsonb));
end;
$$;

-- 권한 세트 저장 (p_id가 null이면 새로 만든다). 세트를 가진 구성원 모두에게 에스컬레이션 검사를 한다.
create or replace function public.perm_set_save(p_id uuid, p_name text, p_perms jsonb) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_id uuid;
  v_old_name text;
  v_old_perms jsonb;
  v_member record;
  v_key text;
begin
  v_tenant := private.require_members();
  if p_name is null or char_length(p_name) not between 1 and 40 then
    raise exception 'invalid name: 1-40 characters';
  end if;
  perform private.assert_valid_perms(p_perms);

  -- 세트에 든 참 키는 호출자가 모두 가져야 한다
  foreach v_key in array private.perm_keys() loop
    if coalesce(p_perms ->> v_key, '') = 'true' and private.has_perm(v_key) is not true then
      raise exception 'forbidden';
    end if;
  end loop;

  if p_id is null then
    if exists (select 1 from public.perm_sets ps where ps.tenant_id = v_tenant and ps.name = p_name) then
      raise exception 'name already used';
    end if;
    insert into public.perm_sets (tenant_id, name, perms)
      values (v_tenant, p_name, p_perms)
      returning id into v_id;

    perform private.audit(v_tenant, 'perm_set.save', 'perm_set', v_id::text,
      jsonb_build_object(
        'before', null::jsonb,
        'after', jsonb_build_object('name', p_name, 'perms', p_perms)));
    return v_id;
  end if;

  select ps.name, ps.perms into v_old_name, v_old_perms from public.perm_sets ps
    where ps.tenant_id = v_tenant and ps.id = p_id for update;
  if not found then
    raise exception 'forbidden';
  end if;
  if exists (select 1 from public.perm_sets ps
             where ps.tenant_id = v_tenant and ps.name = p_name and ps.id <> p_id) then
    raise exception 'name already used';
  end if;

  for v_member in
    select m.role, m.perms from public.memberships m
      where m.tenant_id = v_tenant and m.perm_set_id = p_id
  loop
    if private.covers_role(v_member.role) is not true then
      raise exception 'forbidden';
    end if;
    perform private.assert_no_escalation(v_member.role, v_member.perms, v_old_perms, v_member.role, v_member.perms, p_perms);
  end loop;

  update public.perm_sets ps set name = p_name, perms = p_perms
    where ps.tenant_id = v_tenant and ps.id = p_id;

  perform private.audit(v_tenant, 'perm_set.save', 'perm_set', p_id::text,
    jsonb_build_object(
      'before', jsonb_build_object('name', v_old_name, 'perms', v_old_perms),
      'after', jsonb_build_object('name', p_name, 'perms', p_perms)));
  return p_id;
end;
$$;

-- 권한 세트 삭제. 세트를 쓰는 구성원의 유효 권한이 켜지면 호출자가 그 키를 가져야 한다.
create or replace function public.perm_set_delete(p_id uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_name text;
  v_perms jsonb;
  v_member record;
begin
  v_tenant := private.require_members();

  select ps.name, ps.perms into v_name, v_perms from public.perm_sets ps
    where ps.tenant_id = v_tenant and ps.id = p_id for update;
  if not found then
    raise exception 'forbidden';
  end if;

  for v_member in
    select m.role, m.perms from public.memberships m
      where m.tenant_id = v_tenant and m.perm_set_id = p_id
  loop
    if private.covers_role(v_member.role) is not true then
      raise exception 'forbidden';
    end if;
    perform private.assert_no_escalation(v_member.role, v_member.perms, v_perms, v_member.role, v_member.perms, '{}'::jsonb);
  end loop;

  delete from public.perm_sets ps
    where ps.tenant_id = v_tenant and ps.id = p_id;

  perform private.audit(v_tenant, 'perm_set.delete', 'perm_set', p_id::text,
    jsonb_build_object(
      'before', jsonb_build_object('name', v_name, 'perms', v_perms),
      'after', null::jsonb));
end;
$$;
