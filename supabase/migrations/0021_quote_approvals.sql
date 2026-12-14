-- 0021: 온라인 승인 요청 표(quote_approvals)와 상담자 쪽 상태 전이
-- 승인 요청은 서버 전용 생성 함수(service_role)가 만들고, 상담자는 취소·재발급 함수로만 상태를 바꾼다.
-- 링크 토큰은 평문을 저장하지 않는다(sha256 해시만). 상태를 바꾸는 함수는 견적안 행을 먼저 잠근다.

-- 업체 설정: 승인 링크 유효일(1~90, 기본 30)
alter table public.tenant_profiles
  add column approval_valid_days integer not null default 30
  constraint tenant_profiles_approval_valid_days_check check (approval_valid_days between 1 and 90);

grant insert (approval_valid_days), update (approval_valid_days) on public.tenant_profiles to authenticated;

-- 승인 요청 표. 견적안당 pending은 한 개뿐이다.
create table public.quote_approvals (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  quote_id uuid not null,
  token_hash text not null,
  status text not null default 'pending',
  expires_at timestamptz not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  note text,
  doc_html text not null,
  snapshot jsonb not null,
  costs jsonb not null,
  supplier jsonb not null,
  primary key (tenant_id, id),
  foreign key (tenant_id, quote_id) references public.quotes (tenant_id, id) on delete cascade,
  constraint quote_approvals_status_check check (status in ('pending', 'approved', 'revision', 'void')),
  constraint quote_approvals_snapshot_check check (
    jsonb_typeof(snapshot) = 'object'
    and not jsonb_path_exists(snapshot, 'lax $.**.cost')
    and octet_length(snapshot::text) <= 262144),
  constraint quote_approvals_costs_check check (
    jsonb_typeof(costs) = 'object' and octet_length(costs::text) <= 262144),
  constraint quote_approvals_doc_html_check check (octet_length(doc_html) <= 768000),
  constraint quote_approvals_supplier_check check (
    jsonb_typeof(supplier) = 'object' and octet_length(supplier::text) <= 8192)
);

create unique index quote_approvals_one_pending on public.quote_approvals (tenant_id, quote_id)
  where status = 'pending';

-- 링크 해시는 전역에서 하나뿐이다(고객 링크 조회의 기준)
create unique index quote_approvals_token_hash on public.quote_approvals (token_hash);

-- RLS: 승인 행은 견적안이 보일 때만 읽는다. 쓰기 정책은 없다(쓰기 권한도 없다).
alter table public.quote_approvals enable row level security;

create policy quote_approvals_select on public.quote_approvals
  for select to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and exists (
      select 1 from public.quotes q
      where q.tenant_id = quote_approvals.tenant_id and q.id = quote_approvals.quote_id
    )
  );

-- 표 권한: 상담자가 볼 열만 준다. 토큰 해시·원가·문서·공급자 정보는 API 역할에 보이지 않는다.
revoke all on public.quote_approvals from public, anon, authenticated, service_role;
grant select (tenant_id, id, quote_id, status, expires_at, created_by, created_at, responded_at, note)
  on public.quote_approvals to authenticated;

-- 견적안 잠금 확장: 서명본은 전부 막고, 승인 대기(sent) 견적안은 삭제를 막는다.
-- 직접 입력(input)과 가격표 버전은 초안이 아니면 막는다. 상태 열만 바뀌는 갱신은 통과한다.
create or replace function private.quotes_signed_lock() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.status = 'signed' then
    raise exception 'quote_signed';
  end if;
  if tg_op = 'DELETE' then
    if old.status = 'sent' then
      raise exception 'quote_locked';
    end if;
    return old;
  end if;
  if old.status <> 'draft'
     and (new.input is distinct from old.input
          or new.price_list_version_id is distinct from old.price_list_version_id) then
    raise exception 'quote_locked';
  end if;
  return new;
end;
$$;

-- 원가 잠금: 서명본은 quote_signed, 그 밖의 초안이 아닌 견적안은 quote_locked.
-- 0020의 본문(견적안 행을 for share로 읽는 부분)은 그대로 두고 상태 검사만 바꾼다.
create or replace function private.quote_costs_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
  v_input jsonb;
  v_consult uuid;
  v_cstatus text;
  v_deleted timestamptz;
begin
  select q.status, q.input, q.consult_id into v_status, v_input, v_consult
  from public.quotes q
  where q.tenant_id = new.tenant_id and q.id = new.quote_id
  for share;
  if not found then
    new.updated_at := now();
    return new;  -- 견적안이 없으면 외래키가 거부한다
  end if;

  if auth.uid() is not null and not (
    coalesce(private.has_perm('cost'), false)
    and private.my_consult_writable(new.tenant_id, v_consult)
  ) then
    new.updated_at := now();
    return new;  -- RLS WITH CHECK가 42501로 거부한다(상태를 드러내지 않는다)
  end if;

  select c.status, c.deleted_at into v_cstatus, v_deleted
  from public.consults c
  where c.tenant_id = new.tenant_id and c.id = v_consult;
  if v_cstatus = 'closed' or v_deleted is not null then
    raise exception 'consult_closed';
  end if;

  if v_status = 'signed' then
    raise exception 'quote_signed';
  elsif v_status <> 'draft' then
    raise exception 'quote_locked';
  end if;
  if jsonb_typeof(new.custom) = 'array'
     and jsonb_array_length(new.custom) <> jsonb_array_length(v_input -> 'custom') then
    raise exception 'invalid_input';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

-- 승인 요청 생성: 서버 키(service_role)만 부른다. 확인 순서와 오류 코드는 quote_sign_commit의 1~7과 같다.
-- 견적안을 sent로 바꾸고 승인 행(pending)을 넣는다. 반환하는 토큰은 이 한 번만 보인다.
create function public.quote_approval_create(
  p_user uuid,
  p_quote_id uuid,
  p_quote_version integer,
  p_snapshot jsonb,
  p_costs jsonb,
  p_doc_html text,
  p_supplier jsonb
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_status text;
  v_quote public.quotes%rowtype;
  v_consult public.consults%rowtype;
  v_days integer;
  v_token text := private.invite_token();
  v_expires timestamptz;
  v_id uuid;
begin
  -- 1. 사용자의 멤버십으로 업체를 정한다(사용자당 업체 1개)
  select m.tenant_id into v_tenant from public.memberships m where m.user_id = p_user;
  if not found then
    raise exception 'forbidden';
  end if;

  -- 2. 중지된 업체는 승인을 요청할 수 없다
  select t.status into v_status from public.tenants t where t.id = v_tenant;
  if v_status = 'suspended' then
    raise exception 'forbidden';
  end if;

  -- 3. sign 권한
  if private.user_has_perm(p_user, v_tenant, 'sign') is not true then
    raise exception 'forbidden';
  end if;

  -- 4. 견적안 잠금 (같은 업체만)
  select * into v_quote from public.quotes q
  where q.tenant_id = v_tenant and q.id = p_quote_id for update;
  if not found then
    raise exception 'not_found';
  end if;

  -- 5. 상담 잠금. 지워졌거나 이 사용자가 볼 수 없으면 not_found, 종료됐으면 consult_closed
  select * into v_consult from public.consults c
  where c.tenant_id = v_tenant and c.id = v_quote.consult_id for update;
  if not found
     or v_consult.deleted_at is not null
     or private.consult_access(p_user, v_tenant, v_consult.created_by, v_consult.assignee_id, false) is not true then
    raise exception 'not_found';
  end if;
  if v_consult.status = 'closed' then
    raise exception 'consult_closed';
  end if;

  -- 6. 초안이어야 하고 버전이 맞아야 한다(이미 요청했거나 서명된 견적안은 여기서 막힌다)
  if v_quote.status <> 'draft' or v_quote.version is distinct from p_quote_version then
    raise exception 'conflict';
  end if;

  -- 7. 문이 하나 이상이고 원가 인자가 있어야 한다. 나머지 모양은 표 CHECK가 본다.
  if jsonb_array_length(v_quote.input -> 'doors') < 1 or p_costs is null then
    raise exception 'invalid_input';
  end if;

  -- 8. 유효일은 업체 설정을 따른다(설정이 없으면 30일)
  select coalesce(tp.approval_valid_days, 30) into v_days
  from public.tenant_profiles tp where tp.tenant_id = v_tenant;
  v_days := coalesce(v_days, 30);
  v_expires := now() + make_interval(days => v_days);

  -- 9. 승인 행을 넣고, 견적안을 sent로 바꾸고, 감사 기록을 남긴다(토큰 원문은 남기지 않는다)
  insert into public.quote_approvals (tenant_id, quote_id, token_hash, status, expires_at, created_by,
                                      doc_html, snapshot, costs, supplier)
  values (v_tenant, p_quote_id, private.invite_hash(v_token), 'pending', v_expires, p_user,
          p_doc_html, p_snapshot, p_costs, p_supplier)
  returning id into v_id;

  update public.quotes set status = 'sent'
  where tenant_id = v_tenant and id = p_quote_id;

  perform private.audit_as(p_user, v_tenant, 'quote.approval_create', 'quote', p_quote_id::text,
    jsonb_build_object('quote_no', v_quote.quote_no, 'approval_id', v_id));

  return jsonb_build_object('token', v_token, 'expiresAt', v_expires);
end;
$$;

-- 승인 요청 취소(상담자): sent 또는 revision_requested 견적안을 draft로 되돌리고, pending 행을 void로 바꾼다.
-- 오류: 안 보이면 not_found, 쓸 수 없거나 중지면 forbidden, 그 밖의 상태면 conflict.
create function public.quote_approval_cancel(p_quote_id uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote public.quotes%rowtype;
  v_consult public.consults%rowtype;
begin
  -- 견적안 행을 먼저 잠근다
  select * into v_quote from public.quotes q
  where q.tenant_id = private.current_tenant() and q.id = p_quote_id for update;
  if not found then
    raise exception 'not_found';
  end if;

  select * into v_consult from public.consults c
  where c.tenant_id = v_quote.tenant_id and c.id = v_quote.consult_id for update;
  if not found
     or v_consult.deleted_at is not null
     or private.my_consult_access(v_consult.tenant_id, v_consult.created_by, v_consult.assignee_id, false) is not true then
    raise exception 'not_found';
  end if;
  if private.my_consult_access(v_consult.tenant_id, v_consult.created_by, v_consult.assignee_id, true) is not true then
    raise exception 'forbidden';
  end if;

  if v_quote.status not in ('sent', 'revision_requested') then
    raise exception 'conflict';
  end if;

  update public.quote_approvals set status = 'void'
  where tenant_id = v_quote.tenant_id and quote_id = p_quote_id and status = 'pending';

  update public.quotes set status = 'draft'
  where tenant_id = v_quote.tenant_id and id = p_quote_id;
end;
$$;

-- 링크 재발급(상담자, sign 권한 필요): 대기 중 승인 요청의 토큰 해시만 바꾼다(문서·만료일 유지). 새 토큰을 한 번 돌려준다.
-- 재발급된 링크는 승인 권한을 넘기므로 sign이 없으면 토큰을 만들기 전에 거부한다.
-- 오류: 안 보이면 not_found, 쓸 수 없거나 sign이 없거나 중지면 forbidden, sent가 아니거나 대기 행이 없으면 conflict, 만료됐으면 expired.
create function public.quote_approval_reissue(p_quote_id uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote public.quotes%rowtype;
  v_consult public.consults%rowtype;
  v_approval public.quote_approvals%rowtype;
  v_token text;
begin
  select * into v_quote from public.quotes q
  where q.tenant_id = private.current_tenant() and q.id = p_quote_id for update;
  if not found then
    raise exception 'not_found';
  end if;

  select * into v_consult from public.consults c
  where c.tenant_id = v_quote.tenant_id and c.id = v_quote.consult_id for update;
  if not found
     or v_consult.deleted_at is not null
     or private.my_consult_access(v_consult.tenant_id, v_consult.created_by, v_consult.assignee_id, false) is not true then
    raise exception 'not_found';
  end if;
  if private.my_consult_access(v_consult.tenant_id, v_consult.created_by, v_consult.assignee_id, true) is not true
     or private.has_perm('sign') is not true then
    raise exception 'forbidden';
  end if;

  if v_quote.status <> 'sent' then
    raise exception 'conflict';
  end if;

  select * into v_approval from public.quote_approvals a
  where a.tenant_id = v_quote.tenant_id and a.quote_id = p_quote_id and a.status = 'pending' for update;
  if not found then
    raise exception 'conflict';
  end if;
  if v_approval.expires_at <= now() then
    raise exception 'expired';
  end if;

  -- 토큰은 모든 검사를 통과한 뒤에만 만든다
  v_token := private.invite_token();
  update public.quote_approvals set token_hash = private.invite_hash(v_token)
  where tenant_id = v_approval.tenant_id and id = v_approval.id;

  return jsonb_build_object('token', v_token, 'expiresAt', v_approval.expires_at);
end;
$$;

-- 함수 권한: 생성은 service_role만, 취소·재발급은 authenticated만. 나머지 역할에는 열지 않는다.
revoke all on function public.quote_approval_create(uuid, uuid, integer, jsonb, jsonb, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.quote_approval_create(uuid, uuid, integer, jsonb, jsonb, text, jsonb)
  to service_role;

revoke all on function public.quote_approval_cancel(uuid), public.quote_approval_reissue(uuid)
  from public, anon, service_role;
grant execute on function public.quote_approval_cancel(uuid), public.quote_approval_reissue(uuid)
  to authenticated;
