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
