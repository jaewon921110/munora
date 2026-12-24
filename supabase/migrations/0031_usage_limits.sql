-- 0031: 상담·견적안·사진 파일 상한
-- 상담: 1인 24시간 100건, 업체 24시간 1,000건. 견적안: 상담당 50건, 1인 24시간 300건.
-- 사진 파일: 1인 24시간 1,000개, 업체 총 700MB(Supabase Free 저장 공간 1GB 기준, 업체를 더 받거나 요금제를 바꾸기 전에 다시 정한다).
-- 상담·견적안은 로그인 사용자의 넣기만 제한하고, 저장 상한은 누가 써도 적용한다.
-- 권한 없는 호출에는 상한을 알리지 않고 RLS가 42501로 거부한다. 지금 남아 있는 행·파일만 센다.
-- 상담 삭제는 표시만 하므로 그 상담의 사진은 저장 상한에 계속 포함된다.
-- 넣기 전에 업체별 advisory 잠금을 잡아 센 값과 넣기가 어긋나지 않게 한다.

create function private.consults_limit_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null
     or private.my_consult_access(new.tenant_id, new.created_by, new.assignee_id, true) is not true then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('consults_limit:' || new.tenant_id::text, 0));
  -- 지운 상담도 행이 남으므로 함께 센다
  if (select count(*) >= 1000 or count(*) filter (where c.created_by = auth.uid()) >= 100
      from public.consults c
      where c.tenant_id = new.tenant_id and c.created_at > now() - interval '24 hours') then
    raise exception 'consult_limit';
  end if;
  return new;
end;
$$;

create trigger consults_limit_guard
  before insert on public.consults
  for each row execute function private.consults_limit_guard();

create index quotes_creator_idx on public.quotes (tenant_id, created_by, created_at);

create function private.quotes_limit_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null or private.my_consult_writable(new.tenant_id, new.consult_id) is not true then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('quotes_limit:' || new.tenant_id::text, 0));
  if (select count(*) from public.quotes q
      where q.tenant_id = new.tenant_id and q.consult_id = new.consult_id) >= 50
     or (select count(*) from public.quotes q
         where q.tenant_id = new.tenant_id and q.created_by = auth.uid()
           and q.created_at > now() - interval '24 hours') >= 300 then
    raise exception 'quote_limit';
  end if;
  return new;
end;
$$;

-- 이름 순서상 quotes_consult_open 뒤(종료 상담 오류가 먼저), quotes_number 앞에 돈다
create trigger quotes_limit_guard
  before insert on public.quotes
  for each row execute function private.quotes_limit_guard();

-- 저장소 상한은 파일 행을 쓸 때 검사한다.
create function private.consult_photos_storage_limit() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_parts uuid[] := private.photo_path_parts(new.name);
  v_lo text;
  v_hi text;
  v_bytes bigint;
  v_mine bigint;
  v_size bigint := coalesce((new.metadata ->> 'size')::bigint, 0);  -- 올리기 전 검사에는 크기가 없다
begin
  if v_parts is null
     or (auth.uid() is not null and private.photo_object_access(new.name, true) is not true) then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('photo_storage:' || v_parts[1]::text, 0));
  -- 업체 폴더는 [업체/, 업체0) 범위다(0022의 photo_folder_has_room과 같은 방식).
  -- 같은 이름은 빼고 센다: 다시 올리기는 상한이 아니라 중복(409)으로, 덮어쓰기는 새 크기로 판정한다.
  v_lo := v_parts[1]::text || '/';
  v_hi := v_parts[1]::text || '0';
  select coalesce(sum((o.metadata ->> 'size')::bigint), 0),
         count(*) filter (where o.owner_id = new.owner_id and o.created_at > now() - interval '24 hours')
    into v_bytes, v_mine
  from storage.objects o
  where o.bucket_id = 'consult-photos'
    and o.name COLLATE "C" >= v_lo COLLATE "C"
    and o.name COLLATE "C" < v_hi COLLATE "C"
    and o.name <> new.name;

  -- 734003200 = 700MB
  if v_bytes >= 734003200 or v_bytes + v_size > 734003200 or v_mine >= 1000 then
    raise exception using errcode = '42501', message = 'photo_storage_limit';
  end if;
  return new;
end;
$$;

create trigger consult_photos_storage_limit
  before insert on storage.objects
  for each row when (new.bucket_id = 'consult-photos')
  execute function private.consult_photos_storage_limit();

revoke all on function private.consults_limit_guard(), private.quotes_limit_guard(), private.consult_photos_storage_limit()
  from public, anon, authenticated, service_role;
