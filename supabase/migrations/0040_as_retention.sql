-- 0040: 보존 기간이 지난 상담에는 AS를 받지 않고, AS도 마지막 활동으로 센다.
-- 서명한 지 5년이 지난 상담은 다음 파기에서 지워지므로, 거기에 적은 AS와 AS 사진은 저장한 직후 사라졌다(0035·0038).
-- 안내문의 보존 기간('서명일부터 5년')은 그대로다.

create function private.retention_closed(p_tenant uuid, p_consult uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(max(g.signed_at) < now() - interval '5 years', false)
  from public.quotes q
  join public.quote_signatures g on g.tenant_id = q.tenant_id and g.quote_id = q.id
  where q.tenant_id = p_tenant and q.consult_id = p_consult
$$;

revoke all on function private.retention_closed(uuid, uuid) from public, anon, authenticated, service_role;

create function private.as_retention_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- 로그인 없이 넣는 행(백업 복원)은 보지 않는다. 쓸 수 없는 호출에는 상태를 알리지 않고 RLS가 거부한다.
  if auth.uid() is not null and private.photo_consult_access(new.tenant_id, new.consult_id, true)
    and private.retention_closed(new.tenant_id, new.consult_id)
  then
    raise exception 'retention_expired';
  end if;
  return new;
end;
$$;

revoke all on function private.as_retention_guard() from public, anon, authenticated, service_role;

create trigger consult_services_retention
  before insert on public.consult_services
  for each row execute function private.as_retention_guard();
create trigger consult_photos_retention
  before insert on public.consult_photos
  for each row when (new.service_id is not null)
  execute function private.as_retention_guard();

-- 화면이 AS 사진을 올리기 전에 묻는다(올린 뒤에야 거절되면 파일이 남을 수 있다). 쓸 수 없는 호출에는 false
create function public.consult_retention_closed(p_consult uuid) returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.consults c
    where c.id = p_consult and private.photo_consult_access(c.tenant_id, c.id, true) and private.retention_closed(c.tenant_id, c.id))
$$;

revoke all on function public.consult_retention_closed(uuid) from public, anon;
grant execute on function public.consult_retention_closed(uuid) to authenticated;

-- 0035와 같고 AS를 마지막 활동에 더했다
create or replace function private.retention_due()
returns table (tenant_id uuid, consult_id uuid, signed boolean)
language sql stable set search_path = ''
as $$
  select c.tenant_id, c.id, s.signed_at is not null
  from public.consults c
  left join lateral (
    select max(g.signed_at) as signed_at
    from public.quotes q
    join public.quote_signatures g on g.tenant_id = q.tenant_id and g.quote_id = q.id
    where q.tenant_id = c.tenant_id and q.consult_id = c.id
  ) s on true
  where case
    when s.signed_at is not null then s.signed_at < now() - interval '5 years'
    -- 견적·사진·일정만 바뀌면 상담 행은 그대로라 함께 본다
    else greatest(
      c.updated_at,
      (select max(q.updated_at) from public.quotes q where q.tenant_id = c.tenant_id and q.consult_id = c.id),
      (select max(p.created_at) from public.consult_photos p where p.tenant_id = c.tenant_id and p.consult_id = c.id),
      (select max(n.updated_at) from public.consult_photo_notes n where n.tenant_id = c.tenant_id and n.consult_id = c.id),
      (select max(k.updated_at) from public.consult_composites k where k.tenant_id = c.tenant_id and k.consult_id = c.id),
      (select max(h.updated_at) from private.schedules h where h.tenant_id = c.tenant_id and h.consult_id = c.id),
      (select max(v.created_at) from public.consult_services v where v.tenant_id = c.tenant_id and v.consult_id = c.id)
    ) < now() - interval '1 year'
  end
$$;
