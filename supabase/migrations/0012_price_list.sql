-- 0012: 가격표 버전(추가 전용), 엔진 문서 만들기, 적용(price_list_publish)
-- 편집용 표(0011)를 고쳐도 견적은 바뀌지 않는다. "적용"이 보이는 행으로 엔진 문서를 만들어 새 버전으로 고정한다.
-- 문서 형식은 @munora/pricing schema.ts가 기준이다. 계약 시험: 11_price_list.sql의 price-doc 구간 ↔ db-doc.test.ts.

-- 가격표 버전. 쓰기는 price_list_publish로만, 행 수정·삭제와 표 비우기는 트리거가 모든 역할에서 막는다.
create table public.price_list_versions (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  seq integer not null,
  doc jsonb not null,
  published_by uuid,
  published_at timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, seq),
  constraint price_list_versions_seq_min check (seq >= 1),
  constraint price_list_versions_doc_object check (jsonb_typeof(doc) = 'object')
);

create function private.price_list_versions_block() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'price list versions are append-only';
end;
$$;

create trigger price_list_versions_no_change
  before update or delete on public.price_list_versions
  for each row execute function private.price_list_versions_block();

create trigger price_list_versions_no_truncate
  before truncate on public.price_list_versions
  for each statement execute function private.price_list_versions_block();

-- 원가가 들어 있으므로 카탈로그와 같이 settings와 cost 권한이 모두 있어야 읽는다. 다른 구성원은 price_list_current()로 읽는다.
alter table public.price_list_versions enable row level security;
revoke all on public.price_list_versions from public, anon, authenticated;
grant select on public.price_list_versions to authenticated;
create policy price_list_versions_select on public.price_list_versions
  for select to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and (select private.can_read_pricing())
  );

-- 업체의 보이는 행으로 엔진 문서를 만든다.
--   값이 null인 cost·qtyBasis 키는 넣지 않는다(엔진의 optional은 null을 받지 않는다).
--   숨긴 그룹은 groupIds에서, 그 그룹의 옵션은 options에서, 숨겼거나 빠진 옵션은 disabledOptionIds에서 빠진다.
--   배열 순서는 sort_order, id(옵션은 그룹 순서가 먼저). 설정 행이 없으면 기본값.
create function private.price_doc(p_tenant uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$
  with g as (
    select * from public.option_groups where tenant_id = p_tenant and not hidden
  ),
  o as (
    select o.*, g.sort_order as group_sort
    from public.options o
    join g on g.id = o.group_id
    where o.tenant_id = p_tenant and not o.hidden
  ),
  p as (
    select * from public.products where tenant_id = p_tenant and not hidden
  )
  select jsonb_build_object(
    'version', 1,
    'settings', (
      select jsonb_build_object(
        'vatRatePct', coalesce(s.vat_rate_pct, 10),
        'vatDisplay', coalesce(s.vat_display, 'exclusive'),
        'maxDiscountPct', coalesce(s.max_discount_pct, 50),
        'discountWarnPct', coalesce(s.discount_warn_pct, 20),
        'costEstimatePct', coalesce(s.cost_estimate_pct, 60))
      from (values (1)) d (x)
      left join public.pricing_settings s on s.tenant_id = p_tenant
    ),
    'products', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', p.id, 'name', p.name, 'price', p.price, 'leaves', p.leaves, 'auto', p.auto,
          'groupIds', coalesce((
            select jsonb_agg(g.id order by g.sort_order, g.id)
            from public.product_option_groups l join g on g.id = l.group_id
            where l.tenant_id = p_tenant and l.product_id = p.id), '[]'::jsonb),
          'disabledOptionIds', coalesce((
            select jsonb_agg(o.id order by o.id)
            from public.product_disabled_options d join o on o.id = d.option_id
            where d.tenant_id = p_tenant and d.product_id = p.id), '[]'::jsonb))
        || case when p.cost is null then '{}'::jsonb else jsonb_build_object('cost', p.cost) end
        order by p.sort_order, p.id)
      from p), '[]'::jsonb),
    'groups', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', g.id, 'name', g.name, 'select', g.select_mode, 'required', g.required, 'unit', g.unit)
        || case when g.qty_basis is null then '{}'::jsonb else jsonb_build_object('qtyBasis', g.qty_basis) end
        order by g.sort_order, g.id)
      from g), '[]'::jsonb),
    'options', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', o.id, 'groupId', o.group_id, 'name', o.name, 'price', o.price)
        || case when o.cost is null then '{}'::jsonb else jsonb_build_object('cost', o.cost) end
        order by o.group_sort, o.group_id, o.sort_order, o.id)
      from o), '[]'::jsonb),
    'autoItems', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', a.id, 'name', a.name, 'price', a.price, 'unit', a.unit, 'when', a."when")
        || case when a.cost is null then '{}'::jsonb else jsonb_build_object('cost', a.cost) end
        || case when a.qty_basis is null then '{}'::jsonb else jsonb_build_object('qtyBasis', a.qty_basis) end
        order by a.sort_order, a.id)
      from public.auto_items a
      where a.tenant_id = p_tenant and not a.hidden), '[]'::jsonb),
    'promos', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', r.id, 'name', r.name, 'kind', r.kind,
          'value', coalesce(r.amount_won, r.percent), 'when', r."when")
        order by r.sort_order, r.id)
      from public.promo_rules r
      where r.tenant_id = p_tenant and not r.hidden), '[]'::jsonb),
    'areas', coalesce((
      select jsonb_agg(
        jsonb_build_object('id', s.id, 'name', s.name, 'fee', s.fee)
        order by s.sort_order, s.id)
      from public.service_areas s
      where s.tenant_id = p_tenant), '[]'::jsonb)
  )
$$;

-- require_members(0008)와 같은 순서: 업체 없음 → 업체 행 잠금 → 중지거나 카탈로그 읽기 권한(settings+cost) 없음 → forbidden.
-- 카탈로그를 볼 수 없는 사람이 남의 편집을 적용하지 않도록 표(0011)와 같은 권한을 요구한다.
-- 업체 행 잠금이 같은 업체의 동시 적용을 한 줄로 세운다(순번 경쟁은 unique (tenant_id, seq)가 마지막으로 막는다).
create function private.require_settings() returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  v_status text;
begin
  if v_tenant is null then
    raise exception 'forbidden';
  end if;
  select t.status into v_status from public.tenants t where t.id = v_tenant for update;
  if v_status = 'suspended' or private.can_read_pricing() is not true then
    raise exception 'forbidden';
  end if;
  return v_tenant;
end;
$$;

-- 적용: 문서를 만들고, 엔진이 거부할 문서면 첫 문제에서 멈추고, 통과하면 다음 순번으로 저장한다.
create function public.price_list_publish() returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_doc jsonb;
  v_bad text;
  v_seq integer;
  v_id uuid;
begin
  v_tenant := private.require_settings();
  v_doc := private.price_doc(v_tenant);

  -- 비율 규칙(비율 그룹의 옵션, 비율 자동 항목)은 금액·원가가 % 값이다
  select r ->> 'id' into v_bad
  from (
    select o.v as r
    from jsonb_array_elements(v_doc -> 'options') o (v)
    join jsonb_array_elements(v_doc -> 'groups') g (v) on g.v ->> 'id' = o.v ->> 'groupId'
    where g.v ->> 'unit' = 'percent'
    union all
    select a.v from jsonb_array_elements(v_doc -> 'autoItems') a (v) where a.v ->> 'unit' = 'percent'
  ) x
  where (r ->> 'price')::bigint > 100 or coalesce((r ->> 'cost')::bigint, 0) > 100
  limit 1;
  if v_bad is not null then
    raise exception 'percent over 100' using detail = v_bad;
  end if;

  -- 보이는 정률 프로모션이 한꺼번에 맞아도 100%를 넘지 않는다
  if (select coalesce(sum((p.v ->> 'value')::bigint), 0)
      from jsonb_array_elements(v_doc -> 'promos') p (v) where p.v ->> 'kind' = 'percent') > 100 then
    raise exception 'percent promos over 100';
  end if;

  -- 상품에 이어진 필수 그룹마다 그 상품에서 고를 수 있는 옵션이 하나는 있다
  select (p.v ->> 'id') || ' ' || gid.v into v_bad
  from jsonb_array_elements(v_doc -> 'products') p (v)
  cross join jsonb_array_elements_text(p.v -> 'groupIds') gid (v)
  join jsonb_array_elements(v_doc -> 'groups') g (v) on g.v ->> 'id' = gid.v
  where (g.v ->> 'required')::boolean
    and not exists (
      select 1 from jsonb_array_elements(v_doc -> 'options') o (v)
      where o.v ->> 'groupId' = gid.v
        and not (p.v -> 'disabledOptionIds') ? (o.v ->> 'id'))
  limit 1;
  if v_bad is not null then
    raise exception 'required group empty' using detail = v_bad;
  end if;

  -- 자동 항목·프로모션 조건이 가리키는 옵션이 문서에 있다
  select c.v ->> 'optionId' into v_bad
  from (
    select a.v -> 'when' as w from jsonb_array_elements(v_doc -> 'autoItems') a (v)
    union all
    select r.v -> 'when' from jsonb_array_elements(v_doc -> 'promos') r (v)
  ) x
  cross join jsonb_array_elements(x.w -> 'conds') c (v)
  where c.v ->> 'type' = 'option'
    and not exists (
      select 1 from jsonb_array_elements(v_doc -> 'options') o (v) where o.v ->> 'id' = c.v ->> 'optionId')
  limit 1;
  if v_bad is not null then
    raise exception 'condition option missing' using detail = v_bad;
  end if;

  select coalesce(max(v.seq), 0) + 1 into v_seq from public.price_list_versions v where v.tenant_id = v_tenant;
  insert into public.price_list_versions (tenant_id, seq, doc, published_by)
  values (v_tenant, v_seq, v_doc, auth.uid())
  returning id into v_id;

  perform private.audit(v_tenant, 'price_list.publish', 'price_list_version', v_id::text, jsonb_build_object('seq', v_seq));
  return jsonb_build_object('id', v_id, 'seq', v_seq);
end;
$$;

-- 함수 권한: 적용 RPC만 authenticated에 연다. 문서·잠금·트리거 함수는 아무에게도 열지 않는다.
revoke all on function private.price_list_versions_block(), private.price_doc(uuid), private.require_settings(),
  public.price_list_publish()
from public, anon, authenticated;
grant execute on function public.price_list_publish() to authenticated;

-- 적용하지 않은 변경 수: 지금 만들 문서와 최신 버전 문서(없으면 빈 문서)를 비교한다.
--   여섯 배열마다 id 기준으로 한쪽에만 있거나 내용이 다른 요소 수. 요소는 같고 순서만 다르면 그 배열은 1건.
--   settings가 다르면 1건. 카탈로그 읽기 권한(settings+cost)이 있어야 부른다(중지 업체도 읽기는 된다).
create function public.price_list_pending() returns integer
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  v_cur jsonb;
  v_last jsonb;
begin
  if v_tenant is null or private.can_read_pricing() is not true then
    raise exception 'forbidden';
  end if;
  v_cur := private.price_doc(v_tenant);
  select v.doc into v_last from public.price_list_versions v
  where v.tenant_id = v_tenant order by v.seq desc limit 1;
  v_last := coalesce(v_last, '{}'::jsonb);

  return (
    select coalesce(sum(case
      when d.n > 0 then d.n
      when coalesce(v_cur -> k.key, '[]'::jsonb) is distinct from coalesce(v_last -> k.key, '[]'::jsonb) then 1
      else 0 end), 0)::integer
    from unnest(array['products', 'groups', 'options', 'autoItems', 'promos', 'areas']) k (key)
    cross join lateral (
      select count(*) as n
      from (select e.v ->> 'id' as id, e.v from jsonb_array_elements(coalesce(v_cur -> k.key, '[]'::jsonb)) e (v)) a
      full join (select e.v ->> 'id' as id, e.v from jsonb_array_elements(coalesce(v_last -> k.key, '[]'::jsonb)) e (v)) b
        on a.id = b.id
      where a.v is distinct from b.v
    ) d
  ) + case when (v_cur -> 'settings') is distinct from (v_last -> 'settings') then 1 else 0 end;
end;
$$;

-- 현재(최신) 버전: 업체 구성원 누구나 읽는다. 버전이 없으면 null.
-- cost 권한이 없으면 products·options·autoItems 요소에서 cost 키를 뺀다.
create function public.price_list_current() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  v_id uuid;
  v_seq integer;
  v_doc jsonb;
  v_key text;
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
    foreach v_key in array array['products', 'options', 'autoItems'] loop
      if jsonb_typeof(v_doc -> v_key) = 'array' then
        v_doc := jsonb_set(v_doc, array[v_key], coalesce(
          (select jsonb_agg(e.v - 'cost' order by e.i)
           from jsonb_array_elements(v_doc -> v_key) with ordinality e (v, i)),
          '[]'::jsonb));
      end if;
    end loop;
  end if;
  return jsonb_build_object('id', v_id, 'seq', v_seq, 'doc', v_doc);
end;
$$;

revoke all on function public.price_list_pending(), public.price_list_current() from public, anon, authenticated;
grant execute on function public.price_list_pending(), public.price_list_current() to authenticated;
