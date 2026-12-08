-- 0019: p2a-2 최종 리뷰 수정
-- C1: 원가 권한 없는 구성원에게 가격표 원가 추정 비율(settings.costEstimatePct)도 0으로 준다.
-- I1: 견적안 트리거가 상담 쓰기 범위 밖의 사용자에게 상담 상태를 알려주지 않는다(RLS가 42501로 거부).
-- I2: service_role은 상담·견적안·원가·업체 정보 표에 직접 쓰지 못한다(읽기만). 쓰기는 정의자 함수로만.

-- C1: 원가 제거 시 추정 비율도 0으로 바꾼다. 키는 남겨 엔진 스키마가 유효하도록 한다.
-- 두 읽기 함수(price_list_current, price_list_version_for_quote)가 원가 권한 없는 호출에서만 부른다.
create or replace function private.strip_doc_cost(p_doc jsonb) returns jsonb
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
  -- 추정 원가 비율은 모든 항목의 추정 원가를 역산하게 하므로 원가 없는 호출에는 0을 준다
  if jsonb_typeof(p_doc -> 'settings') = 'object' then
    p_doc := jsonb_set(p_doc, '{settings,costEstimatePct}', '0'::jsonb);
  end if;
  return p_doc;
end;
$$;

-- I1: 쓸 수 없는 사용자(상담이 안 보이거나 업체 밖)에게는 상담 상태를 알리지 않는다.
-- 그 경우 그냥 넘기고 RLS WITH CHECK(또는 USING)가 거부한다. 쓸 수 있는 사용자와 서버 경로는 그대로 검사한다.
-- 지워진 상담은 my_consult_writable이 거짓이라 쓰면 안 되지만, 0015 시험(작성자는 consult_closed를 본다)을 지키려고
-- 삭제 표시는 뺀 쓰기 권한 검사를 쓴다. 지운 상담은 RLS상 아무도 보지 못하므로 비구성원에게는 여전히 42501이다.
create or replace function private.quotes_consult_open() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
  v_deleted timestamptz;
begin
  if auth.uid() is not null and not exists (
    select 1 from public.consults c
    where c.tenant_id = new.tenant_id and c.id = new.consult_id
      and private.consult_access(auth.uid(), c.tenant_id, c.created_by, c.assignee_id, true)
  ) then
    return new;
  end if;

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

-- I2: 서버 키의 직접 쓰기 권한을 거둔다(읽기는 Edge Function이 쓰므로 남긴다).
-- 상담 상태·삭제·서명 연결과 견적안 상태는 RPC(0017, 0018)와 트리거만 바꾼다.
revoke all on public.consults, public.quotes, public.quote_costs, public.tenant_profiles from service_role;
grant select on public.consults, public.quotes, public.quote_costs, public.tenant_profiles to service_role;
