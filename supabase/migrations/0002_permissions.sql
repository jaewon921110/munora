-- 0002: 권한 틀(역할 기본값 · 사람별 덮어쓰기 · 권한 세트)과 구성원 관리 함수
-- 역할·권한의 쓰기 경로는 아래 RPC 여섯 개뿐이다. 표에는 직접 쓰기 권한을 주지 않는다.
-- 유효 권한 우선순위: 사장은 항상 참 > 사람별 덮어쓰기 > 권한 세트 > 역할 기본값.
-- 동시성: RPC는 먼저 업체 행을 for update로 잠가 같은 업체의 구성원·세트 변경을 한 줄로 세운다.
--   잠금 뒤의 문장마다 READ COMMITTED에서 새 스냅샷을 쓰므로, 먼저 끝난 강등이 다음 호출의 사장 수에 보인다.

-- 권한 세트: 업체 안에서만 의미가 있다
create table public.perm_sets (
  tenant_id uuid not null references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  name text not null,
  perms jsonb not null default '{}'::jsonb,
  primary key (tenant_id, id),
  unique (tenant_id, name),
  constraint perm_sets_name_len check (char_length(name) between 1 and 40),
  constraint perm_sets_perms_object check (jsonb_typeof(perms) = 'object')
);

alter table public.memberships
  add constraint memberships_perms_object check (jsonb_typeof(perms) = 'object');

-- 세트 삭제 시 구성원의 perm_set_id만 비운다 (tenant_id는 그대로 둔다)
alter table public.memberships
  add constraint memberships_perm_set_fk
  foreign key (tenant_id, perm_set_id)
  references public.perm_sets (tenant_id, id)
  on delete set null (perm_set_id);

create index memberships_perm_set_idx on public.memberships (tenant_id, perm_set_id);

-- 권한 키 (순서 고정). scripts/check-perm-keys.ts가 이 구간의 키 목록을 TS와 비교한다.
-- perm-keys:begin
create function private.perm_keys() returns text[]
language sql immutable security definer set search_path = ''
as $$
  select array['cost', 'sign', 'end_consult', 'end_done', 'reopen', 'delete', 'delete_signed', 'crew', 'view_all', 'edit_all', 'members', 'settings', 'stats', 'finance']::text[]
$$;
-- perm-keys:end

-- 역할 기본값. 사장·관리자는 전부, 상담사는 상담·삭제·비용·서명·재개·배정 6개, 영업팀은 없음.
create function private.role_perm(p_role text, p_key text) returns boolean
language sql immutable security definer set search_path = ''
as $$
  select coalesce(
    coalesce(p_key = any (private.perm_keys()), false)
    and coalesce(
      case
        when p_role = 'owner' then true
        when p_role = 'admin' then true
        when p_role = 'counselor' then p_key = any (array['cost', 'sign', 'end_consult', 'reopen', 'delete', 'crew'])
        else false
      end,
      false),
    false)
$$;

-- 한 구성원의 유효 권한 (순수 함수: 사장 > 덮어쓰기 > 세트 > 역할 기본값)
-- 불리언이 아닌 값은 없는 것으로 보고 다음 단계로 넘어간다. 없는 키는 거짓.
create function private.eff_perm(p_role text, p_override jsonb, p_set jsonb, p_key text) returns boolean
language sql immutable security definer set search_path = ''
as $$
  select coalesce(
    coalesce(p_key = any (private.perm_keys()), false)
    and coalesce(
      case
        when p_role = 'owner' then true
        when jsonb_typeof(p_override -> p_key) = 'boolean' then (p_override ->> p_key) = 'true'
        when jsonb_typeof(p_set -> p_key) = 'boolean' then (p_set ->> p_key) = 'true'
        else private.role_perm(p_role, p_key)
      end,
      false),
    false)
$$;

-- 권한 세트의 내용 (세트가 없으면 빈 객체)
create function private.set_perms(p_tenant uuid, p_set uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select ps.perms from public.perm_sets ps where ps.tenant_id = p_tenant and ps.id = p_set),
    '{}'::jsonb)
$$;

-- 호출자 본인의 유효 권한 (멤버십이 없으면 거짓, 항상 참 또는 거짓)
create function private.has_perm(p_key text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select private.eff_perm(m.role, m.perms, private.set_perms(m.tenant_id, m.perm_set_id), p_key)
       from public.memberships m
      where m.user_id = auth.uid()),
    false)
$$;

-- 호출자의 역할이 대상 역할을 바꿀 자격이 있는지. 사장은 전부, 관리자는 상담사·영업팀만.
create function private.covers_role(p_target text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    case private.my_role()
      when 'owner' then p_target in ('owner', 'admin', 'counselor', 'staff')
      when 'admin' then p_target in ('counselor', 'staff')
      else false
    end,
    false)
$$;

-- 덮어쓰기·세트 내용 검사: 객체이고, 키는 권한 키 목록이고, 값은 불리언이어야 한다
create function private.assert_valid_perms(p_perms jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_key text;
  v_value jsonb;
begin
  if p_perms is null or jsonb_typeof(p_perms) <> 'object' then
    raise exception 'invalid perms: must be an object';
  end if;
  for v_key, v_value in select e.key, e.value from jsonb_each(p_perms) as e loop
    if not (v_key = any (private.perm_keys())) then
      raise exception 'invalid perms: unknown key %', v_key;
    end if;
    if jsonb_typeof(v_value) is distinct from 'boolean' then
      raise exception 'invalid perms: values must be boolean';
    end if;
  end loop;
end;
$$;

-- 에스컬레이션 차단: 변경 뒤 참이 된 키가 있는데 호출자가 그 키를 가지고 있지 않으면 거부한다
create function private.assert_no_escalation(
  p_old_role text, p_old_override jsonb, p_old_set jsonb,
  p_new_role text, p_new_override jsonb, p_new_set jsonb
) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_key text;
begin
  foreach v_key in array private.perm_keys() loop
    if private.eff_perm(p_old_role, p_old_override, p_old_set, v_key) is not true
       and private.eff_perm(p_new_role, p_new_override, p_new_set, v_key) is true
       and private.has_perm(v_key) is not true then
      raise exception 'forbidden';
    end if;
  end loop;
end;
$$;

-- 모든 RPC의 첫 단계: 호출자 업체를 찾고, 업체 행을 잠그고, 호출자가 members 권한을 가졌는지 확인한다
-- 호출자가 없으면(멤버십 없음·익명) forbidden. 잠금 뒤에 권한을 확인하므로 동시에 제거돼도 통과하지 못한다.
create function private.require_members() returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
begin
  if v_tenant is null then
    raise exception 'forbidden';
  end if;
  perform 1 from public.tenants t where t.id = v_tenant for update;
  if private.has_perm('members') is not true then
    raise exception 'forbidden';
  end if;
  return v_tenant;
end;
$$;

-- 구성원의 역할 변경
create function public.member_set_role(p_user uuid, p_role text) returns void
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
end;
$$;

-- 구성원별 덮어쓰기 (객체 전체를 바꾼다. {} 이면 덮어쓰기 없음)
create function public.member_set_perms(p_user uuid, p_perms jsonb) returns void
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
end;
$$;

-- 구성원에게 권한 세트를 붙이거나(같은 업체 세트만), null로 뗀다
create function public.member_set_perm_set(p_user uuid, p_set_id uuid) returns void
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
end;
$$;

-- 구성원 제거 (멤버십을 지우면 같은 세션에서도 바로 접근이 끊긴다)
create function public.member_remove(p_user uuid) returns void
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
end;
$$;

-- 권한 세트 저장 (p_id가 null이면 새로 만든다). 세트를 가진 구성원 모두에게 에스컬레이션 검사를 한다.
create function public.perm_set_save(p_id uuid, p_name text, p_perms jsonb) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_id uuid;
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
    return v_id;
  end if;

  select ps.perms into v_old_perms from public.perm_sets ps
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
  return p_id;
end;
$$;

-- 권한 세트 삭제. 세트를 쓰는 구성원의 유효 권한이 켜지면 호출자가 그 키를 가져야 한다.
create function public.perm_set_delete(p_id uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_perms jsonb;
  v_member record;
begin
  v_tenant := private.require_members();

  select ps.perms into v_perms from public.perm_sets ps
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
end;
$$;

-- 권한 세트 표: 같은 업체 구성원만 읽는다. 쓰기는 RPC로만.
alter table public.perm_sets enable row level security;
revoke all on public.perm_sets from public, anon, authenticated;
grant select on public.perm_sets to authenticated;
create policy perm_sets_select on public.perm_sets
  for select to authenticated
  using (tenant_id = (select private.current_tenant()));

-- 함수 권한: 내부 함수는 아무에게도 열지 않는다(RPC는 definer로 실행). has_perm만 호출자 본인 용으로 연다.
revoke all on function
  private.perm_keys(), private.role_perm(text, text), private.eff_perm(text, jsonb, jsonb, text),
  private.set_perms(uuid, uuid), private.has_perm(text), private.covers_role(text),
  private.assert_valid_perms(jsonb), private.assert_no_escalation(text, jsonb, jsonb, text, jsonb, jsonb),
  private.require_members()
from public, anon, authenticated;
grant execute on function private.has_perm(text) to authenticated;

-- RPC: authenticated만 실행
revoke all on function
  public.member_set_role(uuid, text), public.member_set_perms(uuid, jsonb),
  public.member_set_perm_set(uuid, uuid), public.member_remove(uuid),
  public.perm_set_save(uuid, text, jsonb), public.perm_set_delete(uuid)
from public, anon, authenticated;
grant execute on function
  public.member_set_role(uuid, text), public.member_set_perms(uuid, jsonb),
  public.member_set_perm_set(uuid, uuid), public.member_remove(uuid),
  public.perm_set_save(uuid, text, jsonb), public.perm_set_delete(uuid)
to authenticated;
