-- 0025: 실측·시공 일정
-- 표는 private에 두고 API 역할에는 열지 않는다. 읽기와 쓰기는 아래 public 함수로만 하고, 함수가 업체·행·열을 거른다.
-- 배정은 상담 접근(consult_access)을 넓히지 않는다. 일정 함수는 금액·원가·상담 메모를 돌려주지 않는다.
-- 오류 코드는 P0001 + 짧은 영문 코드.

create table private.schedules (
  tenant_id uuid not null references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  consult_id uuid not null,
  kind text not null,
  -- 업체 달력의 날짜·시각 그대로(timestamp로 바꾸지 않는다)
  on_date date not null,
  at_time time,
  memo text not null default '',
  done_at timestamptz,
  cancelled_at timestamptz,
  created_by uuid not null default auth.uid(),
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, id),
  foreign key (tenant_id, consult_id) references public.consults (tenant_id, id),
  constraint schedules_kind_check check (kind in ('measure', 'install')),
  constraint schedules_memo_len check (char_length(memo) <= 500),
  constraint schedules_done_or_cancelled check (done_at is null or cancelled_at is null)
);
create index schedules_date_idx on private.schedules (tenant_id, on_date);
create index schedules_consult_idx on private.schedules (tenant_id, consult_id);

create table private.schedule_crew (
  tenant_id uuid not null,
  schedule_id uuid not null,
  user_id uuid not null,
  primary key (tenant_id, schedule_id, user_id),
  foreign key (tenant_id, schedule_id) references private.schedules (tenant_id, id) on delete cascade,
  -- 구성원을 지우면 배정만 사라진다
  foreign key (tenant_id, user_id) references public.memberships (tenant_id, user_id) on delete cascade
);
create index schedule_crew_user_idx on private.schedule_crew (tenant_id, user_id);

create trigger schedules_bump_version
  before update on private.schedules
  for each row execute function private.bump_version();

alter table private.schedules enable row level security;
alter table private.schedule_crew enable row level security;
revoke all on private.schedules, private.schedule_crew from public, anon, authenticated, service_role;

-- 목록: 상담을 볼 수 있거나 그 일정에 배정된 사람에게만. 종료·삭제된 상담의 일정은 뺀다.
-- p_from·p_to가 null이면 그쪽 끝이 없다. p_overdue_before가 있으면 그 전의 끝내지 않은 일정도 넣는다.
create function public.schedule_list(p_from date, p_to date, p_consult uuid, p_overdue_before date) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := private.current_tenant();
  v_today date;
  v_active boolean;
  v_crew_perm boolean;
  v_done_perm boolean;
begin
  if v_tenant is null then
    return '[]'::jsonb;
  end if;
  select (now() at time zone t.timezone)::date, t.status <> 'suspended' into v_today, v_active
  from public.tenants t where t.id = v_tenant;
  v_crew_perm := private.has_perm('crew');
  v_done_perm := private.has_perm('end_done');

  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', s.id,
        'consultId', s.consult_id,
        'kind', s.kind,
        'onDate', s.on_date,
        'atTime', to_char(s.at_time, 'HH24:MI'),
        'memo', s.memo,
        'doneAt', s.done_at,
        'cancelledAt', s.cancelled_at,
        'version', s.version,
        'customerName', c.customer_name,
        'customerPhone', c.customer_phone,
        'siteAddress', c.site_address,
        'consultStatus', c.status,
        'crew', coalesce((
          select jsonb_agg(jsonb_build_object('userId', sc.user_id, 'name', coalesce(btrim(p.display_name), ''))
                           order by p.display_name, sc.user_id)
          from private.schedule_crew sc
          left join public.profiles p on p.id = sc.user_id
          where sc.tenant_id = s.tenant_id and sc.schedule_id = s.id), '[]'::jsonb),
        -- 서명한 견적의 문. 금액·옵션은 넣지 않는다.
        'doors', coalesce((
          select jsonb_agg(jsonb_build_object(
              'label', coalesce(d.door ->> 'label', ''),
              'product', coalesce((
                select pr.value ->> 'name' from jsonb_array_elements(v.doc -> 'products') pr
                where pr.value ->> 'id' = d.door ->> 'productId' limit 1), ''),
              'widthMm', d.door -> 'context' -> 'widthMm',
              'heightMm', d.door -> 'context' -> 'heightMm',
              'qty', d.door -> 'context' -> 'qty') order by d.n)
          from public.quotes q
          join public.price_list_versions v on v.tenant_id = q.tenant_id and v.id = q.price_list_version_id
          cross join lateral jsonb_array_elements(q.input -> 'doors') with ordinality d(door, n)
          where q.tenant_id = c.tenant_id and q.id = c.signed_quote_id), '[]'::jsonb),
        'otherInstalls', (
          select count(*) from private.schedules o
          where o.tenant_id = s.tenant_id and o.consult_id = s.consult_id and o.id <> s.id
            and o.kind = 'install' and o.done_at is null and o.cancelled_at is null),
        'canEdit', a.writable and a.live,
        'canAssign', a.writable and a.live and v_crew_perm,
        -- 서버가 지금 받아 줄 때만 참(schedule_done과 같은 조건)
        'canDone', a.live and v_active and (a.writable or a.assigned) and (
          s.kind = 'measure'
          or (v_done_perm and c.status in ('signed', 'done') and s.on_date <= v_today)),
        'canUndo', s.done_at is not null and v_active and (a.writable or a.assigned)
          and (s.kind = 'measure' or v_done_perm)
      ) order by s.on_date, s.at_time nulls last, s.created_at, s.id)
    from private.schedules s
    join public.consults c on c.tenant_id = s.tenant_id and c.id = s.consult_id
    cross join lateral (
      select
        private.consult_access(v_uid, c.tenant_id, c.created_by, c.assignee_id, false) as readable,
        private.consult_access(v_uid, c.tenant_id, c.created_by, c.assignee_id, true) as writable,
        exists (select 1 from private.schedule_crew me
                where me.tenant_id = s.tenant_id and me.schedule_id = s.id and me.user_id = v_uid) as assigned,
        s.done_at is null and s.cancelled_at is null as live
    ) a
    where s.tenant_id = v_tenant
      and c.deleted_at is null and c.status <> 'closed'
      and (a.readable or a.assigned)
      and (p_consult is null or s.consult_id = p_consult)
      and (
        ((p_from is null or s.on_date >= p_from) and (p_to is null or s.on_date <= p_to))
        or (s.on_date < p_overdue_before and a.live)
      )
  ), '[]'::jsonb);
end;
$$;

-- 일정을 상담 → 일정 순서로 잠가 가져온다. 상담을 볼 수도, 배정되지도 않았으면 not_found.
create function private.schedule_for_action(p_id uuid) returns private.schedules
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  v_consult uuid;
  c public.consults%rowtype;
  s private.schedules%rowtype;
begin
  select x.consult_id into v_consult from private.schedules x where x.tenant_id = v_tenant and x.id = p_id;
  if not found then
    raise exception 'not_found';
  end if;
  select * into c from public.consults x
  where x.tenant_id = v_tenant and x.id = v_consult and x.deleted_at is null
  for update;
  if not found then
    raise exception 'not_found';
  end if;
  select * into s from private.schedules x where x.tenant_id = v_tenant and x.id = p_id for update;
  if not found then
    raise exception 'not_found';
  end if;
  if private.my_consult_access(v_tenant, c.created_by, c.assignee_id, false) is not true
     and not exists (select 1 from private.schedule_crew m
                     where m.tenant_id = v_tenant and m.schedule_id = p_id and m.user_id = auth.uid()) then
    raise exception 'not_found';
  end if;
  return s;
end;
$$;

-- 만들기(p_id null)·고치기. p_crew가 null이면 담당자를 그대로 둔다.
-- 순서: not_found → forbidden(쓰기) → consult_closed → schedule_locked → conflict → invalid_input → forbidden(배정)
create function public.schedule_save(
  p_id uuid, p_version integer, p_consult uuid, p_kind text, p_on date, p_at time, p_memo text, p_crew uuid[]
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  c public.consults%rowtype;
  s private.schedules%rowtype;
  v_old uuid[] := '{}';
  v_new uuid[];
  v_id uuid := p_id;
begin
  if p_id is not null then
    s := private.schedule_for_action(p_id);
    if s.consult_id is distinct from p_consult then
      raise exception 'not_found';
    end if;
  end if;

  select * into c from public.consults x
  where x.tenant_id = v_tenant and x.id = p_consult and x.deleted_at is null
  for update;
  if not found then
    raise exception 'not_found';
  end if;
  if p_id is null and private.my_consult_access(v_tenant, c.created_by, c.assignee_id, false) is not true then
    raise exception 'not_found';
  end if;
  if private.my_consult_access(v_tenant, c.created_by, c.assignee_id, true) is not true then
    raise exception 'forbidden';
  end if;
  if c.status = 'closed' then
    raise exception 'consult_closed';
  end if;

  if p_id is not null then
    if s.done_at is not null or s.cancelled_at is not null then
      raise exception 'schedule_locked';
    end if;
    if s.version is distinct from p_version then
      raise exception 'conflict';
    end if;
    select coalesce(array_agg(m.user_id order by m.user_id), '{}') into v_old
    from private.schedule_crew m where m.tenant_id = v_tenant and m.schedule_id = p_id;
  end if;

  v_new := case when p_crew is null then v_old
                else coalesce((select array_agg(distinct u order by u) from unnest(p_crew) u), '{}') end;

  if p_kind is null or p_kind not in ('measure', 'install') or p_on is null or char_length(coalesce(p_memo, '')) > 500
     or exists (select 1 from unnest(v_new) u
                where not exists (select 1 from public.memberships m where m.tenant_id = v_tenant and m.user_id = u)) then
    raise exception 'invalid_input';
  end if;
  if v_new <> v_old and private.has_perm('crew') is not true then
    raise exception 'forbidden';
  end if;

  if p_id is null then
    insert into private.schedules (tenant_id, consult_id, kind, on_date, at_time, memo)
    values (v_tenant, p_consult, p_kind, p_on, p_at, coalesce(p_memo, ''))
    returning id into v_id;
  else
    update private.schedules set kind = p_kind, on_date = p_on, at_time = p_at, memo = coalesce(p_memo, '')
    where tenant_id = v_tenant and id = p_id;
  end if;

  if v_new <> v_old then
    delete from private.schedule_crew m where m.tenant_id = v_tenant and m.schedule_id = v_id;
    insert into private.schedule_crew (tenant_id, schedule_id, user_id)
    select v_tenant, v_id, u from unnest(v_new) u;
  end if;

  return v_id;
end;
$$;

-- 취소(기록은 남긴다)
create function public.schedule_cancel(p_id uuid, p_version integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c public.consults%rowtype;
  s private.schedules%rowtype;
begin
  s := private.schedule_for_action(p_id);
  select * into c from public.consults x where x.tenant_id = s.tenant_id and x.id = s.consult_id;
  if private.my_consult_access(s.tenant_id, c.created_by, c.assignee_id, true) is not true then
    raise exception 'forbidden';
  end if;
  if c.status = 'closed' then
    raise exception 'consult_closed';
  end if;
  if s.done_at is not null or s.cancelled_at is not null then
    raise exception 'schedule_locked';
  end if;
  if s.version is distinct from p_version then
    raise exception 'conflict';
  end if;

  update private.schedules set cancelled_at = now() where tenant_id = s.tenant_id and id = s.id;
  perform private.audit(s.tenant_id, 'schedule.cancel', 'schedule', s.id::text,
    jsonb_build_object('consult_id', s.consult_id, 'on', s.on_date));
end;
$$;

-- 겹침 확인: 그 구성원의 그날 일정의 시간과 종류만. 내가 못 보는 상담의 일정도 세므로 고객 정보는 넣지 않는다.
create function public.schedule_busy(p_user uuid, p_on date, p_except uuid) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
begin
  if private.has_perm('crew') is not true then
    raise exception 'forbidden';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('atTime', to_char(s.at_time, 'HH24:MI'), 'kind', s.kind)
                     order by s.at_time nulls last)
    from private.schedules s
    join private.schedule_crew m on m.tenant_id = s.tenant_id and m.schedule_id = s.id and m.user_id = p_user
    join public.consults c on c.tenant_id = s.tenant_id and c.id = s.consult_id
    where s.tenant_id = v_tenant and s.on_date = p_on and s.cancelled_at is null
      and s.id is distinct from p_except
      and c.deleted_at is null and c.status <> 'closed'
  ), '[]'::jsonb);
end;
$$;

-- 완료. 실측은 상담 쓰기 권한 또는 배정, 시공은 여기에 end_done이 더 필요하다(업체가 중지면 모두 불가).
-- 서명 확정 상담의 시공 완료는 상담을 done으로 만든다(완료일 = 일정 날짜). 실측과 완료 뒤 재방문은 일정만 완료한다.
-- 순서: not_found → forbidden → consult_closed → conflict → schedule_locked → not_signed → future_date
create function public.schedule_done(p_id uuid, p_version integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c public.consults%rowtype;
  s private.schedules%rowtype;
  v_today date;
  v_active boolean;
  v_cancelled uuid[];
begin
  s := private.schedule_for_action(p_id);
  select * into c from public.consults x where x.tenant_id = s.tenant_id and x.id = s.consult_id;
  select (now() at time zone t.timezone)::date, t.status <> 'suspended' into v_today, v_active
  from public.tenants t where t.id = s.tenant_id;

  if not v_active
     or not (private.my_consult_access(s.tenant_id, c.created_by, c.assignee_id, true)
             or exists (select 1 from private.schedule_crew m
                        where m.tenant_id = s.tenant_id and m.schedule_id = s.id and m.user_id = auth.uid()))
     or (s.kind = 'install' and private.has_perm('end_done') is not true) then
    raise exception 'forbidden';
  end if;
  if c.status = 'closed' then
    raise exception 'consult_closed';
  end if;
  if s.version is distinct from p_version then
    raise exception 'conflict';
  end if;
  if s.done_at is not null or s.cancelled_at is not null then
    raise exception 'schedule_locked';
  end if;

  if s.kind = 'install' then
    if c.status = 'open' then
      raise exception 'not_signed';
    end if;
    if s.on_date > v_today then
      raise exception 'future_date';
    end if;
    if c.status = 'signed' then
      -- 대기 중인 승인 링크는 상태를 done으로 바꾸기 전에 거둔다(done 뒤에는 견적을 고칠 수 없다)
      perform private.void_approvals(s.tenant_id, s.consult_id, null);

      with gone as (
        update private.schedules o set cancelled_at = now()
        where o.tenant_id = s.tenant_id and o.consult_id = s.consult_id and o.id <> s.id
          and o.kind = 'install' and o.done_at is null and o.cancelled_at is null
        returning o.id
      )
      select coalesce(array_agg(id), '{}') into v_cancelled from gone;

      update public.consults set status = 'done', done_on = s.on_date, done_schedule_id = s.id
      where tenant_id = s.tenant_id and id = s.consult_id;
      perform private.audit(s.tenant_id, 'consult.done', 'consult', s.consult_id::text,
        jsonb_build_object('done_on', s.on_date, 'schedule_id', s.id, 'cancelled', to_jsonb(v_cancelled)));
    end if;
  end if;

  update private.schedules set done_at = now() where tenant_id = s.tenant_id and id = s.id;
  perform private.audit(s.tenant_id, 'schedule.done', 'schedule', s.id::text,
    jsonb_build_object('consult_id', s.consult_id, 'kind', s.kind, 'on', s.on_date));
end;
$$;

-- 완료 취소. 상담을 done으로 만든 일정이면 상담도 signed로 되돌린다. 함께 취소했던 일정은 되살리지 않는다.
-- 순서: not_found → forbidden → consult_closed → conflict(버전, 또는 완료가 아님)
create function public.schedule_undone(p_id uuid, p_version integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c public.consults%rowtype;
  s private.schedules%rowtype;
begin
  s := private.schedule_for_action(p_id);
  select * into c from public.consults x where x.tenant_id = s.tenant_id and x.id = s.consult_id;

  if not exists (select 1 from public.tenants t where t.id = s.tenant_id and t.status <> 'suspended')
     or not (private.my_consult_access(s.tenant_id, c.created_by, c.assignee_id, true)
             or exists (select 1 from private.schedule_crew m
                        where m.tenant_id = s.tenant_id and m.schedule_id = s.id and m.user_id = auth.uid()))
     or (s.kind = 'install' and private.has_perm('end_done') is not true) then
    raise exception 'forbidden';
  end if;
  if c.status = 'closed' then
    raise exception 'consult_closed';
  end if;
  if s.version is distinct from p_version or s.done_at is null then
    raise exception 'conflict';
  end if;

  if c.done_schedule_id = s.id then
    update public.consults set status = 'signed', done_on = null, done_schedule_id = null
    where tenant_id = s.tenant_id and id = s.consult_id;
    perform private.audit(s.tenant_id, 'consult.undone', 'consult', s.consult_id::text,
      jsonb_build_object('done_on', c.done_on, 'schedule_id', s.id));
  end if;

  update private.schedules set done_at = null where tenant_id = s.tenant_id and id = s.id;
  perform private.audit(s.tenant_id, 'schedule.undone', 'schedule', s.id::text,
    jsonb_build_object('consult_id', s.consult_id, 'kind', s.kind, 'on', s.on_date));
end;
$$;
revoke all on function private.schedule_for_action(uuid) from public, anon, authenticated, service_role;
revoke all on function public.schedule_list(date, date, uuid, date),
  public.schedule_save(uuid, integer, uuid, text, date, time, text, uuid[]),
  public.schedule_cancel(uuid, integer), public.schedule_busy(uuid, date, uuid),
  public.schedule_done(uuid, integer), public.schedule_undone(uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.schedule_list(date, date, uuid, date),
  public.schedule_save(uuid, integer, uuid, text, date, time, text, uuid[]),
  public.schedule_cancel(uuid, integer), public.schedule_busy(uuid, date, uuid),
  public.schedule_done(uuid, integer), public.schedule_undone(uuid, integer)
  to authenticated;
