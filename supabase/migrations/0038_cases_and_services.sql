-- 0038: AS 이력(consult_services)과 사진 일괄 내려받기 권한(download)
-- 시공 사례 지도는 새 표가 없다. 완료한 상담과 그 사진을 RLS 범위에서 읽는다.

-- perm-keys:begin
create or replace function private.perm_keys() returns text[]
language sql immutable security definer set search_path = ''
as $$
  select array['cost', 'sign', 'end_consult', 'end_done', 'reopen', 'delete', 'delete_signed', 'crew', 'view_all', 'edit_all', 'members', 'settings', 'stats', 'finance', 'download']::text[]
$$;
-- perm-keys:end

-- AS 이력: 시공을 마친 상담에만 남긴다. 고치기는 없고 지우고 다시 쓴다.
create table public.consult_services (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  consult_id uuid not null,
  served_on date not null,
  content text not null,
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (tenant_id, id),
  unique (tenant_id, consult_id, id),
  foreign key (tenant_id, consult_id) references public.consults (tenant_id, id) on delete cascade,
  constraint consult_services_content_len check (char_length(content) between 1 and 2000 and btrim(content, E' \t\r\n') <> ''),
  constraint consult_services_day check (served_on between date '2020-01-01' and date '2100-01-01')
);
create index consult_services_consult_idx on public.consult_services (tenant_id, consult_id, served_on);

create function private.consult_services_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v public.consults%rowtype;
  v_count bigint;
begin
  select * into v from public.consults c
  where c.tenant_id = new.tenant_id and c.id = new.consult_id
  for no key update;
  -- 쓸 수 없는 호출에는 상태를 알리지 않고 RLS가 거부한다
  if found and (auth.uid() is null
      or private.consult_access(auth.uid(), new.tenant_id, v.created_by, v.assignee_id, true)) then
    if v.done_on is null or v.deleted_at is not null then
      raise exception 'invalid_state';
    end if;
    select count(*) into v_count from public.consult_services s
    where s.tenant_id = new.tenant_id and s.consult_id = new.consult_id;
    if v_count >= 100 then
      raise exception 'invalid_input';
    end if;
  end if;
  new.content := btrim(new.content, E' \t\r\n');
  return new;
end;
$$;

create trigger consult_services_guard
  before insert on public.consult_services
  for each row execute function private.consult_services_guard();

revoke all on public.consult_services from public, anon, authenticated;
grant select on public.consult_services to authenticated;
grant insert (id, consult_id, served_on, content) on public.consult_services to authenticated;
grant delete on public.consult_services to authenticated;
revoke all on function private.consult_services_guard() from public, anon, authenticated;

alter table public.consult_services enable row level security;
create policy consult_services_select on public.consult_services
  for select to authenticated
  using (tenant_id = (select private.current_tenant())
    and private.photo_consult_access(tenant_id, consult_id, false));
create policy consult_services_insert on public.consult_services
  for insert to authenticated
  with check (tenant_id = (select private.current_tenant()) and created_by = (select auth.uid())
    and private.photo_consult_access(tenant_id, consult_id, true));
create policy consult_services_delete on public.consult_services
  for delete to authenticated
  using (tenant_id = (select private.current_tenant())
    and private.photo_consult_access(tenant_id, consult_id, true));

-- AS 사진: 같은 상담의 AS에만 잇는다. AS를 지우면 사진은 상담에 남는다.
alter table public.consult_photos add column service_id uuid;
alter table public.consult_photos add constraint consult_photos_service_fk
  foreign key (tenant_id, consult_id, service_id)
  references public.consult_services (tenant_id, consult_id, id) on delete set null (service_id);
create index consult_photos_service_idx on public.consult_photos (tenant_id, consult_id, service_id)
  where service_id is not null;
grant insert (service_id) on public.consult_photos to authenticated;

-- 0022의 두 검사를 다시 정의한다. 시공을 마치고 종료한 상담도 AS 사진은 넣고 지울 수 있다.
create or replace function private.consult_photos_insert_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
  v_deleted timestamptz;
  v_created_by uuid;
  v_assignee uuid;
  v_done date;
  v_count bigint;
begin
  new.day := (now() at time zone coalesce(
    (select t.timezone from public.tenants t where t.id = new.tenant_id), 'Asia/Seoul'))::date;

  select c.status, c.deleted_at, c.created_by, c.assignee_id, c.done_on
    into v_status, v_deleted, v_created_by, v_assignee, v_done
  from public.consults c
  where c.tenant_id = new.tenant_id and c.id = new.consult_id
  for no key update;
  if not found then
    return new;  -- 상담이 없으면 외래키가 거부한다
  end if;

  if auth.uid() is null or private.consult_access(auth.uid(), new.tenant_id, v_created_by, v_assignee, true) then
    if v_deleted is not null or (v_status = 'closed' and (new.service_id is null or v_done is null)) then
      raise exception 'consult_closed';
    end if;
    select count(*) into v_count from public.consult_photos p
    where p.tenant_id = new.tenant_id and p.consult_id = new.consult_id;
    if v_count >= 100 then
      raise exception 'photo_limit';
    end if;
  end if;

  return new;
end;
$$;

create or replace function private.consult_photos_delete_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
  v_deleted timestamptz;
  v_created_by uuid;
  v_assignee uuid;
  v_done date;
begin
  select c.status, c.deleted_at, c.created_by, c.assignee_id, c.done_on
    into v_status, v_deleted, v_created_by, v_assignee, v_done
  from public.consults c
  where c.tenant_id = old.tenant_id and c.id = old.consult_id
  for no key update;

  if found and (auth.uid() is null or private.consult_access(auth.uid(), old.tenant_id, v_created_by, v_assignee, true)) then
    if v_deleted is not null or (v_status = 'closed' and (old.service_id is null or v_done is null)) then
      raise exception 'consult_closed';
    end if;
  end if;

  return old;
end;
$$;

-- 저장소 넣기도 같이 연다. 종료 상담에 AS가 아닌 사진을 넣는 것은 위 행 검사가 막는다.
create or replace function private.photo_object_access(p_name text, p_write boolean) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_parts uuid[];
begin
  v_parts := private.photo_path_parts(p_name);
  if v_parts is null then
    return false;
  end if;
  if not private.photo_consult_access(v_parts[1], v_parts[2], p_write) then
    return false;
  end if;
  return not p_write or exists (
    select 1 from public.consults c
    where c.tenant_id = v_parts[1] and c.id = v_parts[2] and (c.status <> 'closed' or c.done_on is not null)
  );
end;
$$;
