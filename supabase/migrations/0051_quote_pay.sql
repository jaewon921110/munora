-- 0051: 견적 입력의 결제 수단(pay). 현금이면 부가세를 더하지 않는다(계산은 앱·Edge의 엔진).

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
  if octet_length(p::text) > 65536 then return false; end if;
  return true;
end;
$$;

-- pay를 모르는 예전 화면이 저장하면서 고른 결제 수단을 지우지 못하게 한다(0043과 같은 방식의 호환 장치).
-- 새 화면은 한 번 고른 pay를 늘 지니고 보낸다.
create function private.quotes_pay_guard() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.input ? 'pay' and not new.input ? 'pay' then
    raise exception 'conflict';
  end if;
  return new;
end;
$$;
revoke all on function private.quotes_pay_guard() from public, anon, authenticated, service_role;

create trigger quotes_writer_pay
  before update of input on public.quotes
  for each row execute function private.quotes_pay_guard();
