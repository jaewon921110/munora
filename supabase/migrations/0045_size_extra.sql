-- 0045: 상품의 실측 치수 추가금. 가로·세로가 기본 치수를 넘으면 100mm마다(올림) 금액이 붙는다(계산은 packages/pricing).

alter table public.products
  add column width_base_mm integer,
  add column width_step_price bigint,
  add column width_step_cost bigint,
  add column height_base_mm integer,
  add column height_step_price bigint,
  add column height_step_cost bigint,
  add constraint products_width_base check (width_base_mm between 1 and 100000),
  add constraint products_height_base check (height_base_mm between 1 and 100000),
  add constraint products_width_step_price check (width_step_price between 0 and 1000000000000),
  add constraint products_height_step_price check (height_step_price between 0 and 1000000000000),
  add constraint products_width_step_cost check (width_step_cost between 0 and 1000000000000),
  add constraint products_height_step_cost check (height_step_cost between 0 and 1000000000000);

-- 0011은 만들 때 있던 열에만 update를 열었다
grant update (width_base_mm, width_step_price, width_step_cost, height_base_mm, height_step_price, height_step_cost)
  on public.products to authenticated;

-- 0012의 price_doc에 widthExtra·heightExtra를 더한다(기본 치수가 비면 넣지 않는다).
-- 문 모양(template·look)도 함께 게시해 견적의 그림이 견적이 고정한 게시본을 따르게 한다. looks는 그 게시본이라는 표시다.
create or replace function private.price_doc(p_tenant uuid) returns jsonb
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
    'looks', true,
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
        || case when p.template_key in ('triple', 'single_slide', 'swing', 'swing_pair', 'swing_unequal')
             then jsonb_build_object('template', p.template_key) else '{}'::jsonb end
        || case when p.width_base_mm is null then '{}'::jsonb else jsonb_build_object('widthExtra', jsonb_strip_nulls(
             jsonb_build_object('baseMm', p.width_base_mm, 'price', coalesce(p.width_step_price, 0), 'cost', p.width_step_cost))) end
        || case when p.height_base_mm is null then '{}'::jsonb else jsonb_build_object('heightExtra', jsonb_strip_nulls(
             jsonb_build_object('baseMm', p.height_base_mm, 'price', coalesce(p.height_step_price, 0), 'cost', p.height_step_cost))) end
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
        || case when private.composite_option_look(o.attrs -> 'look') is null then '{}'::jsonb
             else jsonb_build_object('look', private.composite_option_look(o.attrs -> 'look')) end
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

-- 0019의 원가 제거에 치수 추가금의 원가를 더한다
create or replace function private.strip_doc_cost(p_doc jsonb) returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare
  v_key text;
begin
  foreach v_key in array array['products', 'options', 'autoItems'] loop
    if jsonb_typeof(p_doc -> v_key) = 'array' then
      p_doc := jsonb_set(p_doc, array[v_key], coalesce(
        (select jsonb_agg(e.v - 'cost' #- '{widthExtra,cost}' #- '{heightExtra,cost}' order by e.i)
         from jsonb_array_elements(p_doc -> v_key) with ordinality e (v, i)),
        '[]'::jsonb));
    end if;
  end loop;
  -- 추정 원가 비율은 모든 항목의 추정 원가를 역산하게 하므로 원가 없는 호출에는 0을 준다
  if jsonb_typeof(p_doc -> 'settings') = 'object' then
    p_doc := jsonb_set(p_doc, '{settings,costEstimatePct}', '0'::jsonb);
  end if;
  return p_doc;
end;
$$;
