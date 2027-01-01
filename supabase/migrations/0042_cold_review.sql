-- 0042: 전수 검토에서 나온 수정

-- 1. 잠금 순서를 상담 → 견적안으로 통일한다. 시공 완료·상담 종료·삭제는 상담을 먼저 잠그는데
--    서명·승인 경로는 견적안을 먼저 잠가, 같은 상담에서 겹치면 교착으로 한쪽이 실패했다.
--    아래 다섯 함수는 앞선 정의에서 견적안 잠금을 lock_quote 호출로 바꾼 것이다.
create function private.lock_quote(p_tenant uuid, p_quote uuid) returns public.quotes
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote public.quotes%rowtype;
  v_consult_locked boolean;
begin
  -- 승인 대기(sent)만 상담부터 잠근다. 초안은 직접 수정이 견적안 → 상담 순서라 같은 순서를 지켜야 한다.
  perform 1 from public.consults c
  where c.tenant_id = p_tenant
    and c.id = (select q.consult_id from public.quotes q where q.tenant_id = p_tenant and q.id = p_quote and q.status = 'sent')
  for update;
  v_consult_locked := found;
  -- 상담을 기다리는 사이 승인 대기가 풀렸으면 초안 직접 수정(견적안 → 상담)과 순서가 엇갈린다. 견적안을 잡기 전에 물러난다.
  -- 상담을 잡은 뒤에는 sent가 바뀌지 않는다(바꾸는 함수가 모두 상담부터 잠근다).
  if v_consult_locked and not exists (
    select 1 from public.quotes q where q.tenant_id = p_tenant and q.id = p_quote and q.status = 'sent'
  ) then
    raise exception 'conflict';
  end if;

  select * into v_quote from public.quotes q
  where q.tenant_id = p_tenant and q.id = p_quote for update;
  if not found then
    raise exception 'not_found';
  end if;
  -- 기다리는 사이 승인 대기가 됐으면 상담을 나중에 잠그게 되어 고객 승인과 교착한다. 다시 시도하게 한다.
  if v_quote.status = 'sent' and not v_consult_locked then
    raise exception 'conflict';
  end if;
  return v_quote;
end;
$$;

revoke all on function private.lock_quote(uuid, uuid) from public, anon, authenticated, service_role;

-- 구성원 제거가 대기 링크를 취소할 때도 상담 → 견적안 순서로 잠근다. 견적안을 초안으로 되돌리면 상담을
-- 잠그게 되어, 상담을 먼저 잡는 고객 승인과 교착했다. 그 밖은 0032 정의와 같다.
create or replace function private.void_holder_approvals(p_tenant uuid, p_user uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_quotes uuid[];
begin
  perform 1 from public.consults c
  where c.tenant_id = p_tenant and c.id in (
    select q.consult_id from public.quotes q
    join public.quote_approvals a on a.tenant_id = q.tenant_id and a.quote_id = q.id
    where a.tenant_id = p_tenant and a.status = 'pending' and a.issued_by = p_user)
  order by c.id
  for update;

  perform 1 from public.quotes q
  where q.tenant_id = p_tenant and q.id in (
    select a.quote_id from public.quote_approvals a
    where a.tenant_id = p_tenant and a.status = 'pending' and a.issued_by = p_user)
  order by q.id
  for update;

  with gone as (
    update public.quote_approvals a set status = 'void'
    where a.tenant_id = p_tenant and a.status = 'pending' and a.issued_by = p_user
    returning a.quote_id
  )
  select coalesce(array_agg(quote_id), '{}') into v_quotes from gone;

  update public.quotes q set status = 'draft'
  where q.tenant_id = p_tenant and q.id = any (v_quotes) and q.status = 'sent';

  if cardinality(v_quotes) > 0 then
    perform private.audit(p_tenant, 'quote.approval_void_on_removal', 'membership', p_user::text,
      jsonb_build_object('count', cardinality(v_quotes)));
  end if;
end;
$$;

-- 구성원 제거·관리 작업의 업체 행 잠금은 for no key update로 둔다. 서로와 승인 링크 발급(for share)은 그대로

-- 줄을 서고, 외래키 확인(for key share)만 지나간다. for update는 상담을 잡은 채 서명 행을 넣는 승인과 교착했다.

-- 아래 네 함수는 잠금 세기 말고는 앞선 정의(0030·0009·0005·0032)와 같다.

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
  select t.status into v_status from public.tenants t where t.id = v_tenant for no key update;
  if private.current_tenant() is distinct from v_tenant
     or v_status = 'suspended' or private.has_perm('members') is not true then
    raise exception 'forbidden';
  end if;
  return v_tenant;
end;
$$;

create or replace function private.expire_invites_on_removal() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_count integer;
begin
  -- 업체 행을 먼저 잠근다: 구성원 RPC와 초대 수락은 업체 -> 초대 순서로 잠근다.
  -- 단, auth.users 삭제의 연쇄 삭제는 memberships 행을 먼저 잠그고 나서 이 트리거가 업체 잠금을 잡는다.
  -- 그래서 같은 사용자를 건드리는 구성원 RPC와 교착될 수 있다. Postgres가 한쪽을 중단시키며, 재시도가 해결책이다.
  perform 1 from public.tenants t where t.id = old.tenant_id for no key update;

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

create or replace function private.guard_last_owner() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
begin
  for v_tenant in select distinct o.tenant_id from old_table o where o.role = 'owner' order by o.tenant_id loop
    perform 1 from public.tenants t where t.id = v_tenant for no key update;
    if not exists (
      select 1 from public.memberships m where m.tenant_id = v_tenant and m.role = 'owner'
    ) then
      raise exception 'last owner';
    end if;
  end loop;
  return null;
end;
$$;

create or replace function private.void_approvals_on_removal() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.tenants t where t.id = old.tenant_id for no key update;
  perform private.void_holder_approvals(old.tenant_id, old.user_id);
  return null;
end;
$$;

-- 서명 시각(p_signed_at)은 서버 함수가 문서에 찍은 시각이다. 트랜잭션 시각을 따로 쓰면 분 경계에서 둘이 어긋난다.
drop function public.quote_sign_commit(uuid, uuid, integer, text, text, jsonb, jsonb, text, jsonb, timestamptz);

create function public.quote_sign_commit(
  p_user uuid,
  p_quote_id uuid,
  p_quote_version integer,
  p_signer_name text,
  p_signature_png text,
  p_snapshot jsonb,
  p_costs jsonb,
  p_doc_html text,
  p_supplier jsonb,
  p_costs_at timestamptz default null,
  p_signed_at timestamptz default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_status text;
  v_quote public.quotes%rowtype;
  v_consult public.consults%rowtype;
  v_sig uuid;
begin
  -- 1. 사용자의 멤버십으로 업체를 정한다(사용자당 업체 1개)
  select m.tenant_id into v_tenant from public.memberships m where m.user_id = p_user;
  if not found then
    raise exception 'forbidden';
  end if;

  -- 2. 중지된 업체는 서명할 수 없다
  select t.status into v_status from public.tenants t where t.id = v_tenant;
  if v_status = 'suspended' then
    raise exception 'forbidden';
  end if;

  -- 3. sign 권한
  if private.user_has_perm(p_user, v_tenant, 'sign') is not true then
    raise exception 'forbidden';
  end if;

  -- 4. 견적안 잠금 (같은 업체만)
  v_quote := private.lock_quote(v_tenant, p_quote_id);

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

  -- 6. 초안이어야 하고 버전이 맞아야 한다(서명 뒤 두 번째 서명은 여기서 막힌다)
  if v_quote.status <> 'draft' or v_quote.version is distinct from p_quote_version then
    raise exception 'conflict';
  end if;

  -- 7. 문이 하나 이상이고 원가 인자가 있어야 한다. 나머지 모양은 표 CHECK가 본다.
  if jsonb_array_length(v_quote.input -> 'doors') < 1 or p_costs is null then
    raise exception 'invalid_input';
  end if;

  -- 함수가 원가를 읽은 뒤 바뀌었으면 거절한다. 행이 없었으면 '-infinity'를 보낸다. null이면 보지 않는다(배포 전 함수).
  if p_costs_at is not null and p_costs_at is distinct from coalesce(
       (select qc.updated_at from public.quote_costs qc where qc.tenant_id = v_tenant and qc.quote_id = p_quote_id),
       '-infinity') then
    raise exception 'conflict';
  end if;

  -- 8. 서명본과 서명 원가를 넣고, 견적안·상담을 서명 상태로 바꾸고, 감사 기록을 남긴다
  insert into public.quote_signatures (tenant_id, quote_id, signed_by, signer_name, signature_png, snapshot, doc_html, supplier, signed_at)
  values (v_tenant, p_quote_id, p_user, p_signer_name, p_signature_png, p_snapshot, p_doc_html, p_supplier,
    coalesce(p_signed_at, now()))
  returning id into v_sig;

  insert into public.quote_signature_costs (tenant_id, signature_id, costs)
  values (v_tenant, v_sig, p_costs);

  update public.quotes set status = 'signed'
  where tenant_id = v_tenant and id = p_quote_id;

  update public.consults set status = 'signed', signed_quote_id = p_quote_id
  where tenant_id = v_tenant and id = v_consult.id;

  perform private.audit_as(p_user, v_tenant, 'quote.sign', 'quote', p_quote_id::text,
    jsonb_build_object('quote_no', v_quote.quote_no, 'signature_id', v_sig));

  return v_sig;
end;
$$;

revoke all on function public.quote_sign_commit(uuid, uuid, integer, text, text, jsonb, jsonb, text, jsonb, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.quote_sign_commit(uuid, uuid, integer, text, text, jsonb, jsonb, text, jsonb, timestamptz, timestamptz) to service_role;

create or replace function public.quote_approval_create(
  p_user uuid,
  p_quote_id uuid,
  p_quote_version integer,
  p_snapshot jsonb,
  p_costs jsonb,
  p_doc_html text,
  p_supplier jsonb,
  p_costs_at timestamptz default null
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

  -- 링크를 발급하면 끝에 업체 행을 공유 잠금한다(approval_issuer). 구성원 제거(업체 → 상담 → 견적안)와 같은
  -- 순서가 되게 먼저 잠근다. 견적안을 잡은 채 업체를 기다리면 제거와 교착했다.
  perform 1 from public.tenants t where t.id = v_tenant for share;
  -- 4. 견적안 잠금 (같은 업체만)
  v_quote := private.lock_quote(v_tenant, p_quote_id);

  -- 5. 상담 잠금. 지워졌거나 이 사용자가 볼 수 없으면 not_found, 종료됐으면 consult_closed
  select * into v_consult from public.consults c
  where c.tenant_id = v_tenant and c.id = v_quote.consult_id for update;
  if not found
     or v_consult.deleted_at is not null
     or private.consult_access(p_user, v_tenant, v_consult.created_by, v_consult.assignee_id, false) is not true then
    raise exception 'not_found';
  end if;
  -- 취소·재발급과 같은 쓰기 권한이 있어야 만든다
  if private.consult_access(p_user, v_tenant, v_consult.created_by, v_consult.assignee_id, true) is not true then
    raise exception 'forbidden';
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

  -- 함수가 원가를 읽은 뒤 바뀌었으면 거절한다. 행이 없었으면 '-infinity'를 보낸다. null이면 보지 않는다(배포 전 함수).
  if p_costs_at is not null and p_costs_at is distinct from coalesce(
       (select qc.updated_at from public.quote_costs qc where qc.tenant_id = v_tenant and qc.quote_id = p_quote_id),
       '-infinity') then
    raise exception 'conflict';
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

create or replace function public.quote_approval_cancel(p_quote_id uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote public.quotes%rowtype;
  v_consult public.consults%rowtype;
begin
  -- 상담, 견적안 순서로 잠근다
  v_quote := private.lock_quote(private.current_tenant(), p_quote_id);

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

create or replace function public.quote_approval_reissue(p_quote_id uuid) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_quote public.quotes%rowtype;
  v_consult public.consults%rowtype;
  v_approval public.quote_approvals%rowtype;
  v_token text;
begin
  -- 링크를 발급하면 끝에 업체 행을 공유 잠금한다(approval_issuer). 구성원 제거(업체 → 상담 → 견적안)와 같은
  -- 순서가 되게 먼저 잠근다. 견적안을 잡은 채 업체를 기다리면 제거와 교착했다.
  perform 1 from public.tenants t where t.id = private.current_tenant() for share;
  v_quote := private.lock_quote(private.current_tenant(), p_quote_id);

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

create or replace function private.approval_lock_pending(p_token text) returns public.quote_approvals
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

  v_q := private.lock_quote(v_tenant, v_quote_id);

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
  if private.user_has_perm(v_ap.issued_by, v_tenant, 'sign') is not true then
    raise exception 'conflict';
  end if;

  return v_ap;
end;
$$;

-- 2. 문 30개에 자동 항목이 많이 붙은 정상 견적은 스냅샷이 256KiB를 넘어 서명·승인 요청에서 거절됐다.
alter table public.quote_signatures drop constraint quote_signatures_snapshot_check;
alter table public.quote_signatures add constraint quote_signatures_snapshot_check check (
  jsonb_typeof(snapshot) = 'object'
  and not jsonb_path_exists(snapshot, 'lax $.**.cost')
  and octet_length(snapshot::text) <= 1048576);

alter table public.quote_signature_costs drop constraint quote_signature_costs_costs_check;
alter table public.quote_signature_costs add constraint quote_signature_costs_costs_check check (
  jsonb_typeof(costs) = 'object' and octet_length(costs::text) <= 1048576);

alter table public.quote_approvals drop constraint quote_approvals_snapshot_check;
alter table public.quote_approvals add constraint quote_approvals_snapshot_check check (
  jsonb_typeof(snapshot) = 'object'
  and not jsonb_path_exists(snapshot, 'lax $.**.cost')
  and octet_length(snapshot::text) <= 1048576);

alter table public.quote_approvals drop constraint quote_approvals_costs_check;
alter table public.quote_approvals add constraint quote_approvals_costs_check check (
  jsonb_typeof(costs) = 'object' and octet_length(costs::text) <= 1048576);

-- 3. 비율 ↔ 금액 단위 전환. 옵션 금액 초기화와 단위 변경이 따로 저장돼, 중간에 실패하면 옵션 가격이 0원으로 남았다.
--    호출한 사람의 권한(RLS)으로 한 번에 바꾼다.
create function public.option_group_set_unit(p_group uuid, p_from text, p_unit text, p_qty_basis text, p_seen jsonb) returns void
language plpgsql security invoker set search_path = ''
as $$
declare
  v_old text;
  v_rows bigint;
begin
  select g.unit into v_old from public.option_groups g where g.id = p_group for update;
  if not found then
    raise exception 'not_found';
  end if;
  -- 화면이 읽은 단위가 아니면 확인 창의 전제(옵션 금액의 뜻)가 달라졌으므로 바꾸지 않는다
  if v_old is distinct from p_from then
    raise exception 'conflict';
  end if;
  update public.option_groups set unit = p_unit, qty_basis = p_qty_basis where id = p_group;
  -- 그 사이 업체 중지·권한 회수가 커밋되면 RLS가 오류 없이 0행만 바꾼다. 일부만 바뀐 채 성공하지 않는다
  if not found then
    raise exception 'forbidden';
  end if;
  -- 비율 경계를 넘을 때만 비운다
  if (v_old = 'percent') is distinct from (p_unit = 'percent') then
    -- 확인 창에 없던 옵션이나 그 사이 바뀐 금액은 지우지 않는다: 화면이 본 [id, 판매가, 원가] 목록과 같아야 한다.
    -- 새 옵션 추가는 위의 그룹 행 잠금(for update)에 막힌다.
    -- 비교는 잠근 행으로만 한다: 업체 중지로 잠그지 못한 금액은 재개 뒤 바뀔 수 있다
    if p_seen is distinct from (
      select coalesce(jsonb_agg(jsonb_build_array(l.id, l.price, l.cost) order by l.id), '[]'::jsonb)
      from (select o.id, o.price, o.cost from public.options o where o.group_id = p_group order by o.id for update) l) then
      raise exception 'conflict';
    end if;
    update public.options set price = 0, cost = null where group_id = p_group;
    get diagnostics v_rows = row_count;
    if v_rows <> jsonb_array_length(p_seen) then
      raise exception 'forbidden';
    end if;
  end if;
end;
$$;

-- 옵션 판매가·원가를 쓸 때 화면이 본 단위가 그대로인지 거르는 계산 열(PostgREST 필터).
-- volatile이어야 단위 전환을 기다린 뒤의 재확인에서 새 단위를 읽는다.
create function public.option_is_percent(public.options) returns boolean
language sql volatile set search_path = ''
as $$ select g.unit = 'percent' from public.option_groups g where g.id = $1.group_id $$;
revoke all on function public.option_is_percent(public.options) from public, anon;
grant execute on function public.option_is_percent(public.options) to authenticated, service_role;

revoke all on function public.option_group_set_unit(uuid, text, text, text, jsonb) from public, anon;
grant execute on function public.option_group_set_unit(uuid, text, text, text, jsonb) to authenticated;

-- 4. 파기(pnpm purge)는 행이 없고 하루가 지난 파일을 지운다. 로그인한 사람의 사진 행은 두 파일이 있고
--    23시간이 안 됐을 때만 받아, '행은 있는데 파일이 없는' 상태가 생기지 않게 한다(파기 대상과 겹치지 않는다).
--    복원처럼 로그인 없이 넣는 행은 보지 않는다. 권한 검사(RLS) 뒤에 돌도록 after 트리거로 둔다.
-- 파일 삭제 판정(photo_object_deletable)과 겹치지 않게 업체별 잠금을 건다. 사진·상담별로 나누면 여러 파일을 한 번에
-- 지우는 거래와 순서가 엇갈려 교착했다. 상담 행을 잠그는 insert_guard보다 먼저 돌게 이름을 정한다(트리거는 이름순).
-- 자기 업체의 잠금만 잡는다. 남의 업체 id를 넣은 행은 뒤의 RLS가 거절한다.
create function private.consult_photo_file_lock() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if private.current_tenant() is not null then
    perform pg_advisory_xact_lock(hashtextextended('photo_files:' || private.current_tenant()::text, 0));
  end if;
  return new;
end;
$$;

revoke all on function private.consult_photo_file_lock() from public, anon, authenticated, service_role;

create trigger consult_photos_file_lock
  before insert on public.consult_photos
  for each row execute function private.consult_photo_file_lock();

create function private.consult_photo_file_fresh() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    return null;
  end if;
  -- 업체별 잠금은 consult_photos_file_lock이 이미 잡았다. 삭제 판정이 먼저였으면 아래 조회에 파일이 없다.
  if (
    select count(*) from storage.objects o
    where o.bucket_id = 'consult-photos' and o.created_at >= now() - interval '23 hours'
      and o.name in (
        format('%s/%s/%s.jpg', new.tenant_id, new.consult_id, new.id),
        format('%s/%s/%s.thumb.jpg', new.tenant_id, new.consult_id, new.id))
  ) < 2 then
    raise exception 'photo_file_stale';
  end if;
  return null;
end;
$$;

revoke all on function private.consult_photo_file_fresh() from public, anon, authenticated, service_role;

-- 등록이 먼저면 삭제 판정이 그 커밋을 기다렸다가 행을 보고 거절한다. volatile이라 잠금 뒤의 조회는 새로 읽는다.
create or replace function private.photo_object_deletable(p_name text, p_owner text) returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_parts uuid[];
begin
  v_parts := private.photo_path_parts(p_name);
  if v_parts is null then
    return false;
  end if;
  -- 권한을 먼저 본다. 지울 수 없는 사람은 남의 사진 잠금을 잡지 않는다.
  -- p_owner가 NULL이면 식이 NULL이 된다. 참일 때만 지나간다.
  if (private.photo_object_access(p_name, true) or (auth.uid() is not null and p_owner = auth.uid()::text)) is not true then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('photo_files:' || v_parts[1]::text, 0));
  return not exists (
    select 1 from public.consult_photos p
    where p.tenant_id = v_parts[1] and p.consult_id = v_parts[2] and p.id = v_parts[3]
  );
end;
$$;

create trigger consult_photos_stale_file
  after insert on public.consult_photos
  for each row execute function private.consult_photo_file_fresh();

-- 5. 승인 대기 견적안의 직접 쓰기(값이 같은 재저장·삭제 포함)와 원가 쓰기는 거절한다. 상담을 잠그기 전에
--    거절해야, 상담 → 견적안 순서인 고객 승인과 교착하지 않는다. 서버 함수(security definer)의 상태 전환은 걸리지 않는다. 트리거는 이름순으로 돌므로 quotes_consult_open·quote_costs_guard보다 앞선 이름을 쓴다.
create function private.quote_sent_reject() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  raise exception 'quote_locked';
end;
$$;

revoke all on function private.quote_sent_reject() from public, anon, authenticated, service_role;

create trigger quotes_a_sent_reject
  before update or delete on public.quotes
  for each row when (old.status = 'sent' and current_user = 'authenticated')
  execute function private.quote_sent_reject();

create function private.quote_costs_sent_reject() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- 권한이 없는 사람에게는 상태를 드러내지 않는다(RLS가 42501로 거절한다)
  perform 1 from public.quotes q
  where q.tenant_id = new.tenant_id and q.id = new.quote_id and q.status = 'sent'
    and (auth.uid() is null
      or (coalesce(private.has_perm('cost'), false) and private.my_consult_writable(new.tenant_id, q.consult_id)));
  if found then
    raise exception 'quote_locked';
  end if;
  return new;
end;
$$;

revoke all on function private.quote_costs_sent_reject() from public, anon, authenticated, service_role;

create trigger quote_costs_a_sent_reject
  before insert or update on public.quote_costs
  for each row execute function private.quote_costs_sent_reject();

-- 6. 직접 입력이 바뀌는 저장은 DB가 원가 행을 지운다. 화면이 원가를 읽은 뒤 다른 기기가 바꾼 원가가 지워지지 않게,
--    견적안을 잠그고 원가가 읽은 값 그대로일 때만 고친다. 원가 저장 함수도 견적안부터 잠가 순서가 같다.
create function public.quote_input_update(p_quote uuid, p_version integer, p_input jsonb, p_expected_costs jsonb)
returns table (version integer)
language plpgsql security invoker set search_path = ''
as $$
begin
  -- 견적안 → 원가 행 순서(직접 갱신이 원가 행을 지우는 순서와 같다)
  perform 1 from public.quotes q where q.id = p_quote for update;
  if coalesce((select c.custom from public.quote_costs c where c.quote_id = p_quote), '[]') is distinct from p_expected_costs then
    raise exception 'conflict';
  end if;
  return query update public.quotes q set input = p_input
    where q.id = p_quote and q.version = p_version returning q.version;
end;
$$;

revoke all on function public.quote_input_update(uuid, integer, jsonb, jsonb) from public, anon;
grant execute on function public.quote_input_update(uuid, integer, jsonb, jsonb) to authenticated;

-- 7. 원가 저장. 원가는 직접 입력 줄에 순서로 붙으므로, 견적안 버전과 원가가 읽은 값 그대로일 때만 한 번에 쓴다.
--    따로 쓰면 그 사이 다른 기기가 바꾼 직접 입력 줄에 옛 원가가 붙었다.
create function public.quote_costs_save(p_quote uuid, p_version integer, p_expected jsonb, p_custom jsonb) returns void
language plpgsql security invoker set search_path = ''
as $$
begin
  perform 1 from public.quotes q where q.id = p_quote and q.version = p_version for update;
  if not found then
    raise exception 'conflict';
  end if;
  if coalesce((select c.custom from public.quote_costs c where c.quote_id = p_quote), '[]') is distinct from p_expected then
    raise exception 'conflict';
  end if;
  update public.quote_costs set custom = p_custom where quote_id = p_quote;
  if not found then
    insert into public.quote_costs (quote_id, custom) values (p_quote, p_custom);
  end if;
end;
$$;

revoke all on function public.quote_costs_save(uuid, integer, jsonb, jsonb) from public, anon;
grant execute on function public.quote_costs_save(uuid, integer, jsonb, jsonb) to authenticated;

-- 8. 파기(retention_purge)는 consults의 트리거를 꺼 표를 잠근 뒤 대상을 고른다. AS 표는 잠그지 않아, 그 사이에
--    저장한 AS가 상담과 함께 지워졌다. AS 저장이 consults의 쓰기 잠금을 먼저 잡게 해 파기와 차례로 돌게 한다.
--    행 잠금을 쥔 채 기다리면 파기와 교착하므로 다른 트리거보다 먼저 돌게 이름을 정한다(트리거는 이름순).
create function private.consult_services_purge_wait() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  lock table public.consults in row exclusive mode;
  return new;
end;
$$;
revoke all on function private.consult_services_purge_wait() from public, anon, authenticated, service_role;
create trigger consult_services_a_purge_wait
  before insert on public.consult_services
  for each row execute function private.consult_services_purge_wait();

-- 9. ZIP 저장 직전의 확인. 권한과 상담을 따로 물으면 그 사이에 회수된 열람권을 놓친다.
--    한 문장이라 같은 시점을 본다. 볼 수 없는 상담은 호출한 사람의 RLS가 가린다.
create function public.case_download_allowed(p_tenant uuid, p_consults uuid[]) returns boolean
language sql stable security invoker set search_path = ''
as $$
  select coalesce(
    p_tenant = private.current_tenant()
    and private.has_perm('download')
    and not exists (
      select 1 from unnest(p_consults) as w (id)
      where not exists (select 1 from public.consults c where c.tenant_id = p_tenant and c.id = w.id)),
    false)
$$;
revoke all on function public.case_download_allowed(uuid, uuid[]) from public, anon;
grant execute on function public.case_download_allowed(uuid, uuid[]) to authenticated;
