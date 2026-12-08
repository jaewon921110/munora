-- 0015: 견적안(quotes), 견적 번호, 고정 가격표 버전 읽기
-- 쓰기는 상담의 쓰기 범위를 따른다(판정 3). 입력 JSON의 원가 키는 금지한다(판정 1). 원가 행·서명·재견적은 이후 마이그레이션 몫.

-- 입력 모양: 키 네 개만, 문·직접 입력 30개 이하, 할인율은 0~100 정수, 원가 키 없음, 64KiB 이하.
-- 깊은 검증(항목 값 등)은 앱·Edge의 parseQuoteInput 몫이다.
create function private.valid_quote_input(p jsonb) returns boolean
language plpgsql immutable set search_path = ''
as $$
begin
  if jsonb_typeof(p) is distinct from 'object' then return false; end if;
  if (select count(*) from jsonb_object_keys(p)) <> 4 then return false; end if;
  if not (p ?& array['doors', 'areaId', 'custom', 'discountPct']) then return false; end if;
  if jsonb_typeof(p -> 'doors') is distinct from 'array' then return false; end if;
  if jsonb_array_length(p -> 'doors') > 30 then return false; end if;
  if jsonb_typeof(p -> 'custom') is distinct from 'array' then return false; end if;
  if jsonb_array_length(p -> 'custom') > 30 then return false; end if;
  if jsonb_typeof(p -> 'areaId') not in ('null', 'string') then return false; end if;
  if jsonb_typeof(p -> 'discountPct') is distinct from 'number' then return false; end if;
  if (p ->> 'discountPct')::numeric not between 0 and 100 then return false; end if;
  if (p ->> 'discountPct')::numeric <> trunc((p ->> 'discountPct')::numeric) then return false; end if;
  if jsonb_path_exists(p, 'lax $.**.cost') then return false; end if;
  if octet_length(p::text) > 65536 then return false; end if;
  return true;
end;
$$;

-- 연도별 견적 번호 카운터. API 역할은 읽지도 쓰지도 못한다(번호는 next_quote_no가 만든다).
create table private.quote_counters (
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  year integer not null,
  last integer not null,
  primary key (tenant_id, year)
);

revoke all on private.quote_counters from public, anon, authenticated, service_role;

-- 번호: 업체 시간대 기준 연도, 업체별·연도별 순번. 자릿수는 최소 4, 9999 다음은 5자리가 된다.
-- 동시성: upsert의 행 잠금이 같은 (업체, 연도) 증가를 한 줄로 세운다. unique (tenant_id, quote_no)가 마지막으로 막는다.
create function private.next_quote_no(p_tenant uuid, p_at timestamptz) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_year integer;
  v_last integer;
begin
  select extract(year from p_at at time zone t.timezone)::integer into v_year
  from public.tenants t where t.id = p_tenant;
  if v_year is null then
    raise exception 'not_found';
  end if;

  insert into private.quote_counters as c (tenant_id, year, last) values (p_tenant, v_year, 1)
  on conflict (tenant_id, year) do update set last = c.last + 1
  returning c.last into v_last;

  return v_year::text || '-' || lpad(v_last::text, greatest(4, length(v_last::text)), '0');
end;
$$;

-- 견적안 표. 쓰기 열만 권한을 준다. 번호·상태(서명 전이는 0017)·작성자 열은 서버가 정한다.
create table public.quotes (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  consult_id uuid not null,
  quote_no text not null,
  price_list_version_id uuid not null,
  input jsonb not null check (private.valid_quote_input(input)),
  status text not null default 'draft',
  source_quote_id uuid,
  version integer not null default 1,
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, quote_no),
  foreign key (tenant_id, consult_id) references public.consults (tenant_id, id),
  foreign key (tenant_id, price_list_version_id) references public.price_list_versions (tenant_id, id),
  foreign key (tenant_id, source_quote_id) references public.quotes (tenant_id, id),
  constraint quotes_status_check check (status in ('draft', 'sent', 'revision_requested', 'signed'))
);
create index quotes_consult_idx on public.quotes (tenant_id, consult_id);

-- 상담이 서명 견적을 가리키는 연결은 견적안 표가 생긴 뒤에 건다
alter table public.consults
  add constraint consults_signed_quote_fk
  foreign key (tenant_id, signed_quote_id) references public.quotes (tenant_id, id);

-- 상담 쓰기 범위 확인: 이 상담을 지금 고칠 수 있는가(행이 없거나 지워졌으면 거짓). RLS용이므로 authenticated에 연다.
create function private.my_consult_writable(p_tenant uuid, p_consult uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce((
    select private.consult_access(auth.uid(), c.tenant_id, c.created_by, c.assignee_id, true)
    from public.consults c
    where c.tenant_id = p_tenant and c.id = p_consult and c.deleted_at is null
  ), false)
$$;

-- 트리거 함수들: 모두 정의자 권한. 번호 부여, 종료된 상담 잠금, 서명 잠금, 버전 올림.
create function private.quotes_number() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  new.quote_no := private.next_quote_no(new.tenant_id, now());
  return new;
end;
$$;

create function private.quotes_consult_open() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
  v_deleted timestamptz;
begin
  select c.status, c.deleted_at into v_status, v_deleted
  from public.consults c
  where c.tenant_id = new.tenant_id and c.id = new.consult_id;
  -- 상담을 못 찾으면 통과시킨다(외래키가 거부한다)
  if v_status = 'closed' or v_deleted is not null then
    raise exception 'consult_closed';
  end if;
  return new;
end;
$$;

create function private.quotes_signed_lock() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if old.status = 'signed' then
    raise exception 'quote_signed';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

create function private.quotes_no_truncate() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  raise exception 'forbidden';
end;
$$;

create trigger quotes_number
  before insert on public.quotes
  for each row execute function private.quotes_number();

create trigger quotes_consult_open
  before insert or update on public.quotes
  for each row execute function private.quotes_consult_open();

create trigger quotes_signed_lock
  before update or delete on public.quotes
  for each row execute function private.quotes_signed_lock();

create trigger quotes_no_truncate
  before truncate on public.quotes
  for each statement execute function private.quotes_no_truncate();

create trigger quotes_bump_version
  before update on public.quotes
  for each row execute function private.bump_version();

-- RLS: 보기는 그 상담이 select로 보일 때, 쓰기는 상담 쓰기 범위(my_consult_writable)일 때만
alter table public.quotes enable row level security;

create policy quotes_select on public.quotes
  for select to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and exists (
      select 1 from public.consults c
      where c.tenant_id = quotes.tenant_id and c.id = quotes.consult_id
    )
  );

create policy quotes_insert on public.quotes
  for insert to authenticated
  with check (
    tenant_id = (select private.current_tenant())
    and created_by = (select auth.uid())
    and private.my_consult_writable(tenant_id, consult_id)
  );

create policy quotes_update on public.quotes
  for update to authenticated
  using (private.my_consult_writable(tenant_id, consult_id))
  with check (private.my_consult_writable(tenant_id, consult_id));

create policy quotes_delete on public.quotes
  for delete to authenticated
  using (private.my_consult_writable(tenant_id, consult_id));

-- 표 권한: 쓰기 열만 연다
revoke all on public.quotes from public, anon, authenticated;
grant select, delete on public.quotes to authenticated;
grant insert (consult_id, price_list_version_id, input) on public.quotes to authenticated;
grant update (input, price_list_version_id) on public.quotes to authenticated;

-- 가격표 원가 제거: 상품·옵션·자동 항목의 cost 키를 뺀다(price_list_current와 고정 버전 읽기가 같이 쓴다)
create function private.strip_doc_cost(p_doc jsonb) returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare
  v_key text;
begin
  foreach v_key in array array['products', 'options', 'autoItems'] loop
    if jsonb_typeof(p_doc -> v_key) = 'array' then
      p_doc := jsonb_set(p_doc, array[v_key], coalesce(
        (select jsonb_agg(e.v - 'cost' order by e.i)
         from jsonb_array_elements(p_doc -> v_key) with ordinality e (v, i)),
        '[]'::jsonb));
    end if;
  end loop;
  return p_doc;
end;
$$;

-- price_list_current는 같은 결과를 내도록 원가 제거를 위 함수로 옮긴다(12_price_list_read.sql이 그대로 통과해야 한다)
create or replace function public.price_list_current() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  v_id uuid;
  v_seq integer;
  v_doc jsonb;
begin
  if v_tenant is null then
    raise exception 'forbidden';
  end if;
  select v.id, v.seq, v.doc into v_id, v_seq, v_doc from public.price_list_versions v
  where v.tenant_id = v_tenant order by v.seq desc limit 1;
  if v_id is null then
    return null;
  end if;

  if private.has_perm('cost') is not true then
    v_doc := private.strip_doc_cost(v_doc);
  end if;
  return jsonb_build_object('id', v_id, 'seq', v_seq, 'doc', v_doc);
end;
$$;

-- 고정 가격표 버전: 이 견적안이 가리키는 버전을 돌려준다. 견적안이 보여야 하고(상담 보기 범위), 원가는 cost 권한자에게만.
create function public.price_list_version_for_quote(p_quote_id uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  v_id uuid;
  v_seq integer;
  v_doc jsonb;
begin
  select pv.id, pv.seq, pv.doc into v_id, v_seq, v_doc
  from public.quotes q
  join public.consults c on c.tenant_id = q.tenant_id and c.id = q.consult_id
  join public.price_list_versions pv on pv.tenant_id = q.tenant_id and pv.id = q.price_list_version_id
  where q.tenant_id = v_tenant
    and q.id = p_quote_id
    and c.deleted_at is null
    and private.my_consult_access(c.tenant_id, c.created_by, c.assignee_id, false);
  if v_id is null then
    raise exception 'not_found';
  end if;

  if private.has_perm('cost') is not true then
    v_doc := private.strip_doc_cost(v_doc);
  end if;
  return jsonb_build_object('id', v_id, 'seq', v_seq, 'doc', v_doc);
end;
$$;

-- 함수 권한: 사용자 입력 검사와 고정 버전 읽기, 그리고 RLS용 쓰기 확인만 연다
revoke all on function private.valid_quote_input(jsonb), private.next_quote_no(uuid, timestamptz),
  private.quotes_number(), private.quotes_consult_open(), private.quotes_signed_lock(), private.quotes_no_truncate(),
  private.strip_doc_cost(jsonb), private.my_consult_writable(uuid, uuid), public.price_list_version_for_quote(uuid)
from public, anon, authenticated;
grant execute on function private.valid_quote_input(jsonb), private.my_consult_writable(uuid, uuid),
  public.price_list_version_for_quote(uuid)
to authenticated;
