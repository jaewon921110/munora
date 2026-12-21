-- 0024: 시공 완료 상태(done)와 완료된 상담의 견적 잠금
-- 완료일(done_on)은 다음 단계 대시보드의 매출 기준일이다. 상태·완료일에는 쓰기 권한을 주지 않는다(0025의 완료 함수만 바꾼다).

alter table public.consults
  add column done_on date,
  -- 완료를 만든 일정(완료 취소 때 되돌린다). 일정은 지우지 않으므로 외래키를 두지 않는다.
  add column done_schedule_id uuid;

alter table public.consults drop constraint consults_status_check;
alter table public.consults
  add constraint consults_status_check check (status in ('open', 'signed', 'done', 'closed')),
  add constraint consults_done_on_status check (done_on is null or status in ('done', 'closed')),
  add constraint consults_done_needs_date check (status <> 'done' or done_on is not null);

-- 견적 잠금: 0020 본문에 done 검사만 더한다. 서명·승인 요청·재견적도 견적안을 쓰므로 여기서 함께 막힌다.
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
    -- for share: 완료 처리(상담 for update)가 끝나기를 기다린 뒤 새 상태를 읽는다
    select c.status, c.deleted_at into v_status, v_deleted
    from public.consults c
    where c.tenant_id = v_tenant and c.id = v_consult
    for share;
    -- 상담을 못 찾으면 통과시킨다(외래키가 거부한다)
    if v_status = 'closed' or v_deleted is not null then
      raise exception 'consult_closed';
    end if;
    if v_status = 'done' then
      raise exception 'consult_done';
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

-- 원가 잠금: 0021 본문에 done 검사만 더한다.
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
  where c.tenant_id = new.tenant_id and c.id = v_consult
  for share;
  if v_cstatus = 'closed' or v_deleted is not null then
    raise exception 'consult_closed';
  end if;
  if v_cstatus = 'done' then
    raise exception 'consult_done';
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

-- 상담 재개: 완료일이 있으면 done, 서명본이 있으면 signed, 없으면 open.
create or replace function public.consult_reopen(p_id uuid, p_version integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v public.consults%rowtype;
  v_to text;
begin
  v := private.consult_for_action(p_id, p_version, 'reopen');
  if v.status <> 'closed' then
    raise exception 'conflict';
  end if;

  v_to := case
    when v.done_on is not null then 'done'
    when v.signed_quote_id is not null then 'signed'
    else 'open'
  end;
  update public.consults set status = v_to
  where tenant_id = v.tenant_id and id = v.id;

  perform private.audit(v.tenant_id, 'consult.reopen', 'consult', v.id::text, jsonb_build_object('to', v_to));
end;
$$;
