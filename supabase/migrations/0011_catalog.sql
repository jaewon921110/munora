-- 0011: 카탈로그 편집용 표(상품·옵션 그룹·옵션·연결·끈 옵션·자동 항목·프로모션·출장 지역·업체 설정)
-- 0001 머리말의 "쓰기는 RPC로만"과 달리 이 표들은 RLS 아래 직접 쓴다(스펙 §4 표 단위 편집).
--   읽기: 같은 업체 + settings와 cost 권한 둘 다(판매가·원가를 같은 표에서 편집한다, 스펙 §3-6 B안).
--         settings만 있는 사람도 원가는 못 본다. 다른 구성원은 0012의 price_list_current()로 읽는다.
--   쓰기: 읽기 조건 + 업체가 중지 상태가 아님(private.can_edit_pricing). tenant_id·id는 고칠 수 없다.
-- 엔진 문서 형식(@munora/pricing schema.ts)과 맞추는 검사는 CHECK로, 문서 단위 검사는 0012 적용 함수가 한다.

-- 조건(when) 모양 검사: {match: all|any, conds: [...]}이고 cond는 엔진의 다섯 종류와 키가 정확히 같아야 한다.
-- 최소 금액 조건은 프로모션에서만 쓴다(p_allow_subtotal). CHECK가 호출자 권한으로 돌므로 authenticated에 연다.
create function private.valid_when(p_when jsonb, p_allow_subtotal boolean) returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(
    case
      when p_when is null or jsonb_typeof(p_when) <> 'object' then false
      when p_when - 'match' - 'conds' <> '{}'::jsonb then false
      when jsonb_typeof(p_when -> 'match') <> 'string' or p_when ->> 'match' not in ('all', 'any') then false
      when jsonb_typeof(p_when -> 'conds') <> 'array' then false
      else not exists (
        select 1
        from jsonb_array_elements(p_when -> 'conds') c(v)
        where not coalesce(
          case
            when jsonb_typeof(c.v) <> 'object' then false
            when c.v ->> 'type' = 'always' then c.v = '{"type":"always"}'::jsonb
            when c.v ->> 'type' = 'product_flag' then c.v = '{"type":"product_flag","flag":"auto"}'::jsonb
            when c.v ->> 'type' = 'option' then
              c.v - 'type' - 'optionId' = '{}'::jsonb
              and jsonb_typeof(c.v -> 'optionId') = 'string' and c.v ->> 'optionId' <> ''
            when c.v ->> 'type' = 'context_flag' then
              c.v - 'type' - 'flag' = '{}'::jsonb
              and jsonb_typeof(c.v -> 'flag') = 'string' and c.v ->> 'flag' <> ''
            when c.v ->> 'type' = 'subtotal_min' then
              p_allow_subtotal
              and c.v - 'type' - 'amount' = '{}'::jsonb
              and jsonb_typeof(c.v -> 'amount') = 'number'
              and case when jsonb_typeof(c.v -> 'amount') = 'number' then
                    (c.v -> 'amount')::numeric = trunc((c.v -> 'amount')::numeric)
                    and (c.v -> 'amount')::numeric between 0 and 9007199254740991
                  end
            else false
          end,
          false)
      )
    end,
    false)
$$;

-- 카탈로그 읽기: settings와 cost 권한이 모두 있다
create function private.can_read_pricing() returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(private.has_perm('settings') and private.has_perm('cost'), false)
$$;

-- 편집 가능: 카탈로그를 읽을 수 있고 현재 업체가 중지 상태가 아니다
create function private.can_edit_pricing() returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    private.can_read_pricing()
    and exists (
      select 1 from public.tenants t
      where t.id = private.current_tenant() and t.status <> 'suspended'
    ),
    false)
$$;

-- 상품
create table public.products (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  name text not null,
  price bigint not null,
  cost bigint,
  leaves integer not null,
  auto boolean not null default false,
  template_key text,
  sort_order integer not null default 0,
  hidden boolean not null default false,
  primary key (tenant_id, id),
  constraint products_name_len check (char_length(name) between 1 and 60),
  constraint products_price_range check (price between 0 and 1000000000000),
  constraint products_cost_range check (cost between 0 and 1000000000000),
  constraint products_leaves_min check (leaves >= 1),
  constraint products_template_key_len check (char_length(template_key) between 1 and 60)
);

-- 옵션 그룹. ㎡당·구간표는 견적서 샘플 뒤에 연다(스펙 §6).
create table public.option_groups (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  name text not null,
  select_mode text not null,
  required boolean not null default false,
  unit text not null,
  qty_basis text,
  sort_order integer not null default 0,
  hidden boolean not null default false,
  primary key (tenant_id, id),
  constraint option_groups_name_len check (char_length(name) between 1 and 60),
  constraint option_groups_select_mode check (select_mode in ('single', 'multi')),
  constraint option_groups_unit check (unit in ('fixed', 'per_qty', 'per_length', 'percent')),
  constraint option_groups_qty_basis check (qty_basis in ('leaves', 'handle_leaves', 'panes')),
  constraint option_groups_per_qty_basis check (unit <> 'per_qty' or qty_basis is not null)
);

-- 옵션
create table public.options (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  group_id uuid not null,
  name text not null,
  price bigint not null,
  cost bigint,
  attrs jsonb not null default '{}'::jsonb,
  sort_order integer not null default 0,
  hidden boolean not null default false,
  primary key (tenant_id, id),
  foreign key (tenant_id, group_id) references public.option_groups (tenant_id, id) on delete cascade,
  constraint options_name_len check (char_length(name) between 1 and 60),
  constraint options_price_range check (price between 0 and 1000000000000),
  constraint options_cost_range check (cost between 0 and 1000000000000),
  constraint options_attrs_object check (jsonb_typeof(attrs) = 'object')
);
create index options_group_idx on public.options (tenant_id, group_id);

-- 상품 ↔ 옵션 그룹 연결
create table public.product_option_groups (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  product_id uuid not null,
  group_id uuid not null,
  primary key (tenant_id, product_id, group_id),
  foreign key (tenant_id, product_id) references public.products (tenant_id, id) on delete cascade,
  foreign key (tenant_id, group_id) references public.option_groups (tenant_id, id) on delete cascade
);
create index product_option_groups_group_idx on public.product_option_groups (tenant_id, group_id);

-- 상품에서 끈 옵션(배열 대신 표: 옵션을 지우면 함께 지워진다)
create table public.product_disabled_options (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  product_id uuid not null,
  option_id uuid not null,
  primary key (tenant_id, product_id, option_id),
  foreign key (tenant_id, product_id) references public.products (tenant_id, id) on delete cascade,
  foreign key (tenant_id, option_id) references public.options (tenant_id, id) on delete cascade
);
create index product_disabled_options_option_idx on public.product_disabled_options (tenant_id, option_id);

-- 자동 항목(조건이 맞으면 붙는 줄, 예: 고시 막판). 최소 금액 조건은 쓸 수 없다.
create table public.auto_items (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  name text not null,
  price bigint not null,
  cost bigint,
  unit text not null,
  qty_basis text,
  "when" jsonb not null,
  sort_order integer not null default 0,
  hidden boolean not null default false,
  primary key (tenant_id, id),
  constraint auto_items_name_len check (char_length(name) between 1 and 60),
  constraint auto_items_price_range check (price between 0 and 1000000000000),
  constraint auto_items_cost_range check (cost between 0 and 1000000000000),
  constraint auto_items_unit check (unit in ('fixed', 'per_qty', 'per_length', 'percent')),
  constraint auto_items_qty_basis check (qty_basis in ('leaves', 'handle_leaves', 'panes')),
  constraint auto_items_per_qty_basis check (unit <> 'per_qty' or qty_basis is not null),
  constraint auto_items_when check (private.valid_when("when", false))
);

-- 프로모션: 정액(원) 또는 정률(%) 중 하나
create table public.promo_rules (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  name text not null,
  kind text not null,
  amount_won bigint,
  percent integer,
  "when" jsonb not null,
  sort_order integer not null default 0,
  hidden boolean not null default false,
  primary key (tenant_id, id),
  constraint promo_rules_name_len check (char_length(name) between 1 and 60),
  constraint promo_rules_value check (
    (kind = 'amount' and amount_won between 0 and 1000000000000 and percent is null)
    or (kind = 'percent' and percent between 0 and 100 and amount_won is null)
  ),
  constraint promo_rules_when check (private.valid_when("when", true))
);

-- 출장 지역. 키워드는 주소 매칭용이라 가격표 문서에는 넣지 않는다.
create table public.service_areas (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  name text not null,
  fee bigint not null,
  keywords text[] not null default '{}',
  sort_order integer not null default 0,
  primary key (tenant_id, id),
  constraint service_areas_name_len check (char_length(name) between 1 and 60),
  constraint service_areas_fee_range check (fee between 0 and 1000000000000)
);

-- 업체 설정(업체당 1행). 행이 없으면 가격표 문서는 아래 기본값을 쓴다.
create table public.pricing_settings (
  tenant_id uuid primary key default private.current_tenant() references public.tenants (id),
  vat_rate_pct integer not null default 10,
  vat_display text not null default 'exclusive',
  max_discount_pct integer not null default 50,
  discount_warn_pct integer not null default 20,
  cost_estimate_pct integer not null default 60,
  constraint pricing_settings_vat_rate check (vat_rate_pct between 0 and 100),
  constraint pricing_settings_vat_display check (vat_display in ('exclusive', 'inclusive')),
  constraint pricing_settings_max_discount check (max_discount_pct between 0 and 100),
  constraint pricing_settings_discount_warn check (discount_warn_pct between 0 and 100),
  constraint pricing_settings_cost_estimate check (cost_estimate_pct between 0 and 100)
);

-- RLS와 권한: 9개 표 모두 같은 규칙. update는 tenant_id·id를 뺀 열만 연다.
do $$
declare
  v_t text;
  v_cols text;
begin
  foreach v_t in array array['products', 'option_groups', 'options', 'product_option_groups',
    'product_disabled_options', 'auto_items', 'promo_rules', 'service_areas', 'pricing_settings']
  loop
    execute format('alter table public.%I enable row level security', v_t);
    execute format('revoke all on public.%I from public, anon, authenticated', v_t);
    execute format('grant select, insert on public.%I to authenticated', v_t);
    if v_t <> 'pricing_settings' then
      execute format('grant delete on public.%I to authenticated', v_t);
    end if;

    select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into v_cols
    from pg_attribute a
    where a.attrelid = format('public.%I', v_t)::regclass
      and a.attnum > 0 and not a.attisdropped and a.attname not in ('tenant_id', 'id');
    execute format('grant update (%s) on public.%I to authenticated', v_cols, v_t);

    execute format($p$create policy %I on public.%I for select to authenticated
      using (tenant_id = (select private.current_tenant()) and (select private.can_read_pricing()))$p$,
      v_t || '_select', v_t);
    execute format($p$create policy %I on public.%I for insert to authenticated
      with check (tenant_id = (select private.current_tenant()) and (select private.can_edit_pricing()))$p$,
      v_t || '_insert', v_t);
    execute format($p$create policy %I on public.%I for update to authenticated
      using (tenant_id = (select private.current_tenant()) and (select private.can_edit_pricing()))
      with check (tenant_id = (select private.current_tenant()) and (select private.can_edit_pricing()))$p$,
      v_t || '_update', v_t);
    if v_t <> 'pricing_settings' then
      execute format($p$create policy %I on public.%I for delete to authenticated
        using (tenant_id = (select private.current_tenant()) and (select private.can_edit_pricing()))$p$,
        v_t || '_delete', v_t);
    end if;
  end loop;
end;
$$;

-- 함수 권한: CHECK와 RLS 정책이 호출자 권한으로 부르므로 authenticated에만 연다
revoke all on function private.valid_when(jsonb, boolean), private.can_read_pricing(), private.can_edit_pricing() from public, anon, authenticated;
grant execute on function private.valid_when(jsonb, boolean), private.can_read_pricing(), private.can_edit_pricing() to authenticated;
