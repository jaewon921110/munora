-- 0027: 거래처 원장
-- 표는 private에 두고 API 역할에는 열지 않는다. 읽기와 쓰기는 아래 public 함수로만 하고, 모두 finance 권한이 필요하다.
-- 새 거래처·새 기록의 id는 화면이 만든다. 같은 id와 같은 내용으로 다시 부르면 새로 쓰지 않고 성공한다.
-- 감사 detail에는 금액·거래처 이름·메모를 넣지 않는다(감사 기록은 settings 권한이면 읽는다).
-- 오류 코드는 P0001 + 짧은 영문 코드.

create table private.vendors (
  tenant_id uuid not null references public.tenants (id),
  id uuid not null,
  name text not null,
  kind text not null,
  memo text not null default '',
  active boolean not null default true,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id),
  constraint vendors_name_len check (char_length(name) between 1 and 40),
  constraint vendors_kind_check check (kind in ('supplier', 'customer', 'both')),
  constraint vendors_memo_len check (char_length(memo) <= 500)
);
create unique index vendors_name_idx on private.vendors (tenant_id, lower(name));

create trigger vendors_bump_version
  before update on private.vendors
  for each row execute function private.bump_version();

-- 지우지 않는다. 잘못 쓴 기록은 voided_at으로 취소 표시만 한다.
create table private.ledger_entries (
  tenant_id uuid not null,
  id uuid not null,
  vendor_id uuid not null,
  entry_date date not null,
  kind text not null,
  -- 부가세를 포함해 실제로 주고받는 원
  amount bigint not null,
  memo text not null default '',
  created_by uuid not null default auth.uid(),
  -- 한 트랜잭션 안에서도 쓴 순서가 남게 clock_timestamp()
  created_at timestamptz not null default clock_timestamp(),
  voided_at timestamptz,
  voided_by uuid,
  primary key (tenant_id, id),
  foreign key (tenant_id, vendor_id) references private.vendors (tenant_id, id),
  constraint ledger_kind_check check (kind in ('purchase', 'payment', 'sale', 'receipt')),
  constraint ledger_amount_check check (amount between 1 and 100000000000),
  constraint ledger_memo_len check (char_length(memo) <= 300)
);
create index ledger_vendor_idx on private.ledger_entries (tenant_id, vendor_id, entry_date);

alter table private.vendors enable row level security;
alter table private.ledger_entries enable row level security;
revoke all on private.vendors, private.ledger_entries from public, anon, authenticated, service_role;

-- 공통 문지기. 권한이 없거나, 쓰기인데 업체가 중지면 forbidden. 호출자의 업체를 돌려준다.
create function private.finance_tenant(p_write boolean) returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
begin
  if v_tenant is null or private.has_perm('finance') is not true
     or (p_write and exists (select 1 from public.tenants t where t.id = v_tenant and t.status = 'suspended')) then
    raise exception 'forbidden';
  end if;
  return v_tenant;
end;
$$;

-- 거래처 한 곳과 잔액(취소한 기록은 뺀다)
create function private.vendor_json(v private.vendors) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', v.id, 'name', v.name, 'kind', v.kind, 'memo', v.memo, 'active', v.active, 'version', v.version,
    'payable', coalesce(sum(case e.kind when 'purchase' then e.amount when 'payment' then -e.amount end), 0),
    'receivable', coalesce(sum(case e.kind when 'sale' then e.amount when 'receipt' then -e.amount end), 0))
  from private.ledger_entries e
  where e.tenant_id = v.tenant_id and e.vendor_id = v.id and e.voided_at is null
$$;

revoke all on function private.finance_tenant(boolean), private.vendor_json(private.vendors)
from public, anon, authenticated, service_role;

create function public.vendor_list() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.finance_tenant(false);
begin
  return coalesce((
    select jsonb_agg(private.vendor_json(v) order by v.active desc, v.name, v.id)
    from private.vendors v where v.tenant_id = v_tenant
  ), '[]'::jsonb);
end;
$$;

-- p_version이 null이면 p_id로 만든다(p_active는 무시). 아니면 그 version의 거래처를 고친다.
create function public.vendor_save(p_id uuid, p_version integer, p_name text, p_kind text, p_memo text, p_active boolean)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.finance_tenant(true);
  v_name text := btrim(coalesce(p_name, ''));
  v_memo text := btrim(coalesce(p_memo, ''));
  v private.vendors%rowtype;
begin
  if p_id is null then
    raise exception 'invalid_input';
  end if;
  -- 재호출은 입력·이름 검사보다 먼저 본다(자기 이름과 겹쳐 실패하지 않게)
  if p_version is null then
    select * into v from private.vendors x where x.tenant_id = v_tenant and x.id = p_id;
    if found then
      if v.name = v_name and v.kind = p_kind and v.memo = v_memo then
        return p_id;
      end if;
      raise exception 'conflict';
    end if;
  end if;

  if char_length(v_name) not between 1 and 40 or p_kind is null or p_kind not in ('supplier', 'customer', 'both')
     or char_length(v_memo) > 500 then
    raise exception 'invalid_input';
  end if;

  if p_version is null then
    insert into private.vendors (tenant_id, id, name, kind, memo)
    values (v_tenant, p_id, v_name, p_kind, v_memo)
    on conflict do nothing;
    if not found then
      -- 동시에 두 번 눌렀거나 같은 이름이 있다
      select * into v from private.vendors x where x.tenant_id = v_tenant and x.id = p_id;
      if not found then
        raise exception 'duplicate_name';
      end if;
      if v.name = v_name and v.kind = p_kind and v.memo = v_memo then
        return p_id;
      end if;
      raise exception 'conflict';
    end if;
  else
    begin
      update private.vendors x set name = v_name, kind = p_kind, memo = v_memo, active = coalesce(p_active, x.active)
      where x.tenant_id = v_tenant and x.id = p_id and x.version = p_version;
    exception when unique_violation then
      raise exception 'duplicate_name';
    end;
    if not found then
      if exists (select 1 from private.vendors x where x.tenant_id = v_tenant and x.id = p_id) then
        raise exception 'conflict';
      end if;
      raise exception 'not_found';
    end if;
  end if;

  perform private.audit(v_tenant, 'vendor.save', 'vendor', p_id::text, '{}'::jsonb);
  return p_id;
end;
$$;

revoke all on function public.vendor_list(), public.vendor_save(uuid, integer, text, text, text, boolean)
from public, anon, authenticated, service_role;
grant execute on function public.vendor_list(), public.vendor_save(uuid, integer, text, text, text, boolean)
to authenticated;
