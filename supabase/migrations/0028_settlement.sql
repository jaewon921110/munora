-- 0028: 월 정산 마감
-- 마감한 달의 매출과 원장 합계는 바뀌지 않는다. 마감 시점의 집계를 private.month_closes에 저장하고,
-- 마감한 달에 걸리는 쓰기(원장 추가·취소, 시공 완료·완료 취소, 완료 상담 삭제)를 private.assert_month_open 한 곳에서 막는다.
-- 달 잠금: 쓰기는 공유, 마감·취소는 배타 advisory 잠금. 잠금을 잡은 뒤에 마감 여부를 확인한다.
-- 오류 코드는 P0001 + 짧은 영문 코드. 감사 detail에는 달만 넣는다.

create table private.month_closes (
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  month date not null,
  closed_at timestamptz not null default now(),
  closed_by uuid not null default auth.uid(),
  closed_by_name text not null default '',
  note text not null default '',
  snapshot jsonb not null,
  primary key (tenant_id, month),
  constraint month_closes_first_day check (extract(day from month) = 1),
  constraint month_closes_note_len check (char_length(note) <= 200)
);
alter table private.month_closes enable row level security;
revoke all on private.month_closes from public, anon, authenticated, service_role;

create function private.lock_month(p_tenant uuid, p_month date, p_exclusive boolean) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_key bigint := hashtextextended(p_tenant::text || ':' || to_char(p_month, 'YYYY-MM'), 0);
begin
  if p_exclusive then
    perform pg_advisory_xact_lock(v_key);
  else
    perform pg_advisory_xact_lock_shared(v_key);
  end if;
end;
$$;

-- volatile이어야 하고 잠금과 확인은 다른 문장이어야 한다:
-- 그래야 잠금을 기다린 뒤의 확인이 방금 커밋된 마감을 본다.
create function private.assert_month_open(p_tenant uuid, p_day date) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_month date := date_trunc('month', p_day)::date;
begin
  perform private.lock_month(p_tenant, v_month, false);
  if exists (select 1 from private.month_closes m where m.tenant_id = p_tenant and m.month = v_month) then
    raise exception 'month_closed';
  end if;
end;
$$;

-- 매출에 잡히는 달(삭제하지 않았고 완료일이 있는 달)이 달라지는 상담 변경을 막는다.
-- 트리거가 거절하면 그 함수가 먼저 한 일(승인 링크 회수, 다른 일정 취소)도 함께 되돌려진다.
create function private.consults_month_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_old date := case when old.deleted_at is null then old.done_on end;
  v_new date := case when new.deleted_at is null then new.done_on end;
begin
  if date_trunc('month', v_old) is distinct from date_trunc('month', v_new) then
    if v_old is not null then
      perform private.assert_month_open(old.tenant_id, v_old);
    end if;
    if v_new is not null then
      perform private.assert_month_open(new.tenant_id, v_new);
    end if;
  end if;
  return new;
end;
$$;

create trigger consults_month_guard
  before update of done_on, deleted_at on public.consults
  for each row execute function private.consults_month_guard();

revoke all on function private.lock_month(uuid, date, boolean), private.assert_month_open(uuid, date),
  private.consults_month_guard()
from public, anon, authenticated, service_role;

-- 0027 본문에 마감 검사만 더한다. 같은 id 재호출 뒤에 두어, 이미 저장된 기록의 재시도는 성공한다.
create or replace function public.ledger_add(p_id uuid, p_vendor uuid, p_date date, p_kind text, p_amount bigint, p_memo text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.finance_tenant(true);
  v_memo text := btrim(coalesce(p_memo, ''));
  e private.ledger_entries%rowtype;
  v_active boolean;
  v_today date;
begin
  if p_id is null then
    raise exception 'invalid_input';
  end if;
  select * into e from private.ledger_entries x where x.tenant_id = v_tenant and x.id = p_id;
  if found then
    if (e.vendor_id, e.entry_date, e.kind, e.amount, e.memo) is not distinct from (p_vendor, p_date, p_kind, p_amount, v_memo) then
      return p_id;
    end if;
    raise exception 'conflict';
  end if;

  -- 추가하는 동안 거래처가 중지되지 않게 잠근다
  select x.active into v_active from private.vendors x where x.tenant_id = v_tenant and x.id = p_vendor for share;
  if not found then
    raise exception 'not_found';
  end if;
  if not v_active then
    raise exception 'vendor_inactive';
  end if;

  select (now() at time zone t.timezone)::date into v_today from public.tenants t where t.id = v_tenant;
  if p_kind is null or p_kind not in ('purchase', 'payment', 'sale', 'receipt')
     or p_amount is null or p_amount not between 1 and 100000000000
     or char_length(v_memo) > 300
     or p_date is null or p_date < date '2020-01-01' or p_date > v_today + 31 then
    raise exception 'invalid_input';
  end if;
  perform private.assert_month_open(v_tenant, p_date);

  insert into private.ledger_entries (tenant_id, id, vendor_id, entry_date, kind, amount, memo)
  values (v_tenant, p_id, p_vendor, p_date, p_kind, p_amount, v_memo)
  on conflict (tenant_id, id) do nothing;
  if not found then
    -- 동시에 두 번 눌렀다
    select * into e from private.ledger_entries x where x.tenant_id = v_tenant and x.id = p_id;
    if (e.vendor_id, e.entry_date, e.kind, e.amount, e.memo) is not distinct from (p_vendor, p_date, p_kind, p_amount, v_memo) then
      return p_id;
    end if;
    raise exception 'conflict';
  end if;

  perform private.audit(v_tenant, 'ledger.add', 'ledger_entry', p_id::text,
    jsonb_build_object('vendorId', p_vendor, 'kind', p_kind));
  return p_id;
end;
$$;

-- 취소 표시. 이미 취소한 기록은 마감한 달이어도 아무 일 없이 성공한다.
create or replace function public.ledger_void(p_id uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.finance_tenant(true);
  e private.ledger_entries%rowtype;
begin
  select * into e from private.ledger_entries x where x.tenant_id = v_tenant and x.id = p_id for update;
  if not found then
    raise exception 'not_found';
  end if;
  if e.voided_at is not null then
    return;
  end if;
  perform private.assert_month_open(v_tenant, e.entry_date);

  update private.ledger_entries x set voided_at = now(), voided_by = auth.uid()
  where x.tenant_id = v_tenant and x.id = p_id;
  perform private.audit(v_tenant, 'ledger.void', 'ledger_entry', p_id::text,
    jsonb_build_object('vendorId', e.vendor_id, 'kind', e.kind));
end;
$$;

-- 0027 본문에 마감한 달 목록을 더한다
create or replace function public.ledger_list(p_vendor uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.finance_tenant(false);
  v private.vendors%rowtype;
begin
  select * into v from private.vendors x where x.tenant_id = v_tenant and x.id = p_vendor;
  if not found then
    raise exception 'not_found';
  end if;
  return jsonb_build_object(
    'today', (select (now() at time zone t.timezone)::date from public.tenants t where t.id = v_tenant),
    'vendor', private.vendor_json(v),
    'closedMonths', coalesce((
      select jsonb_agg(to_char(m.month, 'YYYY-MM') order by m.month)
      from private.month_closes m where m.tenant_id = v_tenant
    ), '[]'::jsonb),
    'entries', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', e.id, 'date', e.entry_date, 'kind', e.kind, 'amount', e.amount, 'memo', e.memo,
          'createdByName', coalesce(btrim(p.display_name), ''), 'voidedAt', e.voided_at)
        order by e.entry_date desc, e.created_at desc, e.id desc)
      from private.ledger_entries e
      left join public.profiles p on p.id = e.created_by
      where e.tenant_id = v_tenant and e.vendor_id = p_vendor
    ), '[]'::jsonb));
end;
$$;

-- 그 달의 집계. 마감한 달은 이 결과를 저장해 두고 그대로 보인다.
-- 시공 매출의 기준은 대시보드와 같다(삭제하지 않았고 완료일이 그 달인 상담). 금액은 부가세 포함, supply만 공급가다.
create function private.settlement_data(p_tenant uuid, p_month date) returns jsonb
language sql stable security definer set search_path = ''
as $$
  with jobs as (
    select c.id, c.done_on, c.customer_name, c.assignee_id, c.done_schedule_id,
           coalesce(btrim(p.display_name), '') as assignee_name,
           coalesce((g.snapshot #>> '{result,supply}')::numeric, 0) as supply,
           coalesce((g.snapshot #>> '{result,total}')::numeric, 0) as total
    from public.consults c
    join public.quote_signatures g on g.tenant_id = c.tenant_id and g.quote_id = c.signed_quote_id
    left join public.profiles p on p.id = c.assignee_id
    where c.tenant_id = p_tenant and c.deleted_at is null
      and c.done_on >= p_month and c.done_on < p_month + interval '1 month'
  ), crew as (
    select j.id as consult_id, x.user_id, coalesce(btrim(p.display_name), '') as name
    from jobs j
    join private.schedule_crew x on x.tenant_id = p_tenant and x.schedule_id = j.done_schedule_id
    left join public.profiles p on p.id = x.user_id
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
    'jobs', coalesce((
      select jsonb_agg(jsonb_build_object(
          'date', j.done_on, 'customerName', j.customer_name, 'assigneeName', j.assignee_name,
          'crewNames', coalesce((select jsonb_agg(w.name order by w.name, w.user_id) from crew w where w.consult_id = j.id),
                                '[]'::jsonb),
          'total', j.total)
        order by j.done_on, j.id)
      from jobs j), '[]'::jsonb))
$$;

-- 'YYYY-MM'을 그 달 1일로. 2020-01부터 업체의 이번 달까지(p_ended면 이번 달도 제외)만 받는다.
create function private.settlement_month(p_tenant uuid, p_month text, p_ended boolean) returns date
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_month date;
  v_now date;
begin
  if p_month is null or p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'invalid_input';
  end if;
  v_month := (p_month || '-01')::date;
  select date_trunc('month', now() at time zone t.timezone)::date into v_now from public.tenants t where t.id = p_tenant;
  if v_month < date '2020-01-01' or v_month > v_now or (p_ended and v_month = v_now) then
    raise exception 'invalid_input';
  end if;
  return v_month;
end;
$$;

revoke all on function private.settlement_data(uuid, date), private.settlement_month(uuid, text, boolean)
from public, anon, authenticated, service_role;

-- p_month가 null이면 업체의 지난달
create function public.settlement_get(p_month text) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.finance_tenant(false);
  v_today date;
  v_month date;
  c private.month_closes%rowtype;
begin
  select (now() at time zone t.timezone)::date into v_today from public.tenants t where t.id = v_tenant;
  if p_month is null then
    v_month := (date_trunc('month', v_today) - interval '1 month')::date;
  else
    v_month := private.settlement_month(v_tenant, p_month, false);
  end if;
  select * into c from private.month_closes m where m.tenant_id = v_tenant and m.month = v_month;

  return jsonb_build_object(
    'month', to_char(v_month, 'YYYY-MM'),
    'today', v_today,
    'data', case when c.tenant_id is null then private.settlement_data(v_tenant, v_month) else c.snapshot end,
    'closed', case when c.tenant_id is not null
                then jsonb_build_object('at', c.closed_at, 'byName', c.closed_by_name, 'note', c.note) end,
    'closedMonths', coalesce((
      select jsonb_agg(to_char(m.month, 'YYYY-MM') order by m.month)
      from private.month_closes m where m.tenant_id = v_tenant
    ), '[]'::jsonb));
end;
$$;

-- p_seen은 화면이 보던 값이다. 그사이 바뀌었으면 마감하지 않는다(conflict).
create function public.settlement_close(p_month text, p_note text, p_seen jsonb) returns void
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
     jsonb_build_object('count', v_data #> '{sales,count}', 'total', v_data #> '{sales,total}') || (v_data -> 'ledger') then
    raise exception 'conflict';
  end if;

  insert into private.month_closes (tenant_id, month, closed_by_name, note, snapshot)
  values (v_tenant, v_month,
          coalesce((select btrim(p.display_name) from public.profiles p where p.id = auth.uid()), ''),
          v_note, v_data);
  perform private.audit(v_tenant, 'settlement.close', 'settlement', p_month, jsonb_build_object('month', p_month));
end;
$$;

-- 사장만. 마감 안 한 달이면 아무 일 없이 성공한다.
create function public.settlement_reopen(p_month text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.finance_tenant(true);
  v_month date;
begin
  if not exists (select 1 from public.memberships m
                 where m.tenant_id = v_tenant and m.user_id = auth.uid() and m.role = 'owner') then
    raise exception 'forbidden';
  end if;
  v_month := private.settlement_month(v_tenant, p_month, true);
  perform private.lock_month(v_tenant, v_month, true);
  delete from private.month_closes m where m.tenant_id = v_tenant and m.month = v_month;
  if found then
    perform private.audit(v_tenant, 'settlement.reopen', 'settlement', p_month, jsonb_build_object('month', p_month));
  end if;
end;
$$;

-- 홈 알림에 쓸 달: 지난달에 시공 완료나 원장 기록이 있는데 마감하지 않았을 때. 권한이 없거나 중지면 null.
create function public.settlement_due() returns text
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  v_month date;
begin
  if v_tenant is null or private.has_perm('finance') is not true then
    return null;
  end if;
  select (date_trunc('month', now() at time zone t.timezone) - interval '1 month')::date into v_month
  from public.tenants t where t.id = v_tenant and t.status <> 'suspended';
  if v_month is null
     or exists (select 1 from private.month_closes m where m.tenant_id = v_tenant and m.month = v_month) then
    return null;
  end if;
  if exists (select 1 from public.consults c where c.tenant_id = v_tenant and c.deleted_at is null
             and c.done_on >= v_month and c.done_on < v_month + interval '1 month')
     or exists (select 1 from private.ledger_entries e where e.tenant_id = v_tenant and e.voided_at is null
             and e.entry_date >= v_month and e.entry_date < v_month + interval '1 month') then
    return to_char(v_month, 'YYYY-MM');
  end if;
  return null;
end;
$$;

revoke all on function public.settlement_get(text), public.settlement_close(text, text, jsonb),
  public.settlement_reopen(text), public.settlement_due()
from public, anon, authenticated, service_role;
grant execute on function public.settlement_get(text), public.settlement_close(text, text, jsonb),
  public.settlement_reopen(text), public.settlement_due()
to authenticated;
