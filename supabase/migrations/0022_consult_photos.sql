-- 0022: 현장 사진 표(consult_photos)·날짜 메모 표(consult_photo_notes)와 저장소 정책(consult-photos 버킷)
-- 넣기·지우기·메모 쓰기는 RLS 직접 쓰기다. 날짜·작성자·100장 제한·종료 상담 검사는 트리거가 한다.
-- 트리거는 쓸 수 있는 호출에만 상담 상태·장수를 알린다(0020의 quotes_consult_open과 같은 방식). 권한 없는 호출은 RLS가 42501로 거부한다.
-- 저장소 정책은 경로의 상담을 본다(행이 아니라). 올리기는 행보다 먼저, 지우기는 행보다 나중에 일어나기 때문이다.

-- 사진 표: 상담 한 건의 사진. 파일 경로는 행에 저장하지 않고 {tenant}/{consult}/{id}.jpg 규칙으로 만든다.
create table public.consult_photos (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  consult_id uuid not null,
  day date not null,
  width integer not null,
  height integer not null,
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, consult_id) references public.consults (tenant_id, id),
  -- 긴 변 상한: 사진 줄이기 상한(photoImage.ts의 FULL_EDGE 2000)보다 넉넉한 4000
  constraint consult_photos_width_check check (width between 1 and 4000),
  constraint consult_photos_height_check check (height between 1 and 4000)
);
-- 장수 세기와 날짜별 마지막 사진 확인용
create index consult_photos_day_idx on public.consult_photos (tenant_id, consult_id, day);

-- 날짜 메모 표: (상담, 날짜)마다 한 개. 사진이 있는 날짜에만 만들 수 있다.
create table public.consult_photo_notes (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  consult_id uuid not null,
  day date not null,
  memo text not null,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  version integer not null default 1,
  primary key (tenant_id, consult_id, day),
  foreign key (tenant_id, consult_id) references public.consults (tenant_id, id),
  constraint consult_photo_notes_memo_len check (char_length(memo) between 1 and 500 and btrim(memo, E' \t\r\n') <> '')
);

-- 상담을 보고 쓸 수 있는가(RLS용). 상담이 있고 지워지지 않았어야 한다.
-- consults의 RLS를 거치지 않도록 정의자 함수로 상담 행을 읽는다. 사용자 id는 auth.uid()에서 얻는다.
create function private.photo_consult_access(p_tenant uuid, p_consult uuid, p_write boolean) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(exists (
    select 1 from public.consults c
    where c.tenant_id = p_tenant and c.id = p_consult and c.deleted_at is null
      and private.consult_access(auth.uid(), c.tenant_id, c.created_by, c.assignee_id, p_write)
  ), false)
$$;

-- 사진 넣기 전: 날짜는 업체 시간대의 오늘로 DB가 정한다. 쓸 수 있는 호출에만 종료 상담과 100장 제한을 알린다.
-- 상담 행은 for no key update로 잠가 장수 세기를 직렬화한다. 권한 없는 호출은 장수를 세지 않고 RLS가 42501을 낸다.
create function private.consult_photos_insert_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
  v_deleted timestamptz;
  v_created_by uuid;
  v_assignee uuid;
  v_count bigint;
begin
  new.day := (now() at time zone coalesce(
    (select t.timezone from public.tenants t where t.id = new.tenant_id), 'Asia/Seoul'))::date;

  select c.status, c.deleted_at, c.created_by, c.assignee_id
    into v_status, v_deleted, v_created_by, v_assignee
  from public.consults c
  where c.tenant_id = new.tenant_id and c.id = new.consult_id
  for no key update;
  if not found then
    return new;  -- 상담이 없으면 외래키가 거부한다
  end if;

  if auth.uid() is null or private.consult_access(auth.uid(), new.tenant_id, v_created_by, v_assignee, true) then
    if v_status = 'closed' or v_deleted is not null then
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

-- 사진 지우기 전: 쓸 수 있는 호출에만 종료 상담을 알린다.
create function private.consult_photos_delete_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_status text;
  v_deleted timestamptz;
  v_created_by uuid;
  v_assignee uuid;
begin
  select c.status, c.deleted_at, c.created_by, c.assignee_id
    into v_status, v_deleted, v_created_by, v_assignee
  from public.consults c
  where c.tenant_id = old.tenant_id and c.id = old.consult_id
  for no key update;

  if found and (auth.uid() is null or private.consult_access(auth.uid(), old.tenant_id, v_created_by, v_assignee, true)) then
    if v_status = 'closed' or v_deleted is not null then
      raise exception 'consult_closed';
    end if;
  end if;

  return old;
end;
$$;

-- 사진 지운 뒤: 그 날짜에 사진이 하나도 없으면 메모도 지운다. 상담 행을 잠근 뒤 센다.
create function private.consult_photos_after_delete() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.consults c
  where c.tenant_id = old.tenant_id and c.id = old.consult_id
  for no key update;

  if not exists (
    select 1 from public.consult_photos p
    where p.tenant_id = old.tenant_id and p.consult_id = old.consult_id and p.day = old.day
  ) then
    delete from public.consult_photo_notes n
    where n.tenant_id = old.tenant_id and n.consult_id = old.consult_id and n.day = old.day;
  end if;

  return null;
end;
$$;

-- 메모 넣기·고치기·지우기 전: 쓸 수 있는 호출에만 종료 상담을 알리고, 넣기는 사진이 있는 날짜만 허용한다.
-- 작성자는 DB가 정한다(updated_by).
create function private.consult_photo_notes_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_consult uuid;
  v_status text;
  v_deleted timestamptz;
  v_created_by uuid;
  v_assignee uuid;
begin
  if tg_op = 'DELETE' then
    v_tenant := old.tenant_id;
    v_consult := old.consult_id;
  else
    v_tenant := new.tenant_id;
    v_consult := new.consult_id;
  end if;

  select c.status, c.deleted_at, c.created_by, c.assignee_id
    into v_status, v_deleted, v_created_by, v_assignee
  from public.consults c
  where c.tenant_id = v_tenant and c.id = v_consult
  for no key update;

  if found and (auth.uid() is null or private.consult_access(auth.uid(), v_tenant, v_created_by, v_assignee, true)) then
    if v_status = 'closed' or v_deleted is not null then
      raise exception 'consult_closed';
    end if;
    if tg_op = 'INSERT' and not exists (
      select 1 from public.consult_photos p
      where p.tenant_id = new.tenant_id and p.consult_id = new.consult_id and p.day = new.day
    ) then
      raise exception 'conflict';
    end if;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;
  new.memo := btrim(new.memo, E' \t\r\n');
  new.updated_by := auth.uid();
  return new;
end;
$$;

create trigger consult_photos_insert_guard
  before insert on public.consult_photos
  for each row execute function private.consult_photos_insert_guard();

create trigger consult_photos_delete_guard
  before delete on public.consult_photos
  for each row execute function private.consult_photos_delete_guard();

create trigger consult_photos_after_delete
  after delete on public.consult_photos
  for each row execute function private.consult_photos_after_delete();

create trigger consult_photo_notes_guard
  before insert or update or delete on public.consult_photo_notes
  for each row execute function private.consult_photo_notes_guard();

-- 메모 버전과 수정 시각: 0014의 함수를 그대로 쓴다
create trigger consult_photo_notes_bump_version
  before update on public.consult_photo_notes
  for each row execute function private.bump_version();

-- 표 권한: 쓰기 열만 연다. 날짜·작성자·버전·수정자는 DB가 정한다.
revoke all on public.consult_photos, public.consult_photo_notes from public, anon, authenticated;
grant select on public.consult_photos to authenticated;
grant insert (id, consult_id, width, height) on public.consult_photos to authenticated;
grant delete on public.consult_photos to authenticated;

grant select on public.consult_photo_notes to authenticated;
grant insert (consult_id, day, memo), update (memo) on public.consult_photo_notes to authenticated;
grant delete on public.consult_photo_notes to authenticated;

-- RLS: 같은 업체, 상담이 있고 지워지지 않았고, 상담 보기(또는 쓰기) 범위일 때만.
-- 상태(closed)는 표 정책에 넣지 않는다. 넣으면 지우기가 조용히 0행이 된다(트리거가 consult_closed를 낸다).
alter table public.consult_photos enable row level security;

create policy consult_photos_select on public.consult_photos
  for select to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and private.photo_consult_access(tenant_id, consult_id, false)
  );

create policy consult_photos_insert on public.consult_photos
  for insert to authenticated
  with check (
    tenant_id = (select private.current_tenant())
    and created_by = (select auth.uid())
    and private.photo_consult_access(tenant_id, consult_id, true)
  );

create policy consult_photos_delete on public.consult_photos
  for delete to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and private.photo_consult_access(tenant_id, consult_id, true)
  );

alter table public.consult_photo_notes enable row level security;

create policy consult_photo_notes_select on public.consult_photo_notes
  for select to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and private.photo_consult_access(tenant_id, consult_id, false)
  );

create policy consult_photo_notes_insert on public.consult_photo_notes
  for insert to authenticated
  with check (
    tenant_id = (select private.current_tenant())
    and private.photo_consult_access(tenant_id, consult_id, true)
  );

create policy consult_photo_notes_update on public.consult_photo_notes
  for update to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and private.photo_consult_access(tenant_id, consult_id, true)
  )
  with check (
    tenant_id = (select private.current_tenant())
    and private.photo_consult_access(tenant_id, consult_id, true)
  );

create policy consult_photo_notes_delete on public.consult_photo_notes
  for delete to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and private.photo_consult_access(tenant_id, consult_id, true)
  );

-- 저장소 경로 판정: {tenant}/{consult}/{photo}.jpg 또는 .thumb.jpg 만 uuid 세 개로 풀린다. 그 밖의 이름은 null.
-- 정규식으로 먼저 확인한 뒤에만 uuid로 바꾼다(잘못된 이름은 캐스트 오류 없이 거짓이 된다).
create function private.photo_path_parts(p_name text) returns uuid[]
language plpgsql immutable set search_path = ''
as $$
declare
  v_m text[];
begin
  v_m := regexp_match(p_name,
    '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\.thumb)?\.jpg$');
  if v_m is null then
    return null;
  end if;
  return array[v_m[1]::uuid, v_m[2]::uuid, v_m[3]::uuid];
end;
$$;

-- 저장소 읽기·넣기 판정: 경로의 상담을 본다. 넣기는 상담이 종료되지 않았을 때만(상태는 트리거가 아니라 여기서 본다).
create function private.photo_object_access(p_name text, p_write boolean) returns boolean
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
    where c.tenant_id = v_parts[1] and c.id = v_parts[2] and c.status <> 'closed'
  );
end;
$$;

-- 저장소 넣기 상한: 상담 폴더({tenant}/{consult}/)에 파일이 400개 미만일 때만 새 파일을 넣는다(사진 100장 x 2파일 x 여유 2).
-- 행 없는 파일이 무한정 쌓이는 것을 막는다. 세기는 정의자 권한으로 하므로 호출자의 보기 범위와 무관하다.
create function private.photo_folder_has_room(p_name text) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_parts uuid[];
  v_lo text;
  v_hi text;
begin
  v_parts := private.photo_path_parts(p_name);
  if v_parts is null then
    return false;
  end if;
  -- 상담 폴더 이름은 [업체/상담/, 업체/상담0) 범위다('/'의 다음 글자는 '0'). 범위는 C 정렬로 잰다.
  -- 인덱스 idx_objects_bucket_id_name(bucket_id, name COLLATE "C")를 쓰려면 같은 정렬이어야 한다.
  v_lo := v_parts[1]::text || '/' || v_parts[2]::text || '/';
  v_hi := v_parts[1]::text || '/' || v_parts[2]::text || '0';
  return (
    select count(*) from storage.objects o
    where o.bucket_id = 'consult-photos'
      and o.name COLLATE "C" >= v_lo COLLATE "C"
      and o.name COLLATE "C" < v_hi COLLATE "C"
  ) < 400;
end;
$$;
-- 저장소 지우기 판정: 그 사진의 행이 없어야 하고(지우기는 행 → 파일 순서), 그다음 쓸 수 있는 사람이거나 올린 본인이어야 한다.
-- 행이 있는 동안 파일을 지울 수 있으면 같은 경로에 다른 그림을 올려 날짜·작성자를 둔 채 사진을 바꿀 수 있다.
-- 행 없음은 경로의 (업체, 상담, 사진 id)로 정의자 권한에서 본다. 상담을 못 보게 된 호출자도 행을 없는 것으로 만들 수 없다.
create function private.photo_object_deletable(p_name text, p_owner text) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_parts uuid[];
begin
  v_parts := private.photo_path_parts(p_name);
  if v_parts is null then
    return false;
  end if;
  if exists (
    select 1 from public.consult_photos p
    where p.tenant_id = v_parts[1] and p.consult_id = v_parts[2] and p.id = v_parts[3]
  ) then
    return false;
  end if;
  return private.photo_object_access(p_name, true)
    or (auth.uid() is not null and p_owner = auth.uid()::text);
end;
$$;

-- 버킷: 비공개, 파일당 5MB, JPEG만
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('consult-photos', 'consult-photos', false, 5242880, array['image/jpeg'])
on conflict (id) do update set public = false, file_size_limit = 5242880, allowed_mime_types = array['image/jpeg'];

-- 저장소 정책: 읽기·넣기·지우기만 있다. 고치기 정책은 없다(덮어쓰기 불가).
create policy consult_photos_objects_select on storage.objects
  for select to authenticated
  using (bucket_id = 'consult-photos' and private.photo_object_access(name, false));

create policy consult_photos_objects_insert on storage.objects
  for insert to authenticated
  with check (bucket_id = 'consult-photos' and private.photo_object_access(name, true) and private.photo_folder_has_room(name));

create policy consult_photos_objects_delete on storage.objects
  for delete to authenticated
  using (bucket_id = 'consult-photos' and private.photo_object_deletable(name, owner_id));

-- 함수 권한: RLS·저장소 정책이 호출자 권한으로 부르는 판정 함수만 authenticated에 연다.
-- 경로 해석과 트리거 함수는 아무 API 역할에도 열지 않는다.
revoke all on function private.photo_consult_access(uuid, uuid, boolean), private.photo_object_access(text, boolean),
  private.photo_object_deletable(text, text), private.photo_path_parts(text), private.photo_folder_has_room(text),
  private.consult_photos_insert_guard(), private.consult_photos_delete_guard(), private.consult_photos_after_delete(),
  private.consult_photo_notes_guard()
  from public, anon, authenticated;
grant execute on function private.photo_consult_access(uuid, uuid, boolean), private.photo_object_access(text, boolean),
  private.photo_object_deletable(text, text), private.photo_folder_has_room(text)
  to authenticated;
