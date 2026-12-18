-- 0023: 문 합성 표(consult_composites)와 조회 함수(composite_catalog)
-- 행 하나는 "사진 위에 올린 견적의 문 하나"다. 넣기·고치기·지우기는 RLS 직접 쓰기다.
-- 상담 상태·사진·견적의 같은 상담 여부·사진 장수 상한(30행)은 트리거가 한다(0022와 같은 방식).
-- 사진이나 견적이 지워지면 배치도 함께 지워진다(연쇄 삭제). 연쇄 삭제는 상위 행의 검사를 이미 거쳤으므로 통과한다.
-- 조회 함수는 이름과 모양만 돌려준다. 가격·원가는 어느 경로로도 나가지 않는다.

-- 점 하나: [x, y], 두 값 모두 0~1 (CHECK가 호출자 권한으로 돌므로 authenticated에 연다)
create function private.valid_unit_point(p jsonb) returns boolean
language sql immutable set search_path = ''
as $$
  select case
    when jsonb_typeof(p) is distinct from 'array' then false
    when jsonb_array_length(p) <> 2 then false
    when jsonb_typeof(p -> 0) is distinct from 'number' or jsonb_typeof(p -> 1) is distinct from 'number' then false
    else (p ->> 0)::numeric between 0 and 1 and (p ->> 1)::numeric between 0 and 1
  end
$$;

-- 모서리: 점 네 개(왼위, 오른위, 오른아래, 왼아래)
create function private.valid_composite_corners(p jsonb) returns boolean
language sql immutable set search_path = ''
as $$
  select case
    when jsonb_typeof(p) is distinct from 'array' then false
    when jsonb_array_length(p) <> 4 then false
    else not exists (
      select 1 from jsonb_array_elements(p) e(v)
      where not private.valid_unit_point(e.v)
    )
  end
$$;

-- 문 모양(look): 키가 정확히 template, frame, glass, bars, handle이고 값은 §5.1의 목록 안에 있어야 한다.
-- template은 세 값 중 하나(그림 없는 상품은 저장하지 않는다). frame은 #RRGGBB.
create function private.valid_composite_look(p jsonb) returns boolean
language sql immutable set search_path = ''
as $$
  select case
    when jsonb_typeof(p) is distinct from 'object' then false
    when (select array_agg(x.kname order by x.kname) from jsonb_object_keys(p) as x(kname))
         is distinct from array['bars', 'frame', 'glass', 'handle', 'template'] then false
    else jsonb_typeof(p -> 'template') = 'string' and (p ->> 'template') in ('triple', 'single_slide', 'swing')
      and jsonb_typeof(p -> 'frame') = 'string' and (p ->> 'frame') ~ '^#[0-9A-Fa-f]{6}$'
      and jsonb_typeof(p -> 'glass') = 'string' and (p ->> 'glass') in ('clear', 'frosted', 'bronze', 'gray')
      and jsonb_typeof(p -> 'bars') = 'string' and (p ->> 'bars') in ('none', 'vertical', 'grid')
      and jsonb_typeof(p -> 'handle') = 'string' and (p ->> 'handle') in ('bar', 'knob', 'recessed')
  end
$$;

-- 옵션의 look(attrs->'look'): 키가 하나이고 그 값이 유효할 때만 내보낸다. 그 밖은 null.
-- 다른 키는 옵션 attrs에 그대로 남고, 조회 결과에는 들어가지 않는다.
create function private.composite_option_look(p jsonb) returns jsonb
language sql immutable set search_path = ''
as $$
  select case
    when jsonb_typeof(p) is distinct from 'object' then null
    when (select count(*) from jsonb_object_keys(p) as x(kname)) <> 1 then null
    else case (select x.kname from jsonb_object_keys(p) as x(kname))
      when 'frame' then
        case when jsonb_typeof(p -> 'frame') = 'string' and (p ->> 'frame') ~ '^#[0-9A-Fa-f]{6}$'
          then jsonb_build_object('frame', p ->> 'frame') end
      when 'glass' then
        case when jsonb_typeof(p -> 'glass') = 'string' and (p ->> 'glass') in ('clear', 'frosted', 'bronze', 'gray')
          then jsonb_build_object('glass', p ->> 'glass') end
      when 'bars' then
        case when jsonb_typeof(p -> 'bars') = 'string' and (p ->> 'bars') in ('none', 'vertical', 'grid')
          then jsonb_build_object('bars', p ->> 'bars') end
      when 'handle' then
        case when jsonb_typeof(p -> 'handle') = 'string' and (p ->> 'handle') in ('bar', 'knob', 'recessed')
          then jsonb_build_object('handle', p ->> 'handle') end
      else null
    end
  end
$$;

-- 표: 사진 위의 문 한 개. 사진·견적 참조는 연쇄 삭제, consult_id는 트리거가 사진의 상담으로 정한다.
create table public.consult_composites (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  photo_id uuid not null,
  quote_id uuid not null,
  consult_id uuid not null,
  door_no integer not null,
  door_label text not null,
  product_id uuid not null,
  corners jsonb not null,
  handle_at jsonb,
  look jsonb not null,
  updated_by uuid default auth.uid(),
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  primary key (tenant_id, id),
  foreign key (tenant_id, photo_id) references public.consult_photos (tenant_id, id) on delete cascade,
  foreign key (tenant_id, quote_id) references public.quotes (tenant_id, id) on delete cascade,
  constraint consult_composites_door_no_range check (door_no between 0 and 29),
  constraint consult_composites_door_label_len check (char_length(door_label) between 1 and 40),
  constraint consult_composites_corners_check check (private.valid_composite_corners(corners)),
  constraint consult_composites_handle_at_check check (handle_at is null or private.valid_unit_point(handle_at)),
  constraint consult_composites_look_check check (private.valid_composite_look(look))
);
-- 사진·견적 조합별 행 수 세기와 사진 연쇄 삭제용
create index consult_composites_pair_idx on public.consult_composites (tenant_id, photo_id, quote_id);
-- 견적 연쇄 삭제용
create index consult_composites_quote_idx on public.consult_composites (tenant_id, quote_id);

-- 넣기·고치기·지우기 전: 사진과 견적이 같은 상담에 있는지 보고, 쓸 수 있는 호출에만 상담 상태와 30행 상한을 알린다.
-- 지우기에서 사진이나 견적이 이미 없으면 연쇄 삭제이므로 검사 없이 지운다.
create function private.consult_composites_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_consult uuid;
  v_status text;
  v_deleted timestamptz;
  v_created_by uuid;
  v_assignee uuid;
  v_quote_consult uuid;
  v_count bigint;
begin
  if tg_op = 'INSERT' then
    v_tenant := new.tenant_id;
    select p.consult_id into v_consult
    from public.consult_photos p
    where p.tenant_id = new.tenant_id and p.id = new.photo_id;
    if not found then
      raise exception 'not_found';
    end if;
    select q.consult_id into v_quote_consult
    from public.quotes q
    where q.tenant_id = new.tenant_id and q.id = new.quote_id;
    if not found or v_quote_consult <> v_consult then
      raise exception 'not_found';
    end if;
    -- 상담은 사진의 것이다. consult_id 열은 고객이 넣을 수 없고 여기서 정한다.
    new.consult_id := v_consult;
  elsif tg_op = 'DELETE' then
    v_tenant := old.tenant_id;
    -- 연쇄 삭제: 사진이나 견적이 이미 없으면 상위 행의 검사가 끝난 뒤다
    if not exists (select 1 from public.consult_photos p where p.tenant_id = old.tenant_id and p.id = old.photo_id)
       or not exists (select 1 from public.quotes q where q.tenant_id = old.tenant_id and q.id = old.quote_id) then
      return old;
    end if;
    v_consult := old.consult_id;
  else
    v_tenant := new.tenant_id;
    v_consult := old.consult_id;
  end if;

  -- 상담 행을 잠가 같은 사진·견적 조합의 행 수 세기를 직렬화한다
  select c.status, c.deleted_at, c.created_by, c.assignee_id
    into v_status, v_deleted, v_created_by, v_assignee
  from public.consults c
  where c.tenant_id = v_tenant and c.id = v_consult
  for no key update;

  if found and (auth.uid() is null or private.consult_access(auth.uid(), v_tenant, v_created_by, v_assignee, true)) then
    if v_status = 'closed' or v_deleted is not null then
      raise exception 'consult_closed';
    end if;
    if tg_op = 'INSERT' then
      select count(*) into v_count from public.consult_composites k
      where k.tenant_id = new.tenant_id and k.photo_id = new.photo_id and k.quote_id = new.quote_id;
      if v_count >= 30 then
        raise exception 'composite_limit';
      end if;
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  -- 마지막으로 고친 사람은 DB가 정한다
  new.updated_by := auth.uid();
  return new;
end;
$$;

create trigger consult_composites_guard
  before insert or update or delete on public.consult_composites
  for each row execute function private.consult_composites_guard();

-- 버전과 수정 시각: 0014의 함수를 그대로 쓴다
create trigger consult_composites_bump_version
  before update on public.consult_composites
  for each row execute function private.bump_version();

-- 표 권한: 쓰기 열만 연다. consult_id·version·수정자는 DB가 정한다.
revoke all on public.consult_composites from public, anon, authenticated;
grant select, delete on public.consult_composites to authenticated;
grant insert (id, photo_id, quote_id, door_no, door_label, product_id, corners, handle_at, look) on public.consult_composites to authenticated;
grant update (door_no, door_label, product_id, corners, handle_at, look) on public.consult_composites to authenticated;

-- RLS: 읽기는 상담 보기, 넣기·고치기·지우기는 상담 쓰기 범위일 때만(사진 표와 같은 판정).
-- 상태(closed)는 정책에 넣지 않는다. 넣으면 지우기가 조용히 0행이 된다(트리거가 consult_closed를 낸다).
alter table public.consult_composites enable row level security;

create policy consult_composites_select on public.consult_composites
  for select to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and private.photo_consult_access(tenant_id, consult_id, false)
  );

create policy consult_composites_insert on public.consult_composites
  for insert to authenticated
  with check (
    tenant_id = (select private.current_tenant())
    and private.photo_consult_access(tenant_id, consult_id, true)
  );

create policy consult_composites_update on public.consult_composites
  for update to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and private.photo_consult_access(tenant_id, consult_id, true)
  )
  with check (
    tenant_id = (select private.current_tenant())
    and private.photo_consult_access(tenant_id, consult_id, true)
  );

create policy consult_composites_delete on public.consult_composites
  for delete to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and private.photo_consult_access(tenant_id, consult_id, true)
  );

-- 조회 함수: 현재 업체의 상품 이름·모양·연결만 돌려준다. 가격·원가 열은 읽지 않는다.
-- 구성원이 아니거나 업체가 없거나 중지면 빈 배열들을 돌려준다. 숨긴 것도 담는다(이미 만든 견적의 문을 그려야 한다).
create function public.composite_catalog() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  v_status text;
begin
  select t.status into v_status from public.tenants t where t.id = v_tenant;
  if v_status is null or v_status = 'suspended' then
    return jsonb_build_object('products', '[]'::jsonb, 'groups', '[]'::jsonb, 'options', '[]'::jsonb);
  end if;

  return jsonb_build_object(
    'products', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id,
        'name', p.name,
        'template', p.template_key,
        'hidden', p.hidden,
        'groupIds', coalesce((
          select jsonb_agg(g.id order by g.sort_order, g.id)
          from public.product_option_groups pg
          join public.option_groups g on g.tenant_id = pg.tenant_id and g.id = pg.group_id
          where pg.tenant_id = p.tenant_id and pg.product_id = p.id
        ), '[]'::jsonb),
        'disabledOptionIds', coalesce((
          select jsonb_agg(o.id order by o.sort_order, o.id)
          from public.product_disabled_options d
          join public.options o on o.tenant_id = d.tenant_id and o.id = d.option_id
          where d.tenant_id = p.tenant_id and d.product_id = p.id
        ), '[]'::jsonb)
      ) order by p.sort_order, p.id)
      from public.products p
      where p.tenant_id = v_tenant
    ), '[]'::jsonb),
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', g.id,
        'name', g.name,
        'select', g.select_mode,
        'sort', g.sort_order,
        'hidden', g.hidden
      ) order by g.sort_order, g.id)
      from public.option_groups g
      where g.tenant_id = v_tenant
    ), '[]'::jsonb),
    'options', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id,
        'groupId', o.group_id,
        'name', o.name,
        'look', private.composite_option_look(o.attrs -> 'look'),
        'sort', o.sort_order,
        'hidden', o.hidden
      ) order by g.sort_order, g.id, o.sort_order, o.id)
      from public.options o
      join public.option_groups g on g.tenant_id = o.tenant_id and g.id = o.group_id
      where o.tenant_id = v_tenant
    ), '[]'::jsonb)
  );
end;
$$;

-- 함수 권한: CHECK가 호출자 권한으로 부르는 검사 함수만 authenticated에 연다.
-- 트리거 함수와 look 정리 함수는 아무 API 역할에도 열지 않는다. 조회 함수는 로그인한 사용자만.
revoke all on function private.consult_composites_guard(), private.composite_option_look(jsonb)
  from public, anon, authenticated;
revoke all on function private.valid_unit_point(jsonb), private.valid_composite_corners(jsonb), private.valid_composite_look(jsonb)
  from public, anon;
grant execute on function private.valid_unit_point(jsonb), private.valid_composite_corners(jsonb), private.valid_composite_look(jsonb)
  to authenticated;
revoke all on function public.composite_catalog() from public, anon;
grant execute on function public.composite_catalog() to authenticated;
