-- 0013: 1단계 정리. 빈 any 조건 거부, 할인 경고 기준 ≤ 상한
-- 이유: 엔진 some([])은 거짓이지만 화면은 빈 any를 "항상 적용"으로 보여 줬다. 그래서 빈 any는 all로 옮기고 이후에는 거부한다.
-- 근거: PR #3 (c2a35f1) 빈 any 조건 정규화, 바뀐 칸 기준을 서버 문서와 맞춘 수정.

-- 1. 기존 행 정리: 빈 any는 "항상 적용"과 같은 뜻이라 all로 바꾼다
update public.auto_items
set "when" = jsonb_set("when", '{match}', '"all"')
where "when"->>'match' = 'any' and jsonb_array_length("when"->'conds') = 0;

update public.promo_rules
set "when" = jsonb_set("when", '{match}', '"all"')
where "when"->>'match' = 'any' and jsonb_array_length("when"->'conds') = 0;

-- 할인 경고 기준이 상한보다 크면 상한에 맞춘다
update public.pricing_settings
set discount_warn_pct = max_discount_pct
where discount_warn_pct > max_discount_pct;

-- 2. 조건 검사: 0011 본문과 같고, 빈 any를 거부하는 줄 하나만 더한다
-- 서명·immutable·search_path·권한은 0011과 같다(create or replace는 기존 권한을 유지한다)
create or replace function private.valid_when(p_when jsonb, p_allow_subtotal boolean) returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(
    case
      when p_when is null or jsonb_typeof(p_when) <> 'object' then false
      when p_when - 'match' - 'conds' <> '{}'::jsonb then false
      when jsonb_typeof(p_when -> 'match') <> 'string' or p_when ->> 'match' not in ('all', 'any') then false
      when jsonb_typeof(p_when -> 'conds') <> 'array' then false
      when p_when ->> 'match' = 'any' and jsonb_array_length(p_when -> 'conds') = 0 then false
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

-- 3. 할인 경고 기준은 상한 이하
alter table public.pricing_settings
  add constraint pricing_settings_warn_le_max check (discount_warn_pct <= max_discount_pct);
