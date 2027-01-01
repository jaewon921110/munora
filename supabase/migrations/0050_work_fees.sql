-- 상담 담당 고정, 시공자 필수, 작업 항목과 현장 작업비, 개인별 실적

-- 1. 작업 항목. 사장·관리자가 관리하고, 나머지 구성원은 고객 청구 항목만 읽는다(견적에 넣는다).
create table public.work_items (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  name text not null check (name = btrim(name) and char_length(name) between 1 and 30),
  amount integer not null check (amount between 0 and 100000000),
  unit text not null check (unit in ('door', 'site')),
  work text not null check (work in ('measure', 'install')),
  billed boolean not null default false,
  -- 지워도 행은 남긴다: 서명한 견적의 청구 줄이 가리킨다
  deleted_at timestamptz,
  primary key (tenant_id, id)
);
create unique index work_items_name_key on public.work_items (tenant_id, name) where deleted_at is null;

revoke all on public.work_items from public, anon, authenticated;
grant select on public.work_items to authenticated;
grant insert (name, amount, unit, work, billed), update (name, amount, unit, work, billed, deleted_at)
  on public.work_items to authenticated;

alter table public.work_items enable row level security;

create policy work_items_select on public.work_items
  for select to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and (billed or (select private.my_role()) in ('owner', 'admin'))
  );

create policy work_items_insert on public.work_items
  for insert to authenticated
  with check (
    tenant_id = (select private.current_tenant())
    and (select private.my_role()) in ('owner', 'admin')
    and exists (select 1 from public.tenants t where t.id = tenant_id and t.status <> 'suspended')
  );

create policy work_items_update on public.work_items
  for update to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and (select private.my_role()) in ('owner', 'admin')
    and exists (select 1 from public.tenants t where t.id = tenant_id and t.status <> 'suspended')
  )
  with check (
    tenant_id = (select private.current_tenant())
    and (select private.my_role()) in ('owner', 'admin')
  );

-- 2. 상담 담당은 만든 사람. 만든 뒤에는 사장·관리자만 바꾼다.
-- 함수와 외래키 정리(구성원 삭제)는 current_user가 authenticated가 아니라서 지나간다.
create function private.consults_assignee_lock() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if current_user <> 'authenticated' then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.assignee_id <> auth.uid() then
      raise exception 'assignee_locked';
    end if;
    new.assignee_id := auth.uid();
    return new;
  end if;
  if new.assignee_id is not distinct from old.assignee_id or private.my_role() in ('owner', 'admin') then
    return new;
  end if;
  raise exception 'assignee_locked';
end;
$$;

create trigger consults_assignee_lock
  before insert or update of assignee_id on public.consults
  for each row execute function private.consults_assignee_lock();

-- 3. 시공 완료에는 시공자가 있어야 한다
create function private.schedules_require_crew() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if not exists (select 1 from private.schedule_crew m where m.tenant_id = new.tenant_id and m.schedule_id = new.id) then
    raise exception 'crew_required';
  end if;
  return new;
end;
$$;

create trigger schedules_require_crew
  before update of done_at on private.schedules
  for each row when (old.done_at is null and new.done_at is not null and new.kind = 'install')
  execute function private.schedules_require_crew();

-- 4. 현장 작업비: 완료 때의 금액을 저장한다. 0050 전에 완료한 상담은 비어 있다.
create table private.consult_fees (
  tenant_id uuid not null,
  consult_id uuid not null,
  item_id uuid not null,
  name text not null,
  work text not null check (work in ('measure', 'install')),
  amount bigint not null check (amount >= 0),
  -- 이 줄의 버전. 만들거나 고칠 때마다 커진다. 본 뒤에 바뀐 금액은 덮지 않는다.
  rev uuid not null default gen_random_uuid(),
  primary key (tenant_id, consult_id, item_id),
  foreign key (tenant_id, consult_id) references public.consults (tenant_id, id) on delete cascade
);
alter table private.consult_fees enable row level security;
revoke all on private.consult_fees from public, anon, authenticated, service_role;

-- 손으로 고친 금액. 완료를 취소해도 남고, 같은 서명본으로 다시 완료하면 쓴다.
create table private.fee_adjustments (
  tenant_id uuid not null,
  consult_id uuid not null,
  item_id uuid not null,
  quote_id uuid not null,
  amount bigint not null check (amount >= 0),
  primary key (tenant_id, consult_id, item_id),
  foreign key (tenant_id, consult_id) references public.consults (tenant_id, id) on delete cascade
);
alter table private.fee_adjustments enable row level security;
revoke all on private.fee_adjustments from public, anon, authenticated, service_role;

-- 서명한 청구 금액: 서명 순간에 굳힌다. 뒤에 항목을 바꿔도 완료 때 이 값을 쓴다.
create table private.signed_fees (
  tenant_id uuid not null,
  quote_id uuid not null,
  item_id uuid not null,
  name text not null,
  work text not null,
  amount bigint not null,
  primary key (tenant_id, quote_id, item_id),
  foreign key (tenant_id, quote_id) references public.quotes (tenant_id, id) on delete cascade
);
alter table private.signed_fees enable row level security;
revoke all on private.signed_fees from public, anon, authenticated, service_role;

-- 청구 표시는 같은 업체의 지우지 않은 청구 항목만, 같은 이름으로 항목당 한 줄, 문당이면 수량은 문 수, 합계는 1조 이하. 아니면 서명하지 않는다.
create function private.signature_fees() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_marked int;
  v_saved int;
begin
  select count(*) into v_marked
  from jsonb_array_elements(coalesce(new.snapshot #> '{input,custom}', '[]'::jsonb)) l (v)
  where l.v ? 'item';
  insert into private.signed_fees (tenant_id, quote_id, item_id, name, work, amount)
  select new.tenant_id, new.quote_id, w.id, w.name, w.work,
         sum((l.v ->> 'qty')::numeric * (l.v ->> 'price')::numeric)
  from jsonb_array_elements(coalesce(new.snapshot #> '{input,custom}', '[]'::jsonb)) l (v)
  join public.work_items w on w.tenant_id = new.tenant_id and w.id::text = l.v ->> 'item' and w.billed
    and w.deleted_at is null and w.name = l.v ->> 'name'
    and (w.unit <> 'door' or (l.v ->> 'qty')::numeric = jsonb_array_length(new.snapshot #> '{input,doors}'))
    -- 문당에서 현장당으로 바뀐 항목을 옛 표시(수량 = 문 수)로 서명하지 않는다
    and not (w.unit = 'site' and coalesce(l.v -> 'perDoor' = 'true'::jsonb, false))
  group by w.id, w.name, w.work
  having sum((l.v ->> 'qty')::numeric * (l.v ->> 'price')::numeric) <= 1000000000000;
  get diagnostics v_saved = row_count;
  if v_saved <> v_marked then
    raise exception 'invalid_input';
  end if;
  return null;
end;
$$;

create trigger signature_fees
  after insert on public.quote_signatures
  for each row execute function private.signature_fees();

-- 0050 전의 앱은 견적을 저장할 때 item·perDoor를 지운다. 청구 줄이 있는 견적의 입력은 새 화면(x-munora-quote: 3)만 고친다.
create or replace function private.quotes_open_side_guard() returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_headers text := nullif(current_setting('request.headers', true), '');
  v_writer text;
begin
  -- 헤더가 없으면 API 요청이 아니다(마이그레이션, 서버 작업)
  if v_headers is not null and new.input is distinct from old.input then
    v_writer := coalesce(v_headers::jsonb ->> 'x-munora-quote', '');
    if (v_writer not in ('2', '3')
        and (jsonb_path_exists(old.input, '$.doors[*].openSide') or jsonb_path_exists(old.input, '$.doors[*].counts')
          or jsonb_path_exists(old.input, '$.doors[*].swing')))
      or (v_writer <> '3' and jsonb_path_exists(old.input, '$.custom[*].item'))
      -- 예전 화면(1, 2)은 새 화면이 남긴 초안을 이어받으면 청구 표시를 지운다. 덮어쓰기를 누르면 2로도 보내므로,
      -- 청구 항목을 쓰는 업체에서는 예전 화면이 직접 입력을 못 바꾼다.
      or (v_writer <> '3' and new.input -> 'custom' is distinct from old.input -> 'custom'
        and exists (select 1 from public.work_items w where w.tenant_id = old.tenant_id and w.billed)) then
      raise exception 'conflict';
    end if;
  end if;
  return new;
end;
$$;

-- 청구 줄(item)의 원가는 줄 순서 배열(custom)이 아니라 항목별 칸(items)에 둔다. 줄을 빼거나 옮겨도 남는다.
-- custom은 일반 줄의 원가만 담고, 청구 줄 자리는 null이다.
create function private.valid_item_costs(p jsonb) returns boolean
language sql immutable set search_path = ''
as $$
  select case when jsonb_typeof(p) is distinct from 'object' then false
    else (select count(*) <= 200 and coalesce(bool_and(
            case jsonb_typeof(e.value)
              when 'null' then true
              when 'number' then (e.value #>> '{}')::numeric between 0 and 1000000000000
                                 and (e.value #>> '{}')::numeric = trunc((e.value #>> '{}')::numeric)
              else false
            end), true)
          from jsonb_each(p) e)
    end
$$;

revoke all on function private.valid_item_costs(jsonb) from public, anon;

alter table public.quote_costs
  add column items jsonb not null default '{}'::jsonb check (private.valid_item_costs(items));
grant execute on function private.valid_item_costs(jsonb) to authenticated;  -- CHECK가 쓰는 쪽 권한으로 부른다

-- 문 종류(상품 id)마다 다른 문당 작업비. 없는 종류는 amount를 쓴다. 청구 항목은 고객 금액이라 쓰지 않는다.
alter table public.work_items add column door_amounts jsonb not null default '{}'
  check (private.valid_item_costs(door_amounts) and (door_amounts = '{}' or (unit = 'door' and not billed)));
grant insert (door_amounts), update (door_amounts) on public.work_items to authenticated;

-- 청구 줄 자리에 원가를 적는 쓰기는 거절한다(items를 모르는 예전 앱)
create function private.quote_costs_plain_only() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- 권한이 없으면 줄을 보지 않고 넘겨 RLS가 거부하게 한다(quote_costs_guard와 같다)
  if auth.uid() is not null and not (coalesce(private.has_perm('cost'), false) and exists (
    select 1 from public.quotes q
    where q.tenant_id = new.tenant_id and q.id = new.quote_id and private.my_consult_writable(q.tenant_id, q.consult_id)
  )) then
    return new;
  end if;
  -- 작업 항목을 쓰는 업체는 버전과 기준값을 보는 저장 함수로만 바꾼다. 늦게 도착한 직접 쓰기는 옮겨진(청구 줄을
  -- 모두 뺀 뒤에도) 줄에 원가를 붙인다.
  -- (줄을 따라 옮기는 트리거는 depth 2라 지난다)
  if auth.uid() is not null and pg_trigger_depth() = 1
     and coalesce(current_setting('munora.costs_rpc', true), '') <> '1'
     and (tg_op = 'INSERT' or new.custom is distinct from old.custom)
     and exists (select 1 from public.work_items w where w.tenant_id = new.tenant_id) then
    raise exception 'conflict';
  end if;
  if exists (
    select 1 from public.quotes q
    cross join lateral jsonb_array_elements(q.input -> 'custom') with ordinality l (v, i)
    where q.tenant_id = new.tenant_id and q.id = new.quote_id
      and l.v ? 'item' and jsonb_typeof(new.custom -> (l.i - 1)::int) = 'number'
  ) then
    raise exception 'conflict';
  end if;
  return new;
end;
$$;

-- 이름 순서로 quote_costs_guard(상태·권한) 뒤에 돈다
create trigger quote_costs_plain_only
  before insert or update on public.quote_costs
  for each row execute function private.quote_costs_plain_only();

-- 직접 입력이 바뀌면: 일반 줄이 그대로면 그 원가를 새 자리로 옮기고, 바뀌었으면 일반 줄 원가를 지운다(0016).
create or replace function private.quotes_custom_changed() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_old jsonb := coalesce(old.input -> 'custom', '[]'::jsonb);
  v_new jsonb := coalesce(new.input -> 'custom', '[]'::jsonb);
begin
  if v_new = v_old then
    return null;
  end if;
  if jsonb_path_query_array(v_old, '$[*] ? (!(exists (@.item)))')
     = jsonb_path_query_array(v_new, '$[*] ? (!(exists (@.item)))') then
    with o as (  -- 예전 일반 줄: 몇 번째 일반 줄인지와 배열 자리
      select row_number() over (order by l.i) as k, l.i
      from jsonb_array_elements(v_old) with ordinality l (v, i) where not l.v ? 'item'
    ), n as (
      select l.i, l.v ? 'item' as billed, count(*) filter (where not l.v ? 'item') over (order by l.i) as k
      from jsonb_array_elements(v_new) with ordinality l (v, i)
    )
    update public.quote_costs qc set custom = coalesce((
      select jsonb_agg(coalesce(
          case when not n.billed then (select qc.custom -> (o.i - 1)::int from o where o.k = n.k) end,
          'null'::jsonb) order by n.i)
      from n), '[]'::jsonb)
    where qc.tenant_id = new.tenant_id and qc.quote_id = new.id;
  else
    delete from public.quote_costs qc
    where qc.tenant_id = new.tenant_id and qc.quote_id = new.id and qc.items = '{}'::jsonb;
    update public.quote_costs qc
    set custom = coalesce((select jsonb_agg('null'::jsonb) from jsonb_array_elements(v_new)), '[]'::jsonb)
    where qc.tenant_id = new.tenant_id and qc.quote_id = new.id;
  end if;
  return null;
end;
$$;

-- 항목 원가는 저장 함수로만 쓴다(표에 직접 쓰면 항목별 비교를 건너뛴다). 표 권한이 없어 함수가 대신 쓰되 같은 조건을 확인한다.
create function private.quote_costs_put_items(p_quote uuid, p_items jsonb) returns void
language sql security definer set search_path = ''
as $$
  update public.quote_costs c set items = c.items || p_items
  where c.quote_id = p_quote and c.tenant_id = private.current_tenant() and private.has_perm('cost')
    and exists (
      select 1 from public.quotes q
      where q.tenant_id = c.tenant_id and q.id = c.quote_id and private.my_consult_writable(q.tenant_id, q.consult_id)
    )
$$;
revoke all on function private.quote_costs_put_items(uuid, jsonb) from public, anon;
grant execute on function private.quote_costs_put_items(uuid, jsonb) to authenticated;

-- 원가 저장(0042)에 항목 원가를 더한다. p_items에 담은 항목만, 그 값이 읽은 그대로일 때 바꾼다.
drop function public.quote_costs_save(uuid, integer, jsonb, jsonb);
create function public.quote_costs_save(
  p_quote uuid, p_version integer, p_expected jsonb, p_custom jsonb,
  p_expected_items jsonb default '{}'::jsonb, p_items jsonb default '{}'::jsonb
) returns void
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
  if exists (
    select 1 from jsonb_object_keys(p_items) k
    where coalesce((select c.items -> k from public.quote_costs c where c.quote_id = p_quote), 'null')
          is distinct from coalesce(p_expected_items -> k, 'null')
  ) then
    raise exception 'conflict';
  end if;
  perform set_config('munora.costs_rpc', '1', true);
  update public.quote_costs set custom = p_custom where quote_id = p_quote;
  if not found then
    insert into public.quote_costs (quote_id, custom) values (p_quote, p_custom);
  end if;
  perform set_config('munora.costs_rpc', '', true);
  if p_items <> '{}'::jsonb then
    perform private.quote_costs_put_items(p_quote, p_items);
  end if;
end;
$$;
revoke all on function public.quote_costs_save(uuid, integer, jsonb, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.quote_costs_save(uuid, integer, jsonb, jsonb, jsonb, jsonb) to authenticated;

-- 재견적(0016)은 항목 원가도 복사한다
create or replace function public.quote_requote(p_quote_id uuid) returns uuid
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

  perform set_config('munora.costs_rpc', '1', true);
  insert into public.quote_costs (tenant_id, quote_id, custom, items)
  select qc.tenant_id, v_new, qc.custom, qc.items
  from public.quote_costs qc
  where qc.tenant_id = v_tenant and qc.quote_id = p_quote_id;
  perform set_config('munora.costs_rpc', '', true);

  perform private.audit(v_tenant, 'quote.requote', 'quote', v_new::text, jsonb_build_object('source', p_quote_id));
  return v_new;
end;
$$;

-- 담당자가 배정된 일정의 종류·날짜는 작업비를 받는 사람을 바꾸므로 배정 권한자만 바꾼다(취소는 schedule_cancel).
create function private.schedules_guard_assigned() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null and private.has_perm('crew') is not true and exists (
       select 1 from private.schedule_crew x where x.tenant_id = old.tenant_id and x.schedule_id = old.id) then
    raise exception 'forbidden';
  end if;
  return new;
end;
$$;

create trigger schedules_guard_assigned
  before update of kind, on_date on private.schedules
  for each row when (old.kind is distinct from new.kind or old.on_date is distinct from new.on_date)
  execute function private.schedules_guard_assigned();

-- 0025의 schedule_cancel에 배정 확인을 더한다. 시공 완료가 남은 일정을 거두는 것은 이 함수를 거치지 않는다.
create or replace function public.schedule_cancel(p_id uuid, p_version integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c public.consults%rowtype;
  s private.schedules%rowtype;
begin
  s := private.schedule_for_action(p_id);
  select * into c from public.consults x where x.tenant_id = s.tenant_id and x.id = s.consult_id;
  if private.my_consult_access(s.tenant_id, c.created_by, c.assignee_id, true) is not true then
    raise exception 'forbidden';
  end if;
  if c.status = 'closed' then
    raise exception 'consult_closed';
  end if;
  if s.done_at is not null or s.cancelled_at is not null then
    raise exception 'schedule_locked';
  end if;
  if s.version is distinct from p_version then
    raise exception 'conflict';
  end if;

  if private.has_perm('crew') is not true and exists (
       select 1 from private.schedule_crew m where m.tenant_id = s.tenant_id and m.schedule_id = s.id) then
    raise exception 'forbidden';
  end if;

  update private.schedules set cancelled_at = now() where tenant_id = s.tenant_id and id = s.id;
  perform private.audit(s.tenant_id, 'schedule.cancel', 'schedule', s.id::text,
    jsonb_build_object('consult_id', s.consult_id, 'on', s.on_date));
end;
$$;

alter table private.done_records add column measure_crew jsonb not null default '[]'::jsonb;

create or replace function private.record_done(p_tenant uuid, p_consult uuid) returns void
language sql security definer set search_path = ''
as $$
  insert into private.done_records (tenant_id, consult_id, assignee_id, assignee_name, crew, measure_crew)
  select c.tenant_id, c.id, c.assignee_id,
         coalesce((select btrim(p.display_name) from public.profiles p where p.id = c.assignee_id), ''),
         coalesce((select jsonb_agg(jsonb_build_object('id', x.user_id, 'name', coalesce(btrim(p.display_name), '')))
                   from private.schedule_crew x
                   left join public.profiles p on p.id = x.user_id
                   where x.tenant_id = c.tenant_id and x.schedule_id = c.done_schedule_id), '[]'::jsonb),
         coalesce((select jsonb_agg(jsonb_build_object('id', u.user_id, 'name', coalesce(btrim(p.display_name), '')))
                   from (select distinct x.user_id
                         from private.schedules s
                         join private.schedule_crew x on x.tenant_id = s.tenant_id and x.schedule_id = s.id
                         where s.tenant_id = c.tenant_id and s.consult_id = c.id
                           and s.kind = 'measure' and s.cancelled_at is null and s.on_date <= c.done_on) u
                   left join public.profiles p on p.id = u.user_id), '[]'::jsonb)
  from public.consults c
  where c.tenant_id = p_tenant and c.id = p_consult;

  -- 청구 항목은 서명할 때 굳힌 금액, 나머지 항목은 지금의 기본값. 손으로 고친 금액이 있으면 그 금액
  with job as (
    select c.tenant_id, c.id, q.id as quote_id, q.input
    from public.consults c
    join public.quotes q on q.tenant_id = c.tenant_id and q.id = c.signed_quote_id
    where c.tenant_id = p_tenant and c.id = p_consult
  ), fee as (
    select j.tenant_id, j.id, j.quote_id, f.item_id, f.name, f.work, f.amount
    from job j
    join private.signed_fees f on f.tenant_id = j.tenant_id and f.quote_id = j.quote_id
    union all
    select j.tenant_id, j.id, j.quote_id, w.id, w.name, w.work,
           case when w.unit = 'door' then
             (select coalesce(sum(coalesce((w.door_amounts ->> (d.v ->> 'productId'))::bigint, w.amount)), 0)::bigint
              from jsonb_array_elements(j.input -> 'doors') d (v))
           else w.amount::bigint end
    from job j
    join public.work_items w on w.tenant_id = j.tenant_id and not w.billed and w.deleted_at is null
    where not exists (
      select 1 from private.signed_fees f where f.tenant_id = j.tenant_id and f.quote_id = j.quote_id and f.item_id = w.id)
  )
  insert into private.consult_fees (tenant_id, consult_id, item_id, name, work, amount)
  select f.tenant_id, f.id, f.item_id, f.name, f.work, coalesce(a.amount, f.amount)
  from fee f
  left join private.fee_adjustments a on a.tenant_id = f.tenant_id and a.consult_id = f.id
    and a.item_id = f.item_id and a.quote_id = f.quote_id;
$$;

create or replace function private.consults_done_record() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from private.done_records r where r.tenant_id = new.tenant_id and r.consult_id = new.id;
  delete from private.consult_fees f where f.tenant_id = new.tenant_id and f.consult_id = new.id;
  if new.done_on is not null then
    perform private.record_done(new.tenant_id, new.id);
  end if;
  return null;
end;
$$;

-- 마감 확인 값: 마감에 저장할 내용 전체의 해시. 소금이 있어 가려진 실적을 값으로 맞혀 볼 수 없다.
create table private.seen_salt (salt uuid not null default gen_random_uuid());
insert into private.seen_salt default values;
alter table private.seen_salt enable row level security;
revoke all on private.seen_salt from public, anon, authenticated, service_role;

create function private.seen_token(p_data jsonb) returns text
language sql stable security definer set search_path = ''
as $$ select encode(sha256(convert_to(s.salt::text || p_data::text, 'utf8')), 'hex') from private.seen_salt s $$;

-- 5. 현장 작업비 보기와 수정(사장·관리자)
create function public.consult_fees(p_consult uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
begin
  if v_tenant is null or private.my_role() not in ('owner', 'admin') then
    raise exception 'forbidden';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('item', f.item_id, 'name', f.name, 'work', f.work, 'amount', f.amount, 'rev', f.rev,
                       'locked', exists (select 1 from private.month_closes m
                                         where m.tenant_id = v_tenant and m.month = date_trunc('month', c.done_on)::date))
                     order by f.work desc, f.name, f.item_id)
    from private.consult_fees f
    join public.consults c on c.tenant_id = f.tenant_id and c.id = f.consult_id and c.deleted_at is null and c.done_on is not null
    where f.tenant_id = v_tenant and f.consult_id = p_consult
  ), '[]'::jsonb);
end;
$$;

create function public.consult_fee_set(p_consult uuid, p_item uuid, p_amount bigint, p_rev uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  v_done date;
begin
  if v_tenant is null or private.my_role() not in ('owner', 'admin')
     or not exists (select 1 from public.tenants t where t.id = v_tenant and t.status <> 'suspended') then
    raise exception 'forbidden';
  end if;
  -- 상한은 서명할 때의 청구 합계 상한(1조)과 같다
  if p_amount is null or p_amount not between 0 and 1000000000000 then
    raise exception 'invalid_input';
  end if;
  -- 완료 취소와 겹치지 않게 상담 행을 잠근다
  select c.done_on into v_done from public.consults c
  where c.tenant_id = v_tenant and c.id = p_consult and c.deleted_at is null
  for update;
  if v_done is null then
    raise exception 'not_found';
  end if;
  perform private.assert_month_open(v_tenant, v_done);
  update private.consult_fees f set amount = p_amount, rev = gen_random_uuid()
  where f.tenant_id = v_tenant and f.consult_id = p_consult and f.item_id = p_item and f.rev = p_rev;
  if not found then
    if exists (select 1 from private.consult_fees f
               where f.tenant_id = v_tenant and f.consult_id = p_consult and f.item_id = p_item) then
      raise exception 'conflict';
    end if;
    raise exception 'not_found';
  end if;
  insert into private.fee_adjustments (tenant_id, consult_id, item_id, quote_id, amount)
  select c.tenant_id, c.id, p_item, c.signed_quote_id, p_amount
  from public.consults c where c.tenant_id = v_tenant and c.id = p_consult
  on conflict (tenant_id, consult_id, item_id) do update set quote_id = excluded.quote_id, amount = excluded.amount;
  -- 감사 기록은 설정 권한자도 읽으므로 금액을 남기지 않는다(원장과 같다)
  perform private.audit(v_tenant, 'consult.fee', 'consult', p_consult::text, jsonb_build_object('item', p_item));
end;
$$;

revoke all on function private.consults_assignee_lock(), private.schedules_require_crew(),
  private.signature_fees(), private.seen_token(jsonb),
  private.schedules_guard_assigned(), private.quote_costs_plain_only(), public.consult_fees(uuid), public.consult_fee_set(uuid, uuid, bigint, uuid)
from public, anon, authenticated, service_role;
grant execute on function public.consult_fees(uuid), public.consult_fee_set(uuid, uuid, bigint, uuid) to authenticated;

-- 6. 월 정산에 개인별 실적(people)을 더한다. 팀별 합계는 화면이 역할로 묶는다.
create or replace function private.settlement_data(p_tenant uuid, p_month date) returns jsonb
language sql stable security definer set search_path = ''
as $$
  with jobs as (
    select c.id, c.done_on, c.customer_name, c.done_schedule_id,
           case when gone.yes then r.assignee_id else c.assignee_id end as assignee_id,
           case when gone.yes then r.assignee_name else coalesce(btrim(p.display_name), '') end as assignee_name,
           coalesce((g.snapshot #>> '{result,supply}')::numeric, 0) as supply,
           coalesce((g.snapshot #>> '{result,total}')::numeric, 0) as total
    from public.consults c
    join public.quote_signatures g on g.tenant_id = c.tenant_id and g.quote_id = c.signed_quote_id
    left join public.profiles p on p.id = c.assignee_id
    left join private.done_records r on r.tenant_id = c.tenant_id and r.consult_id = c.id
    -- 담당자가 비었고 완료 때의 담당자가 구성원이 아니면 삭제로 빈 것이다(직접 해제한 것은 그대로 둔다)
    cross join lateral (
      select c.assignee_id is null and r.assignee_id is not null and not exists (
        select 1 from public.memberships m where m.tenant_id = c.tenant_id and m.user_id = r.assignee_id) as yes
    ) gone
    where c.tenant_id = p_tenant and c.deleted_at is null
      and c.done_on >= p_month and c.done_on < p_month + interval '1 month'
  ), crew as (
    select j.id as consult_id, x.user_id, coalesce(btrim(p.display_name), '') as name
    from jobs j
    join private.schedule_crew x on x.tenant_id = p_tenant and x.schedule_id = j.done_schedule_id
    left join public.profiles p on p.id = x.user_id
    union all
    select j.id, (e.v ->> 'id')::uuid, e.v ->> 'name'
    from jobs j
    join private.done_records r on r.tenant_id = p_tenant and r.consult_id = j.id
    cross join lateral jsonb_array_elements(r.crew) e (v)
    -- 배정 행이 없으면 삭제로 사라진 것이다. 다시 초대해도 행은 돌아오지 않는다
    where not exists (
      select 1 from private.schedule_crew x
      where x.tenant_id = p_tenant and x.schedule_id = j.done_schedule_id and x.user_id = (e.v ->> 'id')::uuid)
  ), share as (
    -- N분의 1. 나머지 원 단위는 앞사람부터 1원씩. 담당이 없으면 이름 ''에 전액.
    select m.user_id, coalesce(m.name, '') as name,
           case when m.user_id is null then f.amount
                else f.amount / m.n + case when m.i <= f.amount % m.n then 1 else 0 end end as fee
    from jobs j
    join private.consult_fees f on f.tenant_id = p_tenant and f.consult_id = j.id
    join private.done_records r on r.tenant_id = p_tenant and r.consult_id = j.id
    left join lateral (
      select (e.v ->> 'id')::uuid as user_id, e.v ->> 'name' as name,
             row_number() over (order by e.v ->> 'id') as i, count(*) over () as n
      from jsonb_array_elements(case f.work when 'install' then r.crew else r.measure_crew end) e (v)
    ) m on true
  )
  select jsonb_build_object(
    'month', to_char(p_month, 'YYYY-MM'),
    'sales', (select jsonb_build_object('count', count(*), 'supply', coalesce(sum(supply), 0),
                                        'total', coalesce(sum(total), 0)) from jobs),
    'ledger', (
      select jsonb_build_object(
        'purchase', coalesce(sum(e.amount) filter (where e.kind = 'purchase'), 0),
        'payment', coalesce(sum(e.amount) filter (where e.kind = 'payment'), 0),
        'sale', coalesce(sum(e.amount) filter (where e.kind = 'sale'), 0),
        'receipt', coalesce(sum(e.amount) filter (where e.kind = 'receipt'), 0))
      from private.ledger_entries e
      where e.tenant_id = p_tenant and e.voided_at is null
        and e.entry_date >= p_month and e.entry_date < p_month + interval '1 month'),
    -- 이름이 ''인 줄은 담당 없음. 늘 끝에 둔다.
    'byAssignee', coalesce((
      select jsonb_agg(jsonb_build_object('name', a.name, 'count', a.n, 'total', a.total)
                       order by a.name = '', a.name, a.uid)
      from (select assignee_id as uid, assignee_name as name, count(*) as n, sum(total) as total
            from jobs group by 1, 2) a), '[]'::jsonb),
    -- 여러 명이 함께 하면 각자 1건
    'byCrew', coalesce((
      select jsonb_agg(jsonb_build_object('name', a.name, 'count', a.n) order by a.name = '', a.name, a.uid)
      from (
        select user_id as uid, name, count(*) as n from crew group by 1, 2
        union all
        select null, '', count(*) from jobs j where not exists (select 1 from crew w where w.consult_id = j.id)
        having count(*) > 0
      ) a), '[]'::jsonb),
    -- 사람마다: 상담 담당 건수·매출, 시공 건수, 작업비. role은 지금의 역할(나간 사람은 null).
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
          'name', a.name,
          'role', (select m.role from public.memberships m where m.tenant_id = p_tenant and m.user_id = a.uid),
          'count', a.n, 'total', a.total, 'jobs', a.jobs, 'fee', a.fee)
        order by a.name = '', a.name, a.uid)
      from (
        select u.uid, coalesce(max(u.name) filter (where u.name <> ''), '') as name,
               sum(u.n) as n, sum(u.total) as total, sum(u.jobs) as jobs, sum(u.fee) as fee
        from (
          select assignee_id as uid, assignee_name as name, 1 as n, total, 0 as jobs, 0 as fee from jobs
          union all
          select user_id, name, 0, 0, 1, 0 from crew
          union all
          select user_id, name, 0, 0, 0, fee from share
        ) u
        group by u.uid
      ) a), '[]'::jsonb),
    'jobs', coalesce((
      select jsonb_agg(jsonb_build_object(
          'consultId', j.id,
          'date', j.done_on, 'customerName', j.customer_name, 'assigneeName', j.assignee_name,
          'crewNames', coalesce((select jsonb_agg(w.name order by w.name, w.user_id) from crew w where w.consult_id = j.id),
                                '[]'::jsonb),
          'total', j.total)
        order by j.done_on, j.id)
      from jobs j), '[]'::jsonb))
$$;

-- 7. 개인별 실적은 사장·관리자만 본다(정산 권한을 위임받아도). 마감 확인에는 저장할 내용 전체를 견준다.
create or replace function public.settlement_get(p_month text) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.finance_tenant(false);
  v_today date;
  v_month date;
  v_data jsonb;
  v_version text;
  c private.month_closes%rowtype;
begin
  select (now() at time zone t.timezone)::date into v_today from public.tenants t where t.id = v_tenant;
  if p_month is null then
    v_month := (date_trunc('month', v_today) - interval '1 month')::date;
  else
    v_month := private.settlement_month(v_tenant, p_month, false);
  end if;
  select * into c from private.month_closes m where m.tenant_id = v_tenant and m.month = v_month;
  v_data := case when c.tenant_id is null then private.settlement_data(v_tenant, v_month) else c.snapshot end;
  if c.tenant_id is null then
    -- 위임 계정의 확인 값은 그 계정이 보는 내용으로만 만든다. 가려진 작업비가 바뀐 것은 알 수 없다.
    v_version := private.seen_token(case when private.my_role() in ('owner', 'admin') then v_data else v_data - 'people' end);
  end if;
  if private.my_role() not in ('owner', 'admin') then
    v_data := v_data - 'people';
  end if;

  return jsonb_build_object(
    'month', to_char(v_month, 'YYYY-MM'),
    'today', v_today,
    'data', v_data,
    'version', v_version,
    'closed', case when c.tenant_id is not null
                then jsonb_build_object('at', c.closed_at, 'byName', c.closed_by_name, 'note', c.note) end,
    'closedMonths', coalesce((
      select jsonb_agg(to_char(m.month, 'YYYY-MM') order by m.month)
      from private.month_closes m where m.tenant_id = v_tenant
    ), '[]'::jsonb));
end;
$$;

-- 실적이 있는 달은 version이 있어야 마감한다(0050 전의 앱은 새 버전으로 바꿔야 한다).
create or replace function public.settlement_close(p_month text, p_note text, p_seen jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.finance_tenant(true);
  v_month date := private.settlement_month(v_tenant, p_month, true);
  v_note text := btrim(coalesce(p_note, ''));
  v_data jsonb;
begin
  if char_length(v_note) > 200 then
    raise exception 'invalid_input';
  end if;
  -- 쓰는 중인 트랜잭션이 끝난 뒤에 센다
  perform private.lock_month(v_tenant, v_month, true);
  if exists (select 1 from private.month_closes m where m.tenant_id = v_tenant and m.month = v_month) then
    raise exception 'conflict';
  end if;
  v_data := private.settlement_data(v_tenant, v_month);
  if p_seen is distinct from
     jsonb_build_object('count', v_data #> '{sales,count}', 'total', v_data #> '{sales,total}') || (v_data -> 'ledger')
     || (case when p_seen ? 'version' or jsonb_array_length(v_data -> 'people') > 0
         then jsonb_build_object('version', private.seen_token(
           case when private.my_role() in ('owner', 'admin') then v_data else v_data - 'people' end))
         else '{}'::jsonb end) then
    raise exception 'conflict';
  end if;

  insert into private.month_closes (tenant_id, month, closed_by_name, note, snapshot)
  values (v_tenant, v_month,
          coalesce((select btrim(p.display_name) from public.profiles p where p.id = auth.uid()), ''),
          v_note, v_data);
  perform private.audit(v_tenant, 'settlement.close', 'settlement', p_month, jsonb_build_object('month', p_month));
end;
$$;

