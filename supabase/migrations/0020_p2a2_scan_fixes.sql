-- 0020: p2a-2 보안 스캔 수정
-- F1: 닫힌 상담의 견적안은 삭제도 막는다(0015는 insert·update만 막았다). 열린 상담의 초안 삭제는 그대로.
-- F2: 원가 검사가 견적안 상태를 for share로 잠가 읽어, 서명(0017의 for update)과 동시에 지나가지 못하게 한다.

-- F1: 0019 함수에 DELETE 경로를 더한다. DELETE에서는 old를 보고 old를 돌려준다(new는 null이라 돌려주면 삭제가 조용히 빠진다).
create or replace function private.quotes_consult_open() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_consult uuid;
  v_status text;
  v_deleted timestamptz;
begin
  if tg_op = 'DELETE' then
    v_tenant := old.tenant_id;
    v_consult := old.consult_id;
  else
    v_tenant := new.tenant_id;
    v_consult := new.consult_id;
  end if;

  if auth.uid() is null or exists (
    select 1 from public.consults c
    where c.tenant_id = v_tenant and c.id = v_consult
      and private.consult_access(auth.uid(), c.tenant_id, c.created_by, c.assignee_id, true)
  ) then
    select c.status, c.deleted_at into v_status, v_deleted
    from public.consults c
    where c.tenant_id = v_tenant and c.id = v_consult;
    -- 상담을 못 찾으면 통과시킨다(외래키가 거부한다)
    if v_status = 'closed' or v_deleted is not null then
      raise exception 'consult_closed';
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

drop trigger quotes_consult_open on public.quotes;
create trigger quotes_consult_open
  before insert or update or delete on public.quotes
  for each row execute function private.quotes_consult_open();

-- F2: 0016 함수와 같고, 견적안 행 읽기만 for share로 바꿨다.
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
