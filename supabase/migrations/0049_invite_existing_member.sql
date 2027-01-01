-- 0049: 우리 업체 구성원의 이메일로는 초대를 만들지 않는다. 수락할 수 없는 초대가 대기 목록에 남았다.
-- 다른 업체 구성원인지는 알려 주지 않는다(수락할 때 already member로 막는다). 나머지는 0008과 같다.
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
  if exists (select 1 from public.memberships m join auth.users u on u.id = m.user_id
             where m.tenant_id = v_tenant and lower(u.email) = v_email) then
    raise exception 'email is member';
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
