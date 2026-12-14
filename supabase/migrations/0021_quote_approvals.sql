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

  perform private.audit(v_quote.tenant_id, 'quote.approval_cancel', 'quote', p_quote_id::text,
    jsonb_build_object('quote_no', v_quote.quote_no, 'from', v_quote.status));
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

  perform private.audit(v_quote.tenant_id, 'quote.approval_reissue', 'quote', p_quote_id::text,
    jsonb_build_object('quote_no', v_quote.quote_no, 'approval_id', v_approval.id));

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

-- 서명 경로: 현장(onsite)·온라인(online). 기존 행은 onsite가 된다(상수 기본값이라 행을 고치지 않는다).
-- 추가 전용 규칙은 그대로다(행 수정·삭제는 0017의 트리거가 막는다).
alter table public.quote_signatures
  add column channel text not null default 'onsite'
  constraint quote_signatures_channel_check check (channel in ('onsite', 'online'));

-- 상담의 대기 링크를 모두 void로 바꾸고 그 견적안(p_except_quote 제외)을 draft로 되돌린다.
-- 같은 트랜잭션에서 부른다. 견적안을 id 순서로 먼저 잠그고, 링크를 바꾼 뒤 견적안을 바꾼다.
-- 교착 주의(40P01). 잠금 순서는 바꾸지 않는다. 맞물리는 경우는 셋이다. 어느 쪽이든 Postgres가 한쪽을 40P01로 중단하고,
-- 중단된 쪽은 아무것도 바꾸지 않으므로 상태는 일관되고 다시 시도하면 된다.
--  (1) consult_close·consult_delete는 상담 → 견적안 순서로 잠그고, 이 함수는 견적안을 잠근다. 승인은 견적안 → 상담 → 승인 행 순서다.
--  (2) 같은 상담의 다른 견적안 Y에 대한 quote_approval_cancel·reissue는 Y → 상담 순서로 잠근다. 견적안 X의 승인은 X → 상담 순서로 잠근 뒤,
--      서명본 트리거가 같은 상담의 sent 형제 Y를 잠그려 한다(Y 잠금 대기). X가 상담을 쥐고 Y를 기다리고 Y 쪽이 상담을 기다리면 교착이다.
--  (3) 현장 서명 quote_sign_commit(견적안 Q)은 Q → 상담 순서로 잠근 뒤, 서명본 트리거가 형제 Y를 잠근다. Y의 cancel·reissue와 맞물리면 교착이다.
-- "sent 견적안에는 대기 링크가 있다"는 불변식은 중단된 쪽의 트랜잭션이 통째로 되돌아가므로 남는다.
create function private.void_approvals(p_tenant uuid, p_consult uuid, p_except_quote uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.quotes q
  where q.tenant_id = p_tenant and q.consult_id = p_consult and q.status = 'sent'
    and q.id is distinct from p_except_quote
  order by q.id
  for update;

  update public.quote_approvals a set status = 'void'
  where a.tenant_id = p_tenant and a.status = 'pending'
    and a.quote_id in (
      select q.id from public.quotes q
      where q.tenant_id = p_tenant and q.consult_id = p_consult and q.status = 'sent'
        and q.id is distinct from p_except_quote);

  update public.quotes q set status = 'draft'
  where q.tenant_id = p_tenant and q.consult_id = p_consult and q.status = 'sent'
    and q.id is distinct from p_except_quote;
end;
$$;

-- 서명본이 생기면(현장·온라인 모두) 같은 상담의 다른 sent 견적안 링크를 취소한다. 서명한 견적안은 건너뛴다.
create function private.signatures_void_approvals() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_consult uuid;
begin
  select q.consult_id into v_consult from public.quotes q
  where q.tenant_id = new.tenant_id and q.id = new.quote_id;
  perform private.void_approvals(new.tenant_id, v_consult, new.quote_id);
  return null;
end;
$$;

create trigger quote_signatures_void_approvals
  after insert on public.quote_signatures
  for each row execute function private.signatures_void_approvals();

-- 상담 종료·삭제: 상담 행을 바꾸기 전에 대기 링크를 취소한다(종료·삭제된 상담의 견적안은 DB가 고치지 못한다).
create or replace function public.consult_close(p_id uuid, p_version integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v public.consults%rowtype;
begin
  v := private.consult_for_action(p_id, p_version, 'end_consult');
  if v.status = 'closed' then
    raise exception 'conflict';
  end if;

  perform private.void_approvals(v.tenant_id, v.id, null);

  update public.consults set status = 'closed'
  where tenant_id = v.tenant_id and id = v.id;

  perform private.audit(v.tenant_id, 'consult.close', 'consult', v.id::text,
    jsonb_build_object('from', v.status));
end;
$$;

create or replace function public.consult_delete(p_id uuid, p_version integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v public.consults%rowtype;
begin
  v := private.consult_for_action(p_id, p_version, 'delete');
  if v.signed_quote_id is not null and private.has_perm('delete_signed') is not true then
    raise exception 'forbidden';
  end if;

  perform private.void_approvals(v.tenant_id, v.id, null);

  update public.consults set deleted_at = now()
  where tenant_id = v.tenant_id and id = v.id;

  perform private.audit(v.tenant_id, 'consult.delete', 'consult', v.id::text,
    jsonb_build_object('signed', v.signed_quote_id is not null));
end;
$$;

-- 고객 링크 잠금 확인: 토큰 → 업체 → 견적안 → 상담 → 승인 행 순서로 잠그고 상태를 확인한다.
-- 오류: 없으면 not_found, 업체 중지면 forbidden, 대기가 아니거나 견적안이 sent가 아니거나 상담이 종료·삭제면 conflict, 기한이 지나면 expired.
-- 승인 행은 잠근 뒤 해시를 다시 대조한다(잠그는 사이 재발급되면 not_found).
create function private.approval_lock_pending(p_token text) returns public.quote_approvals
language plpgsql security definer set search_path = ''
as $$
declare
  v_hash text := private.invite_hash(p_token);
  v_tenant uuid;
  v_quote_id uuid;
  v_status text;
  v_consult_id uuid;
  v_q public.quotes%rowtype;
  v_c public.consults%rowtype;
  v_ap public.quote_approvals%rowtype;
begin
  select a.tenant_id, a.quote_id into v_tenant, v_quote_id
  from public.quote_approvals a where a.token_hash = v_hash;
  if not found then
    raise exception 'not_found';
  end if;

  select t.status into v_status from public.tenants t where t.id = v_tenant;
  if v_status = 'suspended' then
    raise exception 'forbidden';
  end if;

  select * into v_q from public.quotes q
  where q.tenant_id = v_tenant and q.id = v_quote_id for update;
  if not found then
    raise exception 'not_found';
  end if;

  select * into v_c from public.consults c
  where c.tenant_id = v_tenant and c.id = v_q.consult_id for update;
  if not found then
    raise exception 'not_found';
  end if;

  select * into v_ap from public.quote_approvals a
  where a.tenant_id = v_tenant and a.token_hash = v_hash for update;
  if not found then
    raise exception 'not_found';
  end if;

  if v_ap.status <> 'pending' then
    raise exception 'conflict';
  end if;
  if v_ap.expires_at <= now() then
    raise exception 'expired';
  end if;
  if v_q.status <> 'sent' then
    raise exception 'conflict';
  end if;
  if v_c.deleted_at is not null or v_c.status = 'closed' then
    raise exception 'conflict';
  end if;

  return v_ap;
end;
$$;

-- 고객 링크 조회(service_role만): 상태만 준다. 대기 중일 때만 문서와 기한을 더한다. 원가·ID·회원 정보는 없다.
create function public.quote_approval_view(p_token text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_ap public.quote_approvals%rowtype;
  v_status text;
begin
  select * into v_ap from public.quote_approvals a
  where a.token_hash = private.invite_hash(p_token);
  if not found then
    return jsonb_build_object('state', 'not_found');
  end if;

  select t.status into v_status from public.tenants t where t.id = v_ap.tenant_id;
  if v_status = 'suspended' then
    return jsonb_build_object('state', 'unavailable');
  end if;

  if v_ap.status = 'pending' then
    if v_ap.expires_at <= now() then
      return jsonb_build_object('state', 'expired');
    end if;
    return jsonb_build_object('state', 'pending', 'docHtml', v_ap.doc_html, 'expiresAt', v_ap.expires_at);
  end if;

  return jsonb_build_object('state', case v_ap.status
    when 'approved' then 'approved'
    when 'revision' then 'revision'
    else 'void' end);
end;
$$;

-- 고객 승인(service_role만): 저장된 견적서 HTML(p_doc_html, 서명 칸 포함)과 이름·PNG로 온라인 서명본을 만든다.
-- 서명자 열은 링크를 만든 사람이다. 확인 순서: 링크 잠금(lock 함수) → 입력 형식(invalid_input).
create function public.quote_approval_approve(p_token text, p_signer_name text, p_signature_png text, p_doc_html text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_ap public.quote_approvals%rowtype;
  v_consult uuid;
  v_sig uuid;
  v_quote_no text;
begin
  v_ap := private.approval_lock_pending(p_token);

  if p_signer_name is null or char_length(btrim(p_signer_name)) not between 1 and 60 then
    raise exception 'invalid_input';
  end if;
  if p_signature_png is null
     or p_signature_png !~ '^data:image/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$'
     or char_length(p_signature_png) > 273090 then
    raise exception 'invalid_input';
  end if;
  if p_doc_html is null or octet_length(p_doc_html) > 1048576 then
    raise exception 'invalid_input';
  end if;

  select q.consult_id, q.quote_no into v_consult, v_quote_no
  from public.quotes q where q.tenant_id = v_ap.tenant_id and q.id = v_ap.quote_id;

  insert into public.quote_signatures (tenant_id, quote_id, signed_by, signer_name, signature_png,
                                       snapshot, doc_html, supplier, channel)
  values (v_ap.tenant_id, v_ap.quote_id, v_ap.created_by, p_signer_name, p_signature_png,
          v_ap.snapshot, p_doc_html, v_ap.supplier, 'online')
  returning id into v_sig;

  insert into public.quote_signature_costs (tenant_id, signature_id, costs)
  values (v_ap.tenant_id, v_sig, v_ap.costs);

  update public.quotes set status = 'signed'
  where tenant_id = v_ap.tenant_id and id = v_ap.quote_id;

  update public.consults set status = 'signed', signed_quote_id = v_ap.quote_id
  where tenant_id = v_ap.tenant_id and id = v_consult;

  update public.quote_approvals set status = 'approved', responded_at = now()
  where tenant_id = v_ap.tenant_id and id = v_ap.id;

  perform private.audit_as(v_ap.created_by, v_ap.tenant_id, 'quote.sign', 'quote', v_ap.quote_id::text,
    jsonb_build_object('quote_no', v_quote_no, 'signature_id', v_sig, 'channel', 'online'));
end;
$$;

-- 고객 수정 요청(service_role만): 메시지는 1~1,000자(공백만이면 안 된다).
create function public.quote_approval_revise(p_token text, p_note text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_ap public.quote_approvals%rowtype;
begin
  v_ap := private.approval_lock_pending(p_token);

  if p_note is null or btrim(p_note) = '' or char_length(p_note) > 1000 then
    raise exception 'invalid_input';
  end if;

  update public.quote_approvals set status = 'revision', note = btrim(p_note), responded_at = now()
  where tenant_id = v_ap.tenant_id and id = v_ap.id;

  update public.quotes set status = 'revision_requested'
  where tenant_id = v_ap.tenant_id and id = v_ap.quote_id;
end;
$$;

-- 함수 권한: 고객 응답 함수 셋은 service_role만. 내부 함수와 트리거 함수는 아무 API 역할에도 열지 않는다.
revoke all on function public.quote_approval_view(text), public.quote_approval_approve(text, text, text, text),
  public.quote_approval_revise(text, text)
  from public, anon, authenticated;
grant execute on function public.quote_approval_view(text), public.quote_approval_approve(text, text, text, text),
  public.quote_approval_revise(text, text)
  to service_role;

revoke all on function private.void_approvals(uuid, uuid, uuid), private.signatures_void_approvals(),
  private.approval_lock_pending(text)
  from public, anon, authenticated, service_role;
