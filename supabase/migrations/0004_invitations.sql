-- 0004: 업체 생성과 초대 가입
-- 초대 토큰은 평문을 저장하지 않는다(sha256 16진수 해시만). 평문은 생성 RPC가 한 번만 돌려준다.
-- 구성원이 만든 초대(platform = false)는 수락 시점에도 작성자가 members 권한과 역할 범위를 가져야 유효하다.
-- 플랫폼 초대(platform = true, tenant_create)는 작성자가 없고 이 검사를 받지 않는다.
-- 표에는 쓰기 권한을 주지 않는다. 쓰기는 아래 RPC 세 개뿐이다.

create extension if not exists pgcrypto with schema extensions;

-- 초대
create table public.invitations (
  tenant_id uuid not null references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  email text not null,
  role text not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid references auth.users (id) on delete set null,
  created_by uuid,
  platform boolean not null default false,
  created_at timestamptz default now(),
  primary key (tenant_id, id),
  constraint invitations_role_check check (role in ('owner', 'admin', 'counselor', 'staff')),
  constraint invitations_email_format check (
    email = lower(btrim(email)) and email ~ '^[^@[:space:]]+@[^@[:space:]]+$'
  ),
  constraint invitations_token_hash_hex check (token_hash ~ '^[0-9a-f]{64}$'),
  constraint invitations_origin_check check (
    (platform and created_by is null) or (not platform and created_by is not null)
  )
);

-- 토큰: 32바이트 난수를 base64url(패딩 없음)로. 해시: sha256 16진수.
create function private.invite_token() returns text
language sql volatile set search_path = ''
as $$
  select rtrim(translate(encode(extensions.gen_random_bytes(32), 'base64'), '+/', '-_'), '=')
$$;

create function private.invite_hash(p_token text) returns text
language sql immutable set search_path = ''
as $$
  select encode(extensions.digest(p_token, 'sha256'), 'hex')
$$;

-- 작성자 역할이 대상 역할을 바꿀 수 있는지(작성자 기준). covers_role은 호출자 기준이라 따로 둔다.
create function private.role_covers(p_actor text, p_target text) returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(
    case p_actor
      when 'owner' then p_target in ('owner', 'admin', 'counselor', 'staff')
      when 'admin' then p_target in ('counselor', 'staff')
      else false
    end,
    false)
$$;

-- 표 권한: 초대 표는 API 역할에 직접 열지 않는다. token_hash는 어떤 API 역할도 읽지 못한다.
alter table public.invitations enable row level security;
revoke all on public.invitations from public, anon, authenticated;
grant select (tenant_id, id, email, role, expires_at, accepted_at, accepted_by, created_by, platform, created_at)
  on public.invitations to authenticated;

-- 같은 업체이면서 members 권한이 있는 사람만 초대 목록을 본다
create policy invitations_select on public.invitations
  for select to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and (select private.has_perm('members'))
  );

-- 초대 만들기 (업체 구성원, members 권한, 역할 범위 안). 평문 토큰을 한 번만 돌려준다.
create function public.invite_create(p_email text, p_role text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_email text := lower(btrim(p_email));
  v_token text := private.invite_token();
  v_id uuid;
begin
  v_tenant := private.require_members();
  -- 정지된 업체는 초대를 새로 만들 수 없다(members 잠금 안에서 읽는다)
  if (select t.status from public.tenants t where t.id = v_tenant) = 'suspended' then
    raise exception 'forbidden';
  end if;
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

  insert into public.invitations (tenant_id, email, role, token_hash, expires_at, created_by, platform)
    values (v_tenant, v_email, p_role, private.invite_hash(v_token), now() + interval '7 days', auth.uid(), false)
    returning id into v_id;

  perform private.audit(v_tenant, 'invite.create', 'invitation', v_id::text,
    jsonb_build_object('email', v_email, 'role', p_role));
  return v_token;
end;
$$;

-- 초대 수락 (로그인하고 이메일이 확인된 사용자, 초대 이메일과 같은 사용자). 성공하면 업체 id를 돌려준다.
-- 순서: 토큰 잠금·검사(모든 무효 경우는 같은 'invalid invite') -> 업체 잠금 -> 작성자 검사 -> 이미 멤버인지 -> 멤버십 생성.
-- 이미 멤버 실패는 초대를 소모하지 않는다(같은 트랜잭션이므로 되돌려진다).
create function public.invite_accept(p_token text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_inv public.invitations%rowtype;
  v_email text;
  v_confirmed timestamptz;
  v_creator public.memberships%rowtype;
  v_creator_set jsonb;
  v_status text;
  v_key text;
begin
  if v_user is null then
    raise exception 'forbidden';
  end if;
  if p_token is null or p_token = '' then
    raise exception 'invalid invite';
  end if;

  -- 토큰 행을 잠근다. 동시에 같은 토큰을 내밀면 두 번째는 잠금이 풀린 뒤 accepted_at을 본다.
  select i.* into v_inv from public.invitations i
    where i.token_hash = private.invite_hash(p_token) for update;
  if not found then
    raise exception 'invalid invite';
  end if;

  select lower(btrim(u.email)), u.email_confirmed_at into v_email, v_confirmed
    from auth.users u where u.id = v_user;
  if v_confirmed is null
     or v_email is distinct from v_inv.email
     or v_inv.accepted_at is not null
     or v_inv.expires_at <= now() then
    raise exception 'invalid invite';
  end if;

  -- 업체 행을 잠가 구성원 변경 RPC와 순서를 맞추고, 정지 상태를 잠금 아래에서 읽는다
  select t.status into v_status from public.tenants t where t.id = v_inv.tenant_id for update;
  if v_status = 'suspended' then
    raise exception 'invalid invite';
  end if;

  if v_inv.platform is not true then
    select m.* into v_creator from public.memberships m
      where m.tenant_id = v_inv.tenant_id and m.user_id = v_inv.created_by;
    if not found then
      raise exception 'invalid invite';
    end if;
    v_creator_set := private.set_perms(v_creator.tenant_id, v_creator.perm_set_id);
    if private.eff_perm(v_creator.role, v_creator.perms, v_creator_set, 'members') is not true
       or private.role_covers(v_creator.role, v_inv.role) is not true then
      raise exception 'invalid invite';
    end if;
    -- 초대 역할이 기본으로 주는 권한 키를 작성자가 지금도 모두 가져야 한다(초대 뒤 권한을 잃었으면 무효)
    foreach v_key in array private.perm_keys() loop
      if private.eff_perm(v_inv.role, '{}'::jsonb, '{}'::jsonb, v_key) is true
         and private.eff_perm(v_creator.role, v_creator.perms, v_creator_set, v_key) is not true then
        raise exception 'invalid invite';
      end if;
    end loop;
  end if;

  if exists (select 1 from public.memberships m where m.user_id = v_user) then
    raise exception 'already member';
  end if;

  -- 같은 사용자의 동시 수락은 memberships_user_id_key 위반으로 잡혀 already member가 된다
  begin
    insert into public.memberships (tenant_id, user_id, role)
      values (v_inv.tenant_id, v_user, v_inv.role);
  exception when unique_violation then
    raise exception 'already member';
  end;

  insert into public.profiles (id) values (v_user) on conflict (id) do nothing;

  update public.invitations i set accepted_at = now(), accepted_by = v_user
    where i.tenant_id = v_inv.tenant_id and i.id = v_inv.id;

  perform private.audit(v_inv.tenant_id, 'invite.accept', 'invitation', v_inv.id::text,
    jsonb_build_object('email', v_inv.email, 'role', v_inv.role));
  return v_inv.tenant_id;
end;
$$;

-- 업체 생성 (플랫폼 운영자 또는 service 역할만). 업체와 사장 초대를 만들고 평문 토큰을 돌려준다.
-- 익명·일반 사용자는 forbidden. 이 함수는 service 키 호출을 위해 anon에도 실행 권한을 주고, 안에서 막는다.
create function public.tenant_create(p_name text, p_slug text, p_owner_email text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_email text := lower(btrim(p_owner_email));
  v_token text := private.invite_token();
  v_tenant uuid;
  v_id uuid;
begin
  if coalesce(private.is_platform_admin(), false) is not true
     and coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'forbidden';
  end if;
  if v_email is null or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+$' then
    raise exception 'invalid email';
  end if;

  insert into public.tenants (name, slug) values (p_name, p_slug)
    returning id into v_tenant;

  insert into public.invitations (tenant_id, email, role, token_hash, expires_at, created_by, platform)
    values (v_tenant, v_email, 'owner', private.invite_hash(v_token), now() + interval '7 days', null, true)
    returning id into v_id;

  perform private.audit(v_tenant, 'invite.create', 'invitation', v_id::text,
    jsonb_build_object('email', v_email, 'role', 'owner'));
  return v_token;
end;
$$;

-- 함수 권한: 내부 토큰·해시·역할 함수는 아무에게도 열지 않는다. RPC만 명시적으로 준다.
revoke all on function private.invite_token(), private.invite_hash(text), private.role_covers(text, text)
from public, anon, authenticated;

revoke all on function
  public.invite_create(text, text), public.invite_accept(text), public.tenant_create(text, text, text)
from public, anon, authenticated;
grant execute on function public.invite_create(text, text), public.invite_accept(text) to authenticated;
grant execute on function public.tenant_create(text, text, text) to anon, authenticated, service_role;
