-- 0017: 서명본(quote_signatures)과 서명 원가(quote_signature_costs), 서버 전용 서명 함수
-- 서명본과 서명 원가는 모든 역할에서 추가 전용이다(트리거). 쓰는 곳은 quote_sign_commit 하나뿐이고 service_role만 부를 수 있다.
-- 서명 함수는 업체를 인자로 받지 않는다(판정 8). 감사 기록은 private.audit_as가 실제 사용자를 남긴다.

-- 서명본. 상담이 지워져도 남도록 상담 외래키를 두지 않는다(견적안에만 묶는다).
create table public.quote_signatures (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  quote_id uuid not null,
  signed_at timestamptz not null default now(),
  signed_by uuid not null,
  signer_name text,
  signature_png text,
  agreed boolean not null default true check (agreed),
  snapshot jsonb not null,
  doc_html text not null,
  supplier jsonb not null,
  primary key (tenant_id, id),
  unique (tenant_id, quote_id),
  foreign key (tenant_id, quote_id) references public.quotes (tenant_id, id),
  constraint quote_signatures_signer_name_check check (
    signer_name is not null and char_length(btrim(signer_name)) between 1 and 60),
  constraint quote_signatures_signature_png_check check (
    signature_png is not null
    and signature_png ~ '^data:image/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$'
    and char_length(signature_png) <= 273090),
  constraint quote_signatures_snapshot_check check (
    jsonb_typeof(snapshot) = 'object'
    and not jsonb_path_exists(snapshot, 'lax $.**.cost')
    and octet_length(snapshot::text) <= 262144),
  constraint quote_signatures_doc_html_check check (octet_length(doc_html) <= 1048576),
  constraint quote_signatures_supplier_check check (
    jsonb_typeof(supplier) = 'object' and octet_length(supplier::text) <= 8192)
);

-- 서명 원가. 서명본과 짝이며 서명본 행이 남는 한 함께 남는다.
create table public.quote_signature_costs (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  signature_id uuid not null,
  costs jsonb not null check (jsonb_typeof(costs) = 'object' and octet_length(costs::text) <= 262144),
  primary key (tenant_id, signature_id),
  foreign key (tenant_id, signature_id) references public.quote_signatures (tenant_id, id)
);

-- 추가 전용: 행 수정·삭제와 표 비우기를 모든 역할에서 막는다(가격표 버전 표와 같은 방식)
create function private.signatures_block() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'quote signatures are append-only';
end;
$$;

create trigger quote_signatures_no_change
  before update or delete on public.quote_signatures
  for each row execute function private.signatures_block();

create trigger quote_signatures_no_truncate
  before truncate on public.quote_signatures
  for each statement execute function private.signatures_block();

create trigger quote_signature_costs_no_change
  before update or delete on public.quote_signature_costs
  for each row execute function private.signatures_block();

create trigger quote_signature_costs_no_truncate
  before truncate on public.quote_signature_costs
  for each statement execute function private.signatures_block();

-- RLS: 서명본은 견적안이 보일 때, 서명 원가는 cost 권한과 서명본이 보일 때만 읽는다
alter table public.quote_signatures enable row level security;

create policy quote_signatures_select on public.quote_signatures
  for select to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and exists (
      select 1 from public.quotes q
      where q.tenant_id = quote_signatures.tenant_id and q.id = quote_signatures.quote_id
    )
  );

alter table public.quote_signature_costs enable row level security;

create policy quote_signature_costs_select on public.quote_signature_costs
  for select to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and (select private.has_perm('cost')) is true
    and exists (
      select 1 from public.quote_signatures s
      where s.tenant_id = quote_signature_costs.tenant_id and s.id = quote_signature_costs.signature_id
    )
  );

-- 표 권한: 읽기만 연다. service_role도 직접 쓰지 못한다(쓰기는 quote_sign_commit만, 정의자 권한으로).
-- service_role은 Edge Function이 서명본을 읽도록 select만 받는다.
revoke all on public.quote_signatures, public.quote_signature_costs from public, anon, authenticated, service_role;
grant select on public.quote_signatures, public.quote_signature_costs to authenticated, service_role;

-- 감사 기록을 명시한 사용자로 남긴다. 서명 함수 안에서만 부르므로 API 역할에는 열지 않는다.
create function private.audit_as(p_actor uuid, p_tenant uuid, p_action text, p_entity text, p_entity_id text, p_detail jsonb)
returns void
language sql security definer set search_path = ''
as $$
  insert into public.audit_log (tenant_id, actor, action, entity, entity_id, detail)
  values (p_tenant, p_actor, p_action, p_entity, p_entity_id, coalesce(p_detail, '{}'::jsonb))
$$;

-- 서명 함수: 서버 키(service_role)만 부른다. 사용자 id는 호출한 서버가 검증된 사용자에 대해 넘긴다.
-- 확인 순서(한 트랜잭션): 멤버십 → 업체 중지 → sign 권한 → 견적안 잠금 → 상담 잠금·보기 → 초안·버전 → 입력 → 저장.
create function public.quote_sign_commit(
  p_user uuid,
  p_quote_id uuid,
  p_quote_version integer,
  p_signer_name text,
  p_signature_png text,
  p_snapshot jsonb,
  p_costs jsonb,
  p_doc_html text,
  p_supplier jsonb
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

  -- 6. 초안이어야 하고 버전이 맞아야 한다(서명 뒤 두 번째 서명은 여기서 막힌다)
  if v_quote.status <> 'draft' or v_quote.version is distinct from p_quote_version then
    raise exception 'conflict';
  end if;

  -- 7. 문이 하나 이상이고 원가 인자가 있어야 한다. 나머지 모양은 표 CHECK가 본다.
  if jsonb_array_length(v_quote.input -> 'doors') < 1 or p_costs is null then
    raise exception 'invalid_input';
  end if;

  -- 8. 서명본과 서명 원가를 넣고, 견적안·상담을 서명 상태로 바꾸고, 감사 기록을 남긴다
  insert into public.quote_signatures (tenant_id, quote_id, signed_by, signer_name, signature_png, snapshot, doc_html, supplier)
  values (v_tenant, p_quote_id, p_user, p_signer_name, p_signature_png, p_snapshot, p_doc_html, p_supplier)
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

-- 함수 권한: 서명 함수는 service_role만. 블록 트리거와 감사 함수는 아무에게도 열지 않는다.
revoke all on function public.quote_sign_commit(uuid, uuid, integer, text, text, jsonb, jsonb, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.quote_sign_commit(uuid, uuid, integer, text, text, jsonb, jsonb, text, jsonb)
  to service_role;

revoke all on function private.audit_as(uuid, uuid, text, text, text, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function private.signatures_block()
  from public, anon, authenticated, service_role;
