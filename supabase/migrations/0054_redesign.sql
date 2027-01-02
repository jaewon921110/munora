-- 0054: 원가를 줄 번호(키)로 저장한다. 설계: 직접 입력의 일반 줄은 id, 청구 줄은 작업 항목 id(item)가 키다.
-- 원가는 줄 순서와 무관해 옮기거나 짝을 추측하지 않는다.

-- 항목 원가는 줄을 빼도 남으므로 일반 줄 30개가 더해져도 넘지 않게 상한을 늘린다
create or replace function private.valid_item_costs(p jsonb) returns boolean
language sql immutable set search_path = ''
as $$
  select case when jsonb_typeof(p) is distinct from 'object' then false
    else (select count(*) <= 300 and coalesce(bool_and(
            case jsonb_typeof(e.value)
              when 'null' then true
              when 'number' then (e.value #>> '{}')::numeric between 0 and 1000000000000
                                 and (e.value #>> '{}')::numeric = trunc((e.value #>> '{}')::numeric)
              else false
            end), true)
          from jsonb_each(p) e)
    end
$$;

-- 일반 줄은 번호가 있어야 하고, 줄의 키(item 또는 id)는 견적 안에서 하나다
create function private.quote_lines_keyed(p jsonb) returns boolean
language sql immutable set search_path = ''
as $$
  select count(*) filter (where not l ? 'item'
           and (jsonb_typeof(l -> 'id') is distinct from 'string' or char_length(l ->> 'id') not between 1 and 64)) = 0
     and count(coalesce(l ->> 'item', l ->> 'id')) = count(distinct coalesce(l ->> 'item', l ->> 'id'))
  from jsonb_array_elements(case when jsonb_typeof(p -> 'custom') = 'array' then p -> 'custom' else '[]'::jsonb end) l
$$;
revoke all on function private.quote_lines_keyed(jsonb) from public, anon;
grant execute on function private.quote_lines_keyed(jsonb) to authenticated;  -- CHECK가 쓰는 쪽 권한으로 부른다

-- 줄 번호가 더해지므로(일반 줄 30개 × 50바이트 안팎) 크기 상한을 그만큼 늘린다(0051 본문).
-- 그대로 두면 상한에 가까운 견적에서 이관이 실패한다.
create or replace function private.valid_quote_input(p jsonb) returns boolean
language plpgsql immutable set search_path = ''
as $$
begin
  if jsonb_typeof(p) is distinct from 'object' then return false; end if;
  if (select count(*) from jsonb_object_keys(p - 'pay')) <> 4 then return false; end if;
  if not (p ?& array['doors', 'areaId', 'custom', 'discountPct']) then return false; end if;
  if p ? 'pay' and coalesce(p ->> 'pay', '') not in ('cash', 'card') then return false; end if;
  if jsonb_typeof(p -> 'doors') is distinct from 'array' then return false; end if;
  if jsonb_array_length(p -> 'doors') > 30 then return false; end if;
  if jsonb_typeof(p -> 'custom') is distinct from 'array' then return false; end if;
  if jsonb_array_length(p -> 'custom') > 30 then return false; end if;
  if jsonb_typeof(p -> 'areaId') not in ('null', 'string') then return false; end if;
  if jsonb_typeof(p -> 'discountPct') is distinct from 'number' then return false; end if;
  if (p ->> 'discountPct')::numeric not between 0 and 100 then return false; end if;
  if (p ->> 'discountPct')::numeric <> trunc((p ->> 'discountPct')::numeric) then return false; end if;
  if jsonb_path_exists(p, 'lax $.**.cost') then return false; end if;
  if octet_length(p::text) > 69632 then return false; end if;
  return true;
end;
$$;

-- 이관: 서명본을 포함한 모든 견적의 일반 줄에 번호를 붙이고, 줄 순서 배열의 원가를 그 번호로 옮긴다.
-- 서명 사본(doc_html, 서명 원가)은 건드리지 않는다.
alter table public.quotes disable trigger user;
update public.quotes q set input = jsonb_set(q.input, '{custom}', (
  select jsonb_agg(case when l.v ? 'item' then l.v else l.v || jsonb_build_object('id', gen_random_uuid()::text) end order by l.i)
  from jsonb_array_elements(q.input -> 'custom') with ordinality l (v, i)))
where jsonb_path_exists(q.input, '$.custom[*] ? (!(exists (@.item)))');
alter table public.quotes enable trigger user;

alter table public.quotes add constraint quotes_lines_keyed check (private.quote_lines_keyed(input));

alter table public.quote_costs disable trigger user;
update public.quote_costs c set items = c.items || coalesce((
  select jsonb_object_agg(l.v ->> 'id', c.custom -> (l.i - 1)::int)
  from public.quotes q cross join lateral jsonb_array_elements(q.input -> 'custom') with ordinality l (v, i)
  where q.tenant_id = c.tenant_id and q.id = c.quote_id and not l.v ? 'item'
    and jsonb_typeof(c.custom -> (l.i - 1)::int) = 'number'), '{}'::jsonb);
alter table public.quote_costs enable trigger user;

-- 원가 잠금(0024 본문에서 줄 배열 검사만 뺀다)
create or replace function private.quote_costs_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
  v_consult uuid;
  v_cstatus text;
  v_deleted timestamptz;
begin
  select q.status, q.consult_id into v_status, v_consult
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
    return new;  -- 권한 없는 편집자가 줄을 지운 저장. 표에 직접 쓰는 권한은 없다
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

  new.updated_at := now();
  return new;
end;
$$;

drop trigger quote_costs_plain_only on public.quote_costs;
drop function private.quote_costs_plain_only();
drop function public.quote_costs_save(uuid, integer, jsonb, jsonb, jsonb, jsonb);
drop function public.quote_input_update(uuid, integer, jsonb, jsonb);
drop function private.quote_costs_put_items(uuid, jsonb);

-- 쓸 때마다 올라가는 순번. 늦게 도착한 옛 요청을 거절하는 데 쓴다
alter table public.quote_costs add column rev bigint not null default 0;

-- 원가는 quote_cost_set으로만 쓴다
drop policy quote_costs_insert on public.quote_costs;
drop policy quote_costs_update on public.quote_costs;
revoke all on public.quote_costs from public, anon, authenticated;
grant select on public.quote_costs to authenticated;

alter table public.quote_costs drop column custom;
drop function private.valid_quote_costs(jsonb);

-- 줄을 지우면 그 일반 줄의 원가만 지운다. 청구 항목의 원가는 남는다
create or replace function private.quotes_custom_changed() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_gone text[];
begin
  if new.input -> 'custom' is not distinct from old.input -> 'custom' then
    return null;
  end if;
  select array_agg(o ->> 'id') into v_gone
  from jsonb_array_elements(old.input -> 'custom') o
  where not o ? 'item'
    and not exists (select 1 from jsonb_array_elements(new.input -> 'custom') n where not n ? 'item' and n ->> 'id' = o ->> 'id');
  if v_gone is not null then
    update public.quote_costs c set items = c.items - v_gone
    where c.tenant_id = new.tenant_id and c.quote_id = new.id and c.items ?| v_gone;
  end if;
  return null;
end;
$$;

-- 일반 줄의 번호로 작업 항목 id를 쓰지 못한다. 쓰면 그 청구 원가가 일반 줄에 붙고, 줄을 지울 때 함께 지워진다
create function private.quotes_line_ids() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if exists (
    select 1 from jsonb_array_elements(case when jsonb_typeof(new.input -> 'custom') = 'array' then new.input -> 'custom' else '[]'::jsonb end) l
    join public.work_items w on w.tenant_id = new.tenant_id and w.id::text = l ->> 'id'
    where not l ? 'item'
  ) then
    raise exception 'invalid_input';
  end if;
  return new;
end;
$$;
revoke all on function private.quotes_line_ids() from public, anon, authenticated, service_role;
create trigger quotes_line_ids before insert or update of input on public.quotes
for each row execute function private.quotes_line_ids();

-- 원가 한 칸. p_rev(읽은 순번)가 지금과 다르면 stale, 지금 값이 읽은 값(p_expected)과 다르면 conflict.
-- 받은 쓰기는 값이 같아도 순번을 올린다: 먼저 보냈지만 늦게 닿은 요청이 뒤의 값을 덮지 못한다. 새 순번을 돌려준다.
create function public.quote_cost_set(p_quote uuid, p_key text, p_expected bigint, p_value bigint, p_rev bigint default null)
returns bigint
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  v_input jsonb;
  v_consult uuid;
  v_now jsonb;
  v_rev bigint;
begin
  -- 권한이 없으면 상태도 키도 알려 주지 않는다
  if not coalesce(private.has_perm('cost'), false) or not exists (
    select 1 from public.quotes q
    where q.tenant_id = v_tenant and q.id = p_quote and private.my_consult_writable(q.tenant_id, q.consult_id)
  ) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- 견적 행을 잠가 서명·줄 삭제·다른 원가 쓰기와 차례를 세운다
  select q.input, q.consult_id into v_input, v_consult
  from public.quotes q where q.tenant_id = v_tenant and q.id = p_quote for update;
  -- 잠금을 기다리는 동안 권한·담당이 바뀌었을 수 있다. 회수와 차례를 세우고 다시 본다
  perform 1 from public.consults c where c.tenant_id = v_tenant and c.id = v_consult for share;
  -- 세트 → 소속 순서(세트 삭제가 소속을 고치는 순서와 같아야 교착하지 않는다).
  -- 업체의 세트를 모두 잠근다: 소속을 옮기는 중이면 어느 세트로 갈지 아직 보이지 않는다
  perform 1 from public.perm_sets p where p.tenant_id = v_tenant for share;
  perform 1 from public.memberships m where m.user_id = auth.uid() for share;
  -- 기다리는 사이 소속이 지워졌으면 잠근 것이 없다. 다시 가입했어도 그 행은 잠기지 않았으므로 거절한다
  if not found then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- 기다리는 사이 새로 만든 세트로 옮겨졌을 수 있다
  perform 1 from public.perm_sets p
  where p.tenant_id = v_tenant and p.id = (select m.perm_set_id from public.memberships m where m.user_id = auth.uid())
  for share;
  if not coalesce(private.has_perm('cost'), false) or not coalesce(private.my_consult_writable(v_tenant, v_consult), false) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- 일반 줄은 저장된 견적에 있어야 한다. 청구 항목은 줄을 뺐어도 항목에 남긴다
  if not exists (select 1 from jsonb_array_elements(v_input -> 'custom') l where coalesce(l ->> 'item', l ->> 'id') = p_key)
     and not exists (select 1 from public.work_items w where w.tenant_id = v_tenant and w.id::text = p_key) then
    raise exception 'conflict';
  end if;
  select c.items -> p_key, c.rev into v_now, v_rev
  from public.quote_costs c where c.tenant_id = v_tenant and c.quote_id = p_quote;
  v_rev := coalesce(v_rev, 0);
  if p_rev is not null and p_rev <> v_rev then
    raise exception 'stale';
  end if;
  if coalesce(v_now, 'null') = coalesce(to_jsonb(p_value), 'null') then
    if p_rev is null then
      return v_rev;
    end if;
  elsif coalesce(v_now, 'null') <> coalesce(to_jsonb(p_expected), 'null') then
    raise exception 'conflict';
  end if;
  insert into public.quote_costs (tenant_id, quote_id, items, rev)
  values (v_tenant, p_quote, jsonb_build_object(p_key, p_value), 1)
  on conflict (tenant_id, quote_id) do update
    set items = public.quote_costs.items || excluded.items, rev = public.quote_costs.rev + 1
  returning rev into v_rev;
  return v_rev;
end;
$$;
revoke all on function public.quote_cost_set(uuid, text, bigint, bigint, bigint) from public, anon, authenticated, service_role;
grant execute on function public.quote_cost_set(uuid, text, bigint, bigint, bigint) to authenticated;

-- 재견적(0050)은 키별 원가를 복사한다(입력의 줄 번호가 그대로라 짝이 맞는다)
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

  insert into public.quote_costs (tenant_id, quote_id, items)
  select qc.tenant_id, v_new, qc.items
  from public.quote_costs qc
  where qc.tenant_id = v_tenant and qc.quote_id = p_quote_id;

  perform private.audit(v_tenant, 'quote.requote', 'quote', v_new::text, jsonb_build_object('source', p_quote_id));
  return v_new;
end;
$$;

-- 5. 일정 알림: (일정, 기기)마다 한 행이고 받는 사람은 서버가 정한다. 알림 문구에는 일정 내용이 없다.
-- 기기 등록은 로그인 세션에 묶는다. 옛 등록은 지운다(앱을 다시 켜면 새로 등록한다).
delete from private.push_tokens;
alter table private.push_tokens add column session_id uuid not null;

-- 로그아웃한 뒤에 늦게 닿은 등록이 새 주인의 것을 덮지 않게, 살아 있는 세션의 요청만 받는다
create or replace function public.push_token_save(p_token text) returns void
language sql security definer set search_path = ''
as $$
  insert into private.push_tokens (token, user_id, session_id)
  select p_token, a.user_id, a.id from auth.sessions a
  where a.id = (auth.jwt() ->> 'session_id')::uuid and a.user_id = auth.uid()
  on conflict (token) do update set user_id = excluded.user_id, session_id = excluded.session_id, updated_at = now();
$$;

-- 주인이나 세션이 바뀌면 앞 등록으로 보내는 중인 점유를 무효로 한다(늦게 온 gone이 새 등록을 지우지 않게)
create function private.push_token_moved() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  update private.push_queue q set claim = null, claimed_until = null where q.token = new.token;
  return null;
end;
$$;
revoke all on function private.push_token_moved() from public, anon, authenticated, service_role;
create trigger push_token_moved after update on private.push_tokens
for each row when ((old.user_id, old.session_id) is distinct from (new.user_id, new.session_id))
execute function private.push_token_moved();

create or replace function public.push_token_drop(p_token text) returns void
language sql security definer set search_path = ''
as $$
  delete from private.push_tokens
  where token = p_token and user_id = auth.uid() and session_id = (auth.jwt() ->> 'session_id')::uuid;
$$;

drop function public.push_schedule(uuid, uuid, uuid[]);
drop function public.push_token_gone(text);

create sequence private.push_event_seq;
revoke all on sequence private.push_event_seq from public, anon, authenticated, service_role;

create table private.push_queue (
  tenant_id uuid not null,
  schedule_id uuid not null,
  token text not null references private.push_tokens (token) on delete cascade,
  user_id uuid not null,
  -- 새 변경마다 새 번호. 보내는 사이에 바뀌었는지 가린다
  event bigint not null default nextval('private.push_event_seq'),
  attempts integer not null default 0,
  -- 보내는 중. 새 변경이 와도 두어 같은 기기에 겹쳐 보내지 않는다
  claim uuid,
  claimed_until timestamptz,
  retry_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  primary key (schedule_id, token),
  foreign key (tenant_id, schedule_id) references private.schedules (tenant_id, id) on delete cascade,
  foreign key (tenant_id, user_id) references public.memberships (tenant_id, user_id) on delete cascade
);
alter table private.push_queue enable row level security;
revoke all on private.push_queue from public, anon, authenticated, service_role;

-- 고친 사람에게는 보내지 않는다
create function private.push_note(p_tenant uuid, p_schedule uuid, p_users uuid[]) returns void
language sql security definer set search_path = ''
as $$
  insert into private.push_queue (tenant_id, schedule_id, token, user_id)
  select p_tenant, p_schedule, t.token, t.user_id
  from private.push_tokens t
  join public.memberships m on m.tenant_id = p_tenant and m.user_id = t.user_id
  where t.user_id = any(p_users) and t.user_id is distinct from auth.uid()
  on conflict (schedule_id, token) do update set
    tenant_id = excluded.tenant_id, user_id = excluded.user_id, event = excluded.event,
    attempts = 0, retry_at = now(), created_at = now();
$$;
revoke all on function private.push_note(uuid, uuid, uuid[]) from public, anon, authenticated, service_role;

create or replace function public.schedule_save(
  p_id uuid, p_version integer, p_consult uuid, p_kind text, p_on date, p_at time, p_memo text, p_crew uuid[]
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  c public.consults%rowtype;
  s private.schedules%rowtype;
  v_old uuid[] := '{}';
  v_new uuid[];
  v_id uuid := p_id;
  v_changed boolean := p_id is null;
begin
  if p_id is not null then
    s := private.schedule_for_action(p_id);
    if s.consult_id is distinct from p_consult then
      raise exception 'not_found';
    end if;
  end if;

  select * into c from public.consults x
  where x.tenant_id = v_tenant and x.id = p_consult and x.deleted_at is null
  for update;
  if not found then
    raise exception 'not_found';
  end if;
  if p_id is null and private.my_consult_access(v_tenant, c.created_by, c.assignee_id, false) is not true then
    raise exception 'not_found';
  end if;
  if private.my_consult_access(v_tenant, c.created_by, c.assignee_id, true) is not true then
    raise exception 'forbidden';
  end if;
  if c.status = 'closed' then
    raise exception 'consult_closed';
  end if;

  if p_id is not null then
    if s.done_at is not null or s.cancelled_at is not null then
      raise exception 'schedule_locked';
    end if;
    if s.version is distinct from p_version then
      raise exception 'conflict';
    end if;
    select coalesce(array_agg(m.user_id order by m.user_id), '{}') into v_old
    from private.schedule_crew m where m.tenant_id = v_tenant and m.schedule_id = p_id;
  end if;

  v_new := case when p_crew is null then v_old
                else coalesce((select array_agg(distinct u order by u) from unnest(p_crew) u), '{}') end;

  if p_kind is null or p_kind not in ('measure', 'install') or p_on is null
     or p_on not between date '2020-01-01' and current_date + 1825 or char_length(coalesce(p_memo, '')) > 500
     or exists (select 1 from unnest(v_new) u
                where not exists (select 1 from public.memberships m where m.tenant_id = v_tenant and m.user_id = u)) then
    raise exception 'invalid_input';
  end if;
  if v_new <> v_old and private.has_perm('crew') is not true then
    raise exception 'forbidden';
  end if;

  if p_id is null then
    insert into private.schedules (tenant_id, consult_id, kind, on_date, at_time, memo)
    values (v_tenant, p_consult, p_kind, p_on, p_at, coalesce(p_memo, ''))
    returning id into v_id;
  else
    v_changed := (s.kind, s.on_date, s.at_time, s.memo) is distinct from (p_kind, p_on, p_at, coalesce(p_memo, ''));
    update private.schedules set kind = p_kind, on_date = p_on, at_time = p_at, memo = coalesce(p_memo, '')
    where tenant_id = v_tenant and id = p_id;
  end if;

  if v_new <> v_old then
    delete from private.schedule_crew m where m.tenant_id = v_tenant and m.schedule_id = v_id;
    insert into private.schedule_crew (tenant_id, schedule_id, user_id)
    select v_tenant, v_id, u from unnest(v_new) u;
  end if;

  -- 내용이 바뀌면 담당 모두에게, 아니면 새로 배정된 사람에게만. 빠진 사람에게도 알린다
  perform private.push_note(v_tenant, v_id,
    case when v_changed then v_old || v_new
    else array(select unnest(v_new) except select unnest(v_old)) || array(select unnest(v_old) except select unnest(v_new)) end);

  return v_id;
end;
$$;

-- 취소는 담당 모두에게 알린다(시공 완료가 거둔 나머지 일정도)
create function private.schedules_cancel_notice() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform private.push_note(new.tenant_id, new.id, array(
    select m.user_id from private.schedule_crew m where m.tenant_id = new.tenant_id and m.schedule_id = new.id));
  return null;
end;
$$;
revoke all on function private.schedules_cancel_notice() from public, anon, authenticated, service_role;
create trigger schedules_cancel_notice after update of cancelled_at on private.schedules
for each row when (old.cancelled_at is null and new.cancelled_at is not null)
execute function private.schedules_cancel_notice();

-- 알림 서버 전용. 하나를 가져간다(없으면 null). p_user가 있으면 그 업체 것만, 없으면(예약 작업) 모두.
create function public.push_claim(p_user uuid default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  q private.push_queue%rowtype;
begin
  if p_user is not null then
    select m.tenant_id into v_tenant from public.memberships m where m.user_id = p_user;
    if v_tenant is null then
      return null;
    end if;
  end if;

  -- 받을 수 없게 된 것(상담 삭제, 기기 주인이 바뀜, 로그인 세션 없음)은 버린다
  -- 앱 호출(p_user)은 버리는 것도 자기 업체 것만이다
  delete from private.push_queue x
  where (v_tenant is null or x.tenant_id = v_tenant)
    and not exists (
    select 1 from private.schedules s
    join public.consults c on c.tenant_id = s.tenant_id and c.id = s.consult_id and c.deleted_at is null
    join private.push_tokens t on t.token = x.token and t.user_id = x.user_id
    join auth.sessions a on a.id = t.session_id and a.user_id = t.user_id
    where s.tenant_id = x.tenant_id and s.id = x.schedule_id);

  -- 하루가 지났거나 다섯 번 실패하면 그만 보내고 오류 기록(docs/errors.md)에 남긴다
  with gone as (
    delete from private.push_queue x
    where (v_tenant is null or x.tenant_id = v_tenant)
      and (x.claimed_until is null or x.claimed_until < now())
      and (x.created_at < now() - interval '1 day' or x.attempts >= 5)
    returning x.tenant_id
  )
  insert into private.client_errors (tenant_id, route, message, agent)
  select g.tenant_id, 'push-schedule', format('일정 알림 %s건을 보내지 못하고 버렸습니다', count(*)), ''
  from gone g group by g.tenant_id;

  update private.push_queue x
  set claim = gen_random_uuid(), claimed_until = now() + interval '1 minute', attempts = x.attempts + 1
  where (x.schedule_id, x.token) = (
    select y.schedule_id, y.token from private.push_queue y
    where (v_tenant is null or y.tenant_id = v_tenant)
      and (y.claimed_until is null or y.claimed_until < now()) and y.retry_at <= now()
    order by y.retry_at, y.event limit 1
    for update skip locked)
  returning x.* into q;
  if not found then
    return null;
  end if;
  return jsonb_build_object('scheduleId', q.schedule_id, 'token', q.token, 'claim', q.claim, 'event', q.event);
end;
$$;

-- 보낸 결과(sent, gone, retry). 점유가 넘어갔으면 아무것도 하지 않고, 그사이 새 변경이 왔으면 점유만 푼다
create function public.push_done(p_claim uuid, p_event bigint, p_result text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  q private.push_queue%rowtype;
  v_token text;
begin
  -- 잠금 순서는 토큰 → 대기 행(다시 등록하는 쪽과 같게). 반대로 잡으면 교착한다
  select x.token into v_token from private.push_queue x where x.claim = p_claim;
  perform 1 from private.push_tokens t where t.token = v_token for update;
  select * into q from private.push_queue x where x.claim = p_claim for update;
  if not found then
    return;
  end if;
  if p_result = 'gone' then
    delete from private.push_tokens t where t.token = q.token;
  elsif p_result = 'sent' and q.event = p_event then
    delete from private.push_queue x where x.claim = p_claim;
  else
    update private.push_queue x set claim = null, claimed_until = null,
      retry_at = case when x.event = p_event then now() + x.attempts * interval '1 minute' else x.retry_at end
    where x.claim = p_claim;
  end if;
end;
$$;

revoke all on function public.push_claim(uuid), public.push_done(uuid, bigint, text) from public, anon, authenticated, service_role;
grant execute on function public.push_claim(uuid), public.push_done(uuid, bigint, text) to service_role;

-- 아무도 앱을 켜지 않아도 남은 알림을 보내게 5분마다 발송 함수를 부른다.
-- 함수 주소와 비밀 값은 서버의 Vault에만 둔다(docs/environments.md 8절). 없으면 아무것도 하지 않는다.
create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

create function private.push_tick() returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_url text := (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'push_schedule_url');
  v_secret text := (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'push_cron_secret');
begin
  if v_url is null or v_secret is null or not exists (
    select 1 from private.push_queue q
    where (q.claimed_until is null or q.claimed_until < now()) and q.retry_at <= now()) then
    return;
  end if;
  perform net.http_post(url := v_url, timeout_milliseconds := 60000,
    headers := jsonb_build_object('content-type', 'application/json', 'x-cron-secret', v_secret));
end;
$$;
revoke all on function private.push_tick() from public, anon, authenticated, service_role;
select cron.schedule('push-schedule', '*/5 * * * *', 'select private.push_tick()');

-- 6. 문당·현장당이 바뀐 청구 줄은 어느 방향이든 서명하지 않는다(0050의 함수를 바꾼다)
create or replace function private.signature_fees() returns trigger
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
    -- 문당·현장당이 바뀐 항목(어느 쪽이든)을 옛 표시로 서명하지 않는다
    and (w.unit = 'door') = coalesce(l.v -> 'perDoor' = 'true'::jsonb, false)
  group by w.id, w.name, w.work
  having sum((l.v ->> 'qty')::numeric * (l.v ->> 'price')::numeric) <= 1000000000000;
  get diagnostics v_saved = row_count;
  if v_saved <> v_marked then
    raise exception 'invalid_input';
  end if;
  return null;
end;
$$;
