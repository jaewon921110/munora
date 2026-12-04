-- 0009: 구성원 제거 시 대기 초대 만료, 초대 수락의 잠금 순서
-- 0001~0008은 수정하지 않는다. create or replace는 기존 실행 권한(grant)을 유지한다.

-- 1. 구성원이 지워지면(제거 RPC든 auth.users 연쇄 삭제든) 그 업체의 대기 초대를 모두 만료시킨다.
--    제거된 사람이 더 오래된 초대로 다시 들어오는 것을 막는다(보안 지적 F1).
--    만료는 expires_at = now()로 둔다. 수락된 초대는 건드리지 않는다.
--    만료 건수가 0이면 감사 기록을 남기지 않는다.
create function private.expire_invites_on_removal() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_count integer;
begin
  -- 업체 행을 먼저 잠근다: 구성원 RPC와 초대 수락은 업체 -> 초대 순서로 잠근다.
  -- 단, auth.users 삭제의 연쇄 삭제는 memberships 행을 먼저 잠그고 나서 이 트리거가 업체 잠금을 잡는다.
  -- 그래서 같은 사용자를 건드리는 구성원 RPC와 교착될 수 있다. Postgres가 한쪽을 중단시키며, 재시도가 해결책이다.
  perform 1 from public.tenants t where t.id = old.tenant_id for update;

  update public.invitations i set expires_at = now()
    where i.tenant_id = old.tenant_id
      and i.accepted_at is null
      and i.expires_at > now();
  get diagnostics v_count = row_count;

  if v_count > 0 then
    perform private.audit(old.tenant_id, 'invite.expire_all', 'invitation', old.tenant_id::text,
      jsonb_build_object('count', v_count));
  end if;
  return null;
end;
$$;

create trigger memberships_expire_invites
  after delete on public.memberships
  for each row execute function private.expire_invites_on_removal();

-- 2. 초대 수락: 0004 본문과 같고, 잠금 순서만 바꾼다.
--    0004 순서는 토큰 행 잠금 -> 업체 잠금이었다. 구성원 제거는 업체 잠금 -> 초대 행 갱신 순서라서
--    두 경로가 서로 기다리며 교착할 수 있었다. 이제 업체 잠금이 먼저다.
--    순서: 토큰 해시로 tenant_id만 잠금 없이 조회(없으면 invalid invite) -> 업체 행 for update
--          -> 초대 행 for update -> 이후 검사(0004와 같은 순서) -> 멤버십 생성.
--    모든 무효 경우의 오류 문자열(invalid invite, already member, forbidden)은 0004와 같다.
create or replace function public.invite_accept(p_token text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_tenant uuid;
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

  -- 1) 토큰이 가리키는 업체만 잠금 없이 찾는다. tenant_id는 바뀌지 않는다.
  select i.tenant_id into v_tenant from public.invitations i
    where i.token_hash = private.invite_hash(p_token);
  if not found then
    raise exception 'invalid invite';
  end if;

  -- 2) 업체 행을 먼저 잠근다(구성원 변경 RPC와 같은 순서). 정지 상태도 이 잠금 아래에서 읽는다.
  select t.status into v_status from public.tenants t where t.id = v_tenant for update;

  -- 3) 초대 행을 잠근다. 잠금이 풀린 뒤에는 제거·취소가 남긴 만료 상태를 본다.
  --    잠금 뒤의 만료 검사는 clock_timestamp()로 한다. now()는 이 트랜잭션 시작 시각이라,
  --    잠금을 기다리는 사이 취소가 커밋됐어도 옛 시각으로 보여 만료를 놓친다.
  select i.* into v_inv from public.invitations i
    where i.tenant_id = v_tenant and i.token_hash = private.invite_hash(p_token) for update;
  if not found then
    raise exception 'invalid invite';
  end if;

  select lower(btrim(u.email)), u.email_confirmed_at into v_email, v_confirmed
    from auth.users u where u.id = v_user;
  if v_confirmed is null
     or v_email is distinct from v_inv.email
     or v_inv.accepted_at is not null
     or v_inv.expires_at <= clock_timestamp() then
    raise exception 'invalid invite';
  end if;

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

-- 함수 권한: 트리거 함수는 아무에게도 열지 않는다(트리거만 실행한다).
revoke all on function private.expire_invites_on_removal() from public, anon, authenticated;

-- 3. 초대 취소: 사장은 전부, 관리자는 상담사·영업팀 초대만. 만료 시각을 지금으로 당겨 수락을 막는다.
--    순서: 업체 잠금(require_members) -> 대기 초대 행 잠금 -> 역할 검사 -> 에스컬레이션 검사 -> 만료 -> 감사.
--    이미 취소·수락·만료된 초대와 다른 업체의 초대는 모두 invalid invite다.
create function public.invite_revoke(p_invitation uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_inv public.invitations%rowtype;
begin
  v_tenant := private.require_members();

  -- 잠금을 기다린 뒤 만료를 본다. 구성원 제거가 먼저 커밋됐으면 만료 시각은 제거 시점이고,
  -- now()는 이 트랜잭션 시작 시각이라 그보다 앞서 거짓으로 통과한다. 그래서 clock_timestamp()다.
  select i.* into v_inv from public.invitations i
    where i.tenant_id = v_tenant and i.id = p_invitation
      and i.accepted_at is null and i.expires_at > clock_timestamp()
    for update;
  if not found then
    raise exception 'invalid invite';
  end if;

  if private.covers_role(v_inv.role) is not true then
    raise exception 'forbidden';
  end if;
  -- 역할이 기본으로 주는 권한 키를 호출자가 모두 가져야 한다(invite_create와 같은 규칙)
  perform private.assert_no_escalation('staff', '{}'::jsonb, '{}'::jsonb, v_inv.role, '{}'::jsonb, '{}'::jsonb);

  update public.invitations i set expires_at = now()
    where i.tenant_id = v_tenant and i.id = v_inv.id;

  perform private.audit(v_tenant, 'invite.revoke', 'invitation', v_inv.id::text,
    jsonb_build_object('email', v_inv.email, 'role', v_inv.role));
end;
$$;

-- 4. 구성원 목록: 호출자 업체의 구성원을 생성 순서로 준다. 중지 업체도 조회는 허용한다(require_members를 쓰지 않는다).
--    열 이름이 반환 열과 같으므로 모든 열 참조는 테이블 별칭으로 한정한다.
create function public.member_list() returns table (user_id uuid, email text, display_name text, role text, created_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
begin
  if v_tenant is null or private.has_perm('members') is not true then
    raise exception 'forbidden';
  end if;

  return query
    select m.user_id, u.email::text, p.display_name, m.role, m.created_at
      from public.memberships m
      join auth.users u on u.id = m.user_id
      left join public.profiles p on p.id = m.user_id
      where m.tenant_id = v_tenant
      order by m.created_at, m.user_id;
end;
$$;

-- 함수 권한: 두 RPC 모두 로그인 사용자에게만 연다.
revoke all on function public.invite_revoke(uuid), public.member_list() from public, anon, authenticated;
grant execute on function public.invite_revoke(uuid), public.member_list() to authenticated;
