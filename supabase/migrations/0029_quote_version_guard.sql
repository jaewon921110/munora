-- 0029: 견적안이 쓰는 가격표 버전은 서버가 정한다.
-- 새 견적안은 지금 가격표, 버전 변경은 지금 가격표로만. 재견적(source_quote_id는 클라이언트에 권한이 없다)은 원본 버전을 잇는다.
-- 옛 가격표에 고정된 초안은 가격을 유지하되, 할인을 지금 상한보다 높게 올리지 못한다.
create function private.quotes_version_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_latest uuid;
  v_latest_cap numeric;
  v_pinned_cap numeric;
begin
  -- 상한 기본값 50은 가격표 문서를 만드는 쪽(0012)과 같다
  select v.id, coalesce((v.doc #>> '{settings,maxDiscountPct}')::numeric, 50) into v_latest, v_latest_cap
  from public.price_list_versions v
  where v.tenant_id = new.tenant_id
  order by v.seq desc
  limit 1;

  if tg_op = 'INSERT' then
    if new.source_quote_id is null and v_latest is not null then
      new.price_list_version_id := v_latest;
    end if;
  elsif new.price_list_version_id is distinct from old.price_list_version_id then
    if new.price_list_version_id is distinct from v_latest then
      raise exception 'conflict';
    end if;
  -- 입력 모양이 틀린 값은 CHECK가 거부하게 둔다
  elsif new.price_list_version_id is distinct from v_latest
    and jsonb_typeof(new.input -> 'discountPct') = 'number' then
    select coalesce((v.doc #>> '{settings,maxDiscountPct}')::numeric, 50) into v_pinned_cap
    from public.price_list_versions v
    where v.tenant_id = new.tenant_id and v.id = new.price_list_version_id;
    -- 비교하는 값은 실제로 적용되는 할인율(고정 버전 상한으로 자른 값)이다
    if (new.input ->> 'discountPct')::numeric <= 100
      and least((new.input ->> 'discountPct')::numeric, v_pinned_cap)
        > greatest(v_latest_cap, least((old.input ->> 'discountPct')::numeric, v_pinned_cap)) then
      raise exception 'discount_over_cap';
    end if;
  end if;
  return new;
end;
$$;

-- 이름 순서상 quotes_signed_lock 뒤에 돈다(서명·승인 잠금 오류가 먼저다)
create trigger quotes_version_guard
  before insert or update on public.quotes
  for each row execute function private.quotes_version_guard();

revoke all on function private.quotes_version_guard() from public, anon, authenticated, service_role;
