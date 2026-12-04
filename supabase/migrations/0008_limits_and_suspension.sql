-- 0008: 길이·건수 상한과 중지 업체 동결
-- 0001~0007은 수정하지 않는다. create or replace는 기존 실행 권한(grant)을 유지한다.

-- 1. 표시 이름 100자 (본인이 직접 update할 수 있는 열)
alter table public.profiles add constraint profiles_display_name_len
  check (char_length(display_name) <= 100);

-- 2. 초대 이메일 254자 (RFC 5321). invite_create와 tenant_create 모두에 걸린다.
alter table public.invitations add constraint invitations_email_len
  check (char_length(email) <= 254);

-- 3. 중지(suspended) 업체는 구성원·권한 세트를 바꾸지 못한다(제거 포함). 조회와 데이터는 그대로다.
--    모든 구성원 RPC와 invite_create의 첫 단계라 여기 한 곳에서 막는다.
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
  if v_status = 'suspended' or private.has_perm('members') is not true then
    raise exception 'forbidden';
  end if;
  return v_tenant;
end;
$$;

-- 4. 업체당 대기 중(미수락·미만료) 초대는 50건까지. require_members의 업체 행 잠금이 동시 호출을 한 줄로 세운다.
--    0004의 invite_create와 다른 점: 중지 검사는 require_members로 옮겼고, 대기 건수 검사를 더했다.
create or replace function public.invite_create(p_email text, p_role text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_email text := lower(btrim(p_email));
  v_token text := private.invite_token();
  v_id uuid;
begin
  v_tenant := private.require_members();
  if p_role is null or p_role not in ('owner', 'admin', 'counselor', 'staff') then
    raise exception 'bad role';
  end if;
  if private.covers_role(p_role) is not true then
    raise exception 'forbidden';
  end if;
  -- 역할이 기본으로 주는 권한 키를 호출자가 모두 가져야 한다(구성원 변경 RPC와 같은 규칙)
  perform private.assert_no_escalation('staff', '{}'::jsonb, '{}'::jsonb, p_role, '{}'::jsonb, '{}'::jsonb);
  if v_email is null or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    raise exception 'invalid email';
  end if;
  if (select count(*) from public.invitations i
      where i.tenant_id = v_tenant and i.accepted_at is null and i.expires_at > now()) >= 50 then
    raise exception 'too many pending invitations';
  end if;

  insert into public.invitations (tenant_id, email, role, token_hash, expires_at, created_by, platform)
    values (v_tenant, v_email, p_role, private.invite_hash(v_token), now() + interval '7 days', auth.uid(), false)
    returning id into v_id;

  perform private.audit(v_tenant, 'invite.create', 'invitation', v_id::text,
    jsonb_build_object('email', v_email, 'role', p_role));
  return v_token;
end;
$$;
