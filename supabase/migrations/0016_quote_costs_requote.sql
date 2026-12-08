-- 0016: 견적안 원가(quote_costs)와 재견적(quote_requote)
-- 원가는 입력 JSON 밖에 둔다(판정 1). 원가 행은 견적안의 직접 입력과 같은 길이의 배열로 짝을 맞춘다(판정 2).
-- 서명본의 원가(quote_signature_costs)와 서명 함수는 이후 마이그레이션 몫.

-- 원가 배열 모양: 배열이고, 최대 30개, 원소는 null 또는 0~1000000000000 정수
create function private.valid_quote_costs(p jsonb) returns boolean
language plpgsql immutable set search_path = ''
as $$
declare
  v jsonb;
  v_num numeric;
begin
  if jsonb_typeof(p) is distinct from 'array' then return false; end if;
  if jsonb_array_length(p) > 30 then return false; end if;
  for v in select e.value from jsonb_array_elements(p) e loop
    if jsonb_typeof(v) = 'null' then
      continue;
    end if;
    if jsonb_typeof(v) is distinct from 'number' then return false; end if;
    v_num := (v #>> '{}')::numeric;
    if v_num not between 0 and 1000000000000 then return false; end if;
    if v_num <> trunc(v_num) then return false; end if;
  end loop;
  return true;
end;
$$;

-- 견적안 원가 표: 견적안당 한 행. 짝은 견적안의 input->'custom'과 같은 길이다.
create table public.quote_costs (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  quote_id uuid not null,
  custom jsonb not null check (private.valid_quote_costs(custom)),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, quote_id),
  foreign key (tenant_id, quote_id) references public.quotes (tenant_id, id) on delete cascade
);

-- 원가 행 쓰기 전 검사: 상담이 종료되지 않았고(판정 5), 견적안이 초안이어야 하며(서명 후 고정),
-- 길이가 직접 입력과 같아야 한다. 정의자 권한이라 RLS보다 먼저 돈다. 그래서 API 호출자는
-- 원가 권한과 상담 쓰기 범위가 없으면 상태를 알려주지 않고 그냥 넘긴다(RLS가 42501로 거부).
-- auth.uid()가 null인 경로(서비스·시험)와 재견적의 복사(정의자 호출)는 검사를 그대로 한다.
-- 재견적 복사: 호출자가 원가 권한이 없어도 복사는 성공한다(정의자 호출이고 원본 행은 이미 검사를 통과했다).
create function private.quote_costs_guard() returns trigger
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
  where q.tenant_id = new.tenant_id and q.id = new.quote_id;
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

  if v_status <> 'draft' then
    raise exception 'quote_signed';
  end if;
  if jsonb_typeof(new.custom) = 'array'
     and jsonb_array_length(new.custom) <> jsonb_array_length(v_input -> 'custom') then
    raise exception 'invalid_input';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

-- 견적안의 직접 입력이 바뀌면 그 견적안의 원가 행을 지운다(판정 2). 문만 바뀌면 남긴다.
create function private.quotes_custom_changed() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.input -> 'custom' is distinct from old.input -> 'custom' then
    delete from public.quote_costs qc
    where qc.tenant_id = new.tenant_id and qc.quote_id = new.id;
  end if;
  return null;
end;
$$;

create trigger quote_costs_guard
  before insert or update on public.quote_costs
  for each row execute function private.quote_costs_guard();

create trigger quotes_custom_costs
  after update on public.quotes
  for each row execute function private.quotes_custom_changed();

-- RLS: 보기·쓰기 모두 원가 권한(cost)과 견적안이 보이는 조건이 필요하다. 쓰기는 상담 쓰기 범위까지.
alter table public.quote_costs enable row level security;

create policy quote_costs_select on public.quote_costs
  for select to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and (select private.has_perm('cost')) is true
    and exists (
      select 1 from public.quotes q
      where q.tenant_id = quote_costs.tenant_id and q.id = quote_costs.quote_id
    )
  );

create policy quote_costs_insert on public.quote_costs
  for insert to authenticated
  with check (
    tenant_id = (select private.current_tenant())
    and (select private.has_perm('cost')) is true
    and exists (
      select 1 from public.quotes q
      where q.tenant_id = quote_costs.tenant_id and q.id = quote_costs.quote_id
        and private.my_consult_writable(q.tenant_id, q.consult_id)
    )
  );

create policy quote_costs_update on public.quote_costs
  for update to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and (select private.has_perm('cost')) is true
    and exists (
      select 1 from public.quotes q
      where q.tenant_id = quote_costs.tenant_id and q.id = quote_costs.quote_id
        and private.my_consult_writable(q.tenant_id, q.consult_id)
    )
  )
  with check (
    tenant_id = (select private.current_tenant())
    and (select private.has_perm('cost')) is true
    and exists (
      select 1 from public.quotes q
      where q.tenant_id = quote_costs.tenant_id and q.id = quote_costs.quote_id
        and private.my_consult_writable(q.tenant_id, q.consult_id)
    )
  );

-- 표 권한: 쓰기 열만 연다. 삭제는 견적안 삭제의 외래키 연쇄로만 일어난다.
revoke all on public.quote_costs from public, anon, authenticated;
grant select on public.quote_costs to authenticated;
grant insert (quote_id, custom) on public.quote_costs to authenticated;
grant update (custom) on public.quote_costs to authenticated;

-- 재견적: 서명된 견적안을 바탕으로 새 초안을 만든다. 입력·가격표 버전·원가 행은 서버가 복사한다.
-- 오류 순서: 안 보이면 not_found, 쓸 수 없으면 forbidden, 원본이 서명본이 아니면 conflict,
-- 상담이 종료됐으면 견적안 트리거가 consult_closed를 낸다.
create function public.quote_requote(p_quote_id uuid) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_consult uuid;
  v_status text;
  v_pv uuid;
  v_input jsonb;
  v_created_by uuid;
  v_assignee uuid;
  v_new uuid;
begin
  select q.tenant_id, q.consult_id, q.status, q.price_list_version_id, q.input, c.created_by, c.assignee_id
    into v_tenant, v_consult, v_status, v_pv, v_input, v_created_by, v_assignee
  from public.quotes q
  join public.consults c on c.tenant_id = q.tenant_id and c.id = q.consult_id
  where q.tenant_id = private.current_tenant()
    and q.id = p_quote_id
    and c.deleted_at is null
    and private.consult_access(v_uid, c.tenant_id, c.created_by, c.assignee_id, false);
  if not found then
    raise exception 'not_found';
  end if;

  if not private.consult_access(v_uid, v_tenant, v_created_by, v_assignee, true) then
    raise exception 'forbidden';
  end if;

  if v_status is distinct from 'signed' then
    raise exception 'conflict';
  end if;

  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, source_quote_id, created_by)
  values (v_tenant, v_consult, v_pv, v_input, p_quote_id, v_uid)
  returning id into v_new;

  insert into public.quote_costs (tenant_id, quote_id, custom)
  select qc.tenant_id, v_new, qc.custom
  from public.quote_costs qc
  where qc.tenant_id = v_tenant and qc.quote_id = p_quote_id;

  perform private.audit(v_tenant, 'quote.requote', 'quote', v_new::text, jsonb_build_object('source', p_quote_id));
  return v_new;
end;
$$;

-- 함수 권한: 재견적만 authenticated에 열고, 원가 모양 검사는 CHECK가 부르므로 authenticated에 연다.
-- 트리거 함수는 아무에게도 열지 않는다(트리거 실행에는 EXECUTE가 필요 없다).
revoke all on function private.valid_quote_costs(jsonb), private.quote_costs_guard(), private.quotes_custom_changed()
  from public, anon, authenticated;
revoke all on function public.quote_requote(uuid) from public, anon, authenticated, service_role;
grant execute on function private.valid_quote_costs(jsonb) to authenticated;
grant execute on function public.quote_requote(uuid) to authenticated;
