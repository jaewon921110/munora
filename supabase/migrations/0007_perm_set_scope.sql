-- 0007: 권한 세트의 수정·삭제는 사장·관리자만 한다 (담당 구성원이 없는 세트 포함)
-- 0001~0005는 수정하지 않는다. 0003의 두 함수를 다시 정의하며, 바뀐 것은 각 함수 앞의 covers_role('staff') 검사뿐이다.
-- create or replace는 기존 실행 권한(grant)을 유지한다.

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

  -- 기존 세트 수정은 세트를 가진 구성원과 무관하게 사장·관리자만 한다 (담당 구성원이 없는 세트 포함)
  if private.covers_role('staff') is not true then
    raise exception 'forbidden';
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

  -- 세트 삭제도 세트를 가진 구성원과 무관하게 사장·관리자만 한다 (담당 구성원이 없는 세트 포함)
  if private.covers_role('staff') is not true then
    raise exception 'forbidden';
  end if;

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
