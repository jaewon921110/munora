-- 0037: 전체 검토에서 나온 결함 수정. 함수는 마지막 정의(0021·0025·0028·0033·0035·0036)를 다시 정의한다.

-- 완료한 때의 담당자·시공자. 구성원을 지우면 consults.assignee_id와 schedule_crew가 비므로 마감 전 정산이 여기서 되찾는다.
create table private.done_records (
  tenant_id uuid not null,
  consult_id uuid not null,
  assignee_id uuid,
  assignee_name text not null,
  crew jsonb not null,
  primary key (tenant_id, consult_id),
  foreign key (tenant_id, consult_id) references public.consults (tenant_id, id) on delete cascade
);
alter table private.done_records enable row level security;
revoke all on private.done_records from public, anon, authenticated, service_role;

create function private.record_done(p_tenant uuid, p_consult uuid) returns void
language sql security definer set search_path = ''
as $$
  insert into private.done_records (tenant_id, consult_id, assignee_id, assignee_name, crew)
  select c.tenant_id, c.id, c.assignee_id,
         coalesce((select btrim(p.display_name) from public.profiles p where p.id = c.assignee_id), ''),
         coalesce((select jsonb_agg(jsonb_build_object('id', x.user_id, 'name', coalesce(btrim(p.display_name), '')))
                   from private.schedule_crew x
                   left join public.profiles p on p.id = x.user_id
                   where x.tenant_id = c.tenant_id and x.schedule_id = c.done_schedule_id), '[]'::jsonb)
  from public.consults c
  where c.tenant_id = p_tenant and c.id = p_consult
$$;

create function private.consults_done_record() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  delete from private.done_records r where r.tenant_id = new.tenant_id and r.consult_id = new.id;
  if new.done_on is not null then
    perform private.record_done(new.tenant_id, new.id);
  end if;
  return null;
end;
$$;

create trigger consults_done_record
  after update of done_on on public.consults
  for each row when (old.done_on is distinct from new.done_on)
  execute function private.consults_done_record();

revoke all on function private.record_done(uuid, uuid), private.consults_done_record()
  from public, anon, authenticated, service_role;

-- 이미 완료한 상담은 지금 남아 있는 값으로 채운다
select private.record_done(c.tenant_id, c.id) from public.consults c where c.done_on is not null;

-- 마감 저장본을 파기 때 상담 id로 찾도록 jobs에 consultId를 넣는다
create or replace function private.settlement_data(p_tenant uuid, p_month date) returns jsonb
language sql stable security definer set search_path = ''
as $$
  with jobs as (
    select c.id, c.done_on, c.customer_name, c.done_schedule_id,
           case when gone.yes then r.assignee_id else c.assignee_id end as assignee_id,
           case when gone.yes then r.assignee_name else coalesce(btrim(p.display_name), '') end as assignee_name,
           coalesce((g.snapshot #>> '{result,supply}')::numeric, 0) as supply,
           coalesce((g.snapshot #>> '{result,total}')::numeric, 0) as total
    from public.consults c
    join public.quote_signatures g on g.tenant_id = c.tenant_id and g.quote_id = c.signed_quote_id
    left join public.profiles p on p.id = c.assignee_id
    left join private.done_records r on r.tenant_id = c.tenant_id and r.consult_id = c.id
    -- 담당자가 비었고 완료 때의 담당자가 구성원이 아니면 삭제로 빈 것이다(직접 해제한 것은 그대로 둔다)
    cross join lateral (
      select c.assignee_id is null and r.assignee_id is not null and not exists (
        select 1 from public.memberships m where m.tenant_id = c.tenant_id and m.user_id = r.assignee_id) as yes
    ) gone
    where c.tenant_id = p_tenant and c.deleted_at is null
      and c.done_on >= p_month and c.done_on < p_month + interval '1 month'
  ), crew as (
    select j.id as consult_id, x.user_id, coalesce(btrim(p.display_name), '') as name
    from jobs j
    join private.schedule_crew x on x.tenant_id = p_tenant and x.schedule_id = j.done_schedule_id
    left join public.profiles p on p.id = x.user_id
    union all
    select j.id, (e.v ->> 'id')::uuid, e.v ->> 'name'
    from jobs j
    join private.done_records r on r.tenant_id = p_tenant and r.consult_id = j.id
    cross join lateral jsonb_array_elements(r.crew) e (v)
    -- 배정 행이 없으면 삭제로 사라진 것이다. 다시 초대해도 행은 돌아오지 않는다
    where not exists (
      select 1 from private.schedule_crew x
      where x.tenant_id = p_tenant and x.schedule_id = j.done_schedule_id and x.user_id = (e.v ->> 'id')::uuid)
  )
  select jsonb_build_object(
    'month', to_char(p_month, 'YYYY-MM'),
    'sales', (select jsonb_build_object('count', count(*), 'supply', coalesce(sum(supply), 0),
                                        'total', coalesce(sum(total), 0)) from jobs),
    'ledger', (
      select jsonb_build_object(
        'purchase', coalesce(sum(e.amount) filter (where e.kind = 'purchase'), 0),
        'payment', coalesce(sum(e.amount) filter (where e.kind = 'payment'), 0),
        'sale', coalesce(sum(e.amount) filter (where e.kind = 'sale'), 0),
        'receipt', coalesce(sum(e.amount) filter (where e.kind = 'receipt'), 0))
      from private.ledger_entries e
      where e.tenant_id = p_tenant and e.voided_at is null
        and e.entry_date >= p_month and e.entry_date < p_month + interval '1 month'),
    -- 이름이 ''인 줄은 담당 없음. 늘 끝에 둔다.
    'byAssignee', coalesce((
      select jsonb_agg(jsonb_build_object('name', a.name, 'count', a.n, 'total', a.total)
                       order by a.name = '', a.name, a.uid)
      from (select assignee_id as uid, assignee_name as name, count(*) as n, sum(total) as total
            from jobs group by 1, 2) a), '[]'::jsonb),
    -- 여러 명이 함께 하면 각자 1건
    'byCrew', coalesce((
      select jsonb_agg(jsonb_build_object('name', a.name, 'count', a.n) order by a.name = '', a.name, a.uid)
      from (
        select user_id as uid, name, count(*) as n from crew group by 1, 2
        union all
        select null, '', count(*) from jobs j where not exists (select 1 from crew w where w.consult_id = j.id)
        having count(*) > 0
      ) a), '[]'::jsonb),
    'jobs', coalesce((
      select jsonb_agg(jsonb_build_object(
          'consultId', j.id,
          'date', j.done_on, 'customerName', j.customer_name, 'assigneeName', j.assignee_name,
          'crewNames', coalesce((select jsonb_agg(w.name order by w.name, w.user_id) from crew w where w.consult_id = j.id),
                                '[]'::jsonb),
          'total', j.total)
        order by j.done_on, j.id)
      from jobs j), '[]'::jsonb))
$$;

create or replace function private.retention_purge(p_apply boolean default false) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_tables constant text[] := array['consults', 'quotes', 'quote_signatures', 'quote_signature_costs',
                                    'consult_photos', 'consult_photo_notes', 'consult_composites'];
  v_table text;
  v_tenants uuid[];
  v_ids uuid[];
  v_signed bigint;
  v_result jsonb;
begin
  if p_apply then
    -- 트리거를 끄면 표가 잠겨, 대상을 고르는 사이에 누가 고치지 못한다
    foreach v_table in array v_tables loop
      execute format('alter table public.%I disable trigger user', v_table);
    end loop;
    lock table private.schedules in share row exclusive mode;
  end if;

  select coalesce(array_agg(d.tenant_id), '{}'), coalesce(array_agg(d.consult_id), '{}'),
         count(*) filter (where d.signed)
    into v_tenants, v_ids, v_signed
  from private.retention_due() d;

  v_result := jsonb_build_object(
    'applied', p_apply,
    'signed', v_signed,
    'unsigned', cardinality(v_ids) - v_signed,
    'photos', (select count(*) from public.consult_photos p
               join unnest(v_tenants, v_ids) d(t, c) on p.tenant_id = d.t and p.consult_id = d.c));

  if p_apply then
    -- 저장본의 consultId로 찾는다. consultId가 없는 옛 저장본만 날짜와 이름으로 찾는다.
    update private.month_closes m set snapshot = jsonb_set(m.snapshot, '{jobs}', (
        select coalesce(jsonb_agg(
          case when exists (
            select 1 from unnest(v_tenants, v_ids) d(t, c)
            join public.consults c on c.tenant_id = d.t and c.id = d.c
            where c.tenant_id = m.tenant_id
              and case when j.job ? 'consultId' then c.id = (j.job ->> 'consultId')::uuid
                  else c.done_on = (j.job ->> 'date')::date and c.customer_name = j.job ->> 'customerName' end)
          then jsonb_set(j.job, '{customerName}', '"(파기)"') else j.job end order by j.n), '[]'::jsonb)
        from jsonb_array_elements(m.snapshot -> 'jobs') with ordinality j(job, n)))
    where m.tenant_id = any (v_tenants);

    -- id는 업체 안에서만 유일하므로 (업체, 상담) 짝으로 지운다
    delete from private.schedules x using unnest(v_tenants, v_ids) d(t, c) where x.tenant_id = d.t and x.consult_id = d.c;
    delete from public.consult_photo_notes x using unnest(v_tenants, v_ids) d(t, c) where x.tenant_id = d.t and x.consult_id = d.c;
    delete from public.consult_composites x using unnest(v_tenants, v_ids) d(t, c) where x.tenant_id = d.t and x.consult_id = d.c;
    delete from public.consult_photos x using unnest(v_tenants, v_ids) d(t, c) where x.tenant_id = d.t and x.consult_id = d.c;
    delete from public.quote_signature_costs x
    using public.quote_signatures g, public.quotes q, unnest(v_tenants, v_ids) d(t, c)
    where x.tenant_id = g.tenant_id and x.signature_id = g.id
      and g.tenant_id = q.tenant_id and g.quote_id = q.id and q.tenant_id = d.t and q.consult_id = d.c;
    delete from public.quote_signatures x using public.quotes q, unnest(v_tenants, v_ids) d(t, c)
    where x.tenant_id = q.tenant_id and x.quote_id = q.id and q.tenant_id = d.t and q.consult_id = d.c;
    update public.consults x set signed_quote_id = null
    from unnest(v_tenants, v_ids) d(t, c) where x.tenant_id = d.t and x.id = d.c;
    -- 승인 링크(IP 포함)와 원가는 견적안을 지울 때 함께 지워진다
    delete from public.quotes x using unnest(v_tenants, v_ids) d(t, c) where x.tenant_id = d.t and x.consult_id = d.c;
    delete from public.consults x using unnest(v_tenants, v_ids) d(t, c) where x.tenant_id = d.t and x.id = d.c;

    -- 오류 기록은 새 오류가 올 때만 지워지므로 여기서도 지운다
    delete from private.client_errors where at < now() - interval '30 days';

    foreach v_table in array v_tables loop
      execute format('alter table public.%I enable trigger user', v_table);
    end loop;
  end if;

  return v_result;
end;
$$;

-- 상담 폴더(둘째 칸)까지 맞아야 행이 있는 파일이다
create or replace function private.retention_orphan_files() returns setof text
language sql stable security definer set search_path = ''
as $$
  select o.name from storage.objects o
  where o.bucket_id = 'consult-photos' and o.created_at < now() - interval '1 day'
    and not exists (
      select 1 from public.consult_photos p
      where p.tenant_id::text = split_part(o.name, '/', 1)
        and p.consult_id::text = split_part(o.name, '/', 2)
        and p.id::text = split_part(split_part(o.name, '/', 3), '.', 1))
$$;

-- 발급자가 sign 권한을 잃으면 그 링크로는 승인·수정 요청을 할 수 없다
create or replace function private.approval_lock_pending(p_token text) returns public.quote_approvals
language plpgsql security definer set search_path = ''
as $$
declare
  v_hash text := private.invite_hash(p_token);
  v_tenant uuid;
  v_quote_id uuid;
  v_status text;
  v_consult_id uuid;
  v_q public.quotes%rowtype;
  v_c public.consults%rowtype;
  v_ap public.quote_approvals%rowtype;
begin
  select a.tenant_id, a.quote_id into v_tenant, v_quote_id
  from public.quote_approvals a where a.token_hash = v_hash;
  if not found then
    raise exception 'not_found';
  end if;

  select t.status into v_status from public.tenants t where t.id = v_tenant;
  if v_status = 'suspended' then
    raise exception 'forbidden';
  end if;

  select * into v_q from public.quotes q
  where q.tenant_id = v_tenant and q.id = v_quote_id for update;
  if not found then
    raise exception 'not_found';
  end if;

  select * into v_c from public.consults c
  where c.tenant_id = v_tenant and c.id = v_q.consult_id for update;
  if not found then
    raise exception 'not_found';
  end if;

  select * into v_ap from public.quote_approvals a
  where a.tenant_id = v_tenant and a.token_hash = v_hash for update;
  if not found then
    raise exception 'not_found';
  end if;

  if v_ap.status <> 'pending' then
    raise exception 'conflict';
  end if;
  if v_ap.expires_at <= now() then
    raise exception 'expired';
  end if;
  if v_q.status <> 'sent' then
    raise exception 'conflict';
  end if;
  if v_c.deleted_at is not null or v_c.status = 'closed' then
    raise exception 'conflict';
  end if;
  if private.user_has_perm(v_ap.issued_by, v_tenant, 'sign') is not true then
    raise exception 'conflict';
  end if;

  return v_ap;
end;
$$;

-- 조회도 같이 막아, 고객이 서명을 그린 뒤에야 거절당하지 않게 한다
create or replace function public.quote_approval_view(p_token text) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_ap public.quote_approvals%rowtype;
  v_status text;
  v_doc text;
  v_until timestamptz;
begin
  select * into v_ap from public.quote_approvals a
  where a.token_hash = private.invite_hash(p_token);
  if not found then
    return jsonb_build_object('state', 'not_found');
  end if;

  select t.status into v_status from public.tenants t where t.id = v_ap.tenant_id;
  if v_status = 'suspended' then
    return jsonb_build_object('state', 'unavailable');
  end if;

  if v_ap.status = 'pending' then
    if v_ap.expires_at <= now() then
      return jsonb_build_object('state', 'expired');
    end if;
    if private.user_has_perm(v_ap.issued_by, v_ap.tenant_id, 'sign') is not true then
      return jsonb_build_object('state', 'void');
    end if;
    return jsonb_build_object('state', 'pending', 'docHtml', v_ap.doc_html, 'expiresAt', v_ap.expires_at);
  end if;

  if v_ap.status = 'approved' then
    v_until := v_ap.responded_at + interval '30 days';
    if v_until > now() then
      select s.doc_html into v_doc
      from public.quote_signatures s
      join public.quotes q on q.tenant_id = s.tenant_id and q.id = s.quote_id
      join public.consults c on c.tenant_id = q.tenant_id and c.id = q.consult_id
      where s.tenant_id = v_ap.tenant_id and s.quote_id = v_ap.quote_id and c.deleted_at is null;
      if found then
        return jsonb_build_object('state', 'approved', 'docHtml', v_doc, 'expiresAt', v_until);
      end if;
    end if;
  end if;

  return jsonb_build_object('state', case v_ap.status
    when 'approved' then 'approved'
    when 'revision' then 'revision'
    else 'void' end);
end;
$$;

-- 일정 날짜는 2020-01-01부터 5년 뒤까지만 받는다
create or replace function public.schedule_save(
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

  if p_kind is null or p_kind not in ('measure', 'install') or p_on is null
     or p_on not between date '2020-01-01' and current_date + 1825 or char_length(coalesce(p_memo, '')) > 500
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

create or replace function public.schedule_done(p_id uuid, p_version integer) returns void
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
  -- 0037 전에 저장된 범위 밖 날짜는 고친 뒤에 완료한다
  if s.on_date not between date '2020-01-01' and current_date + 1825 then
    raise exception 'invalid_input';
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

-- 한 시간 50건은 로그인 전과 뒤를 따로 센다. 점으로 쓴 전화번호, 초대 경로와 긴 토큰도 지운다.
create or replace function public.client_error_log(p_message text, p_route text, p_agent text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_message text := coalesce(p_message, '');
begin
  delete from private.client_errors where at < now() - interval '30 days';
  if (select count(*) from private.client_errors
      where at > now() - interval '1 hour' and (user_id is null) = (auth.uid() is null)) >= 50 then
    return;
  end if;
  -- 오류 문장에 섞일 수 있는 주소·이메일·토큰·전화번호·긴 숫자를 지우고 남긴다
  v_message := regexp_replace(v_message, 'https?://[^\s]+', '(주소)', 'g');
  v_message := regexp_replace(v_message, '[^\s@]+@[^\s@]+', '(이메일)', 'g');
  v_message := regexp_replace(v_message, '/invite/[^\s/?#]+', '/invite/(토큰)', 'g');
  v_message := regexp_replace(v_message, '[A-Za-z0-9_-]{40,}', '(토큰)', 'g');
  v_message := regexp_replace(v_message, '\d{2,4}\.\d{3,4}\.\d{4}', '(숫자)', 'g');
  v_message := regexp_replace(v_message, '\d[\d -]{5,}\d', '(숫자)', 'g');
  insert into private.client_errors (tenant_id, user_id, route, message, agent)
  values (private.current_tenant(), auth.uid(), left(coalesce(p_route, ''), 100),
          left(v_message, 500), left(coalesce(p_agent, ''), 200));
end;
$$;

-- 구성원 삭제로 담당자만 비는 수정은 수정 시각을 올리지 않는다(1년 보존 기간이 다시 시작하지 않게). 버전은 올린다.
create function private.consults_bump_version() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.version := old.version + 1;
  if not (old.assignee_id is not null and new.assignee_id is null
          and not exists (select 1 from public.memberships m
                          where m.tenant_id = old.tenant_id and m.user_id = old.assignee_id)
          and to_jsonb(new) - 'assignee_id' - 'version' = to_jsonb(old) - 'assignee_id' - 'version') then
    new.updated_at := now();
  end if;
  return new;
end;
$$;

revoke all on function private.consults_bump_version() from public, anon, authenticated, service_role;

drop trigger consults_bump_version on public.consults;
create trigger consults_bump_version
  before update on public.consults
  for each row execute function private.consults_bump_version();

-- 외래 키 인덱스
create index quotes_source_quote_idx on public.quotes (tenant_id, source_quote_id) where source_quote_id is not null;
create index consults_signed_quote_idx on public.consults (tenant_id, signed_quote_id) where signed_quote_id is not null;
create index quote_approvals_quote_idx on public.quote_approvals (tenant_id, quote_id);

-- 서명·승인 요청: 읽은 뒤 바뀐 원가를 굳히지 않는다. 승인 요청은 상담 쓰기 권한도 본다.
-- 인자가 늘어 새로 만든다. 새 인자는 기본값이 있어 함수 배포 전의 호출도 그대로 된다.
drop function public.quote_sign_commit(uuid, uuid, integer, text, text, jsonb, jsonb, text, jsonb);
drop function public.quote_approval_create(uuid, uuid, integer, jsonb, jsonb, text, jsonb);

create function public.quote_sign_commit(
  p_user uuid,
  p_quote_id uuid,
  p_quote_version integer,
  p_signer_name text,
  p_signature_png text,
  p_snapshot jsonb,
  p_costs jsonb,
  p_doc_html text,
  p_supplier jsonb,
  p_costs_at timestamptz default null
) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_status text;
  v_quote public.quotes%rowtype;
  v_consult public.consults%rowtype;
  v_sig uuid;
begin
  -- 1. 사용자의 멤버십으로 업체를 정한다(사용자당 업체 1개)
  select m.tenant_id into v_tenant from public.memberships m where m.user_id = p_user;
  if not found then
    raise exception 'forbidden';
  end if;

  -- 2. 중지된 업체는 서명할 수 없다
  select t.status into v_status from public.tenants t where t.id = v_tenant;
  if v_status = 'suspended' then
    raise exception 'forbidden';
  end if;

  -- 3. sign 권한
  if private.user_has_perm(p_user, v_tenant, 'sign') is not true then
    raise exception 'forbidden';
  end if;

  -- 4. 견적안 잠금 (같은 업체만)
  select * into v_quote from public.quotes q
  where q.tenant_id = v_tenant and q.id = p_quote_id for update;
  if not found then
    raise exception 'not_found';
  end if;

  -- 5. 상담 잠금. 지워졌거나 이 사용자가 볼 수 없으면 not_found, 종료됐으면 consult_closed
  select * into v_consult from public.consults c
  where c.tenant_id = v_tenant and c.id = v_quote.consult_id for update;
  if not found
     or v_consult.deleted_at is not null
     or private.consult_access(p_user, v_tenant, v_consult.created_by, v_consult.assignee_id, false) is not true then
    raise exception 'not_found';
  end if;
  if v_consult.status = 'closed' then
    raise exception 'consult_closed';
  end if;

  -- 6. 초안이어야 하고 버전이 맞아야 한다(서명 뒤 두 번째 서명은 여기서 막힌다)
  if v_quote.status <> 'draft' or v_quote.version is distinct from p_quote_version then
    raise exception 'conflict';
  end if;

  -- 7. 문이 하나 이상이고 원가 인자가 있어야 한다. 나머지 모양은 표 CHECK가 본다.
  if jsonb_array_length(v_quote.input -> 'doors') < 1 or p_costs is null then
    raise exception 'invalid_input';
  end if;

  -- 함수가 원가를 읽은 뒤 바뀌었으면 거절한다. 행이 없었으면 '-infinity'를 보낸다. null이면 보지 않는다(배포 전 함수).
  if p_costs_at is not null and p_costs_at is distinct from coalesce(
       (select qc.updated_at from public.quote_costs qc where qc.tenant_id = v_tenant and qc.quote_id = p_quote_id),
       '-infinity') then
    raise exception 'conflict';
  end if;

  -- 8. 서명본과 서명 원가를 넣고, 견적안·상담을 서명 상태로 바꾸고, 감사 기록을 남긴다
  insert into public.quote_signatures (tenant_id, quote_id, signed_by, signer_name, signature_png, snapshot, doc_html, supplier)
  values (v_tenant, p_quote_id, p_user, p_signer_name, p_signature_png, p_snapshot, p_doc_html, p_supplier)
  returning id into v_sig;

  insert into public.quote_signature_costs (tenant_id, signature_id, costs)
  values (v_tenant, v_sig, p_costs);

  update public.quotes set status = 'signed'
  where tenant_id = v_tenant and id = p_quote_id;

  update public.consults set status = 'signed', signed_quote_id = p_quote_id
  where tenant_id = v_tenant and id = v_consult.id;

  perform private.audit_as(p_user, v_tenant, 'quote.sign', 'quote', p_quote_id::text,
    jsonb_build_object('quote_no', v_quote.quote_no, 'signature_id', v_sig));

  return v_sig;
end;
$$;

create function public.quote_approval_create(
  p_user uuid,
  p_quote_id uuid,
  p_quote_version integer,
  p_snapshot jsonb,
  p_costs jsonb,
  p_doc_html text,
  p_supplier jsonb,
  p_costs_at timestamptz default null
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_status text;
  v_quote public.quotes%rowtype;
  v_consult public.consults%rowtype;
  v_days integer;
  v_token text := private.invite_token();
  v_expires timestamptz;
  v_id uuid;
begin
  -- 1. 사용자의 멤버십으로 업체를 정한다(사용자당 업체 1개)
  select m.tenant_id into v_tenant from public.memberships m where m.user_id = p_user;
  if not found then
    raise exception 'forbidden';
  end if;

  -- 2. 중지된 업체는 승인을 요청할 수 없다
  select t.status into v_status from public.tenants t where t.id = v_tenant;
  if v_status = 'suspended' then
    raise exception 'forbidden';
  end if;

  -- 3. sign 권한
  if private.user_has_perm(p_user, v_tenant, 'sign') is not true then
    raise exception 'forbidden';
  end if;

  -- 4. 견적안 잠금 (같은 업체만)
  select * into v_quote from public.quotes q
  where q.tenant_id = v_tenant and q.id = p_quote_id for update;
  if not found then
    raise exception 'not_found';
  end if;

  -- 5. 상담 잠금. 지워졌거나 이 사용자가 볼 수 없으면 not_found, 종료됐으면 consult_closed
  select * into v_consult from public.consults c
  where c.tenant_id = v_tenant and c.id = v_quote.consult_id for update;
  if not found
     or v_consult.deleted_at is not null
     or private.consult_access(p_user, v_tenant, v_consult.created_by, v_consult.assignee_id, false) is not true then
    raise exception 'not_found';
  end if;
  -- 취소·재발급과 같은 쓰기 권한이 있어야 만든다
  if private.consult_access(p_user, v_tenant, v_consult.created_by, v_consult.assignee_id, true) is not true then
    raise exception 'forbidden';
  end if;
  if v_consult.status = 'closed' then
    raise exception 'consult_closed';
  end if;

  -- 6. 초안이어야 하고 버전이 맞아야 한다(이미 요청했거나 서명된 견적안은 여기서 막힌다)
  if v_quote.status <> 'draft' or v_quote.version is distinct from p_quote_version then
    raise exception 'conflict';
  end if;

  -- 7. 문이 하나 이상이고 원가 인자가 있어야 한다. 나머지 모양은 표 CHECK가 본다.
  if jsonb_array_length(v_quote.input -> 'doors') < 1 or p_costs is null then
    raise exception 'invalid_input';
  end if;

  -- 함수가 원가를 읽은 뒤 바뀌었으면 거절한다. 행이 없었으면 '-infinity'를 보낸다. null이면 보지 않는다(배포 전 함수).
  if p_costs_at is not null and p_costs_at is distinct from coalesce(
       (select qc.updated_at from public.quote_costs qc where qc.tenant_id = v_tenant and qc.quote_id = p_quote_id),
       '-infinity') then
    raise exception 'conflict';
  end if;

  -- 8. 유효일은 업체 설정을 따른다(설정이 없으면 30일)
  select coalesce(tp.approval_valid_days, 30) into v_days
  from public.tenant_profiles tp where tp.tenant_id = v_tenant;
  v_days := coalesce(v_days, 30);
  v_expires := now() + make_interval(days => v_days);

  -- 9. 승인 행을 넣고, 견적안을 sent로 바꾸고, 감사 기록을 남긴다(토큰 원문은 남기지 않는다)
  insert into public.quote_approvals (tenant_id, quote_id, token_hash, status, expires_at, created_by,
                                      doc_html, snapshot, costs, supplier)
  values (v_tenant, p_quote_id, private.invite_hash(v_token), 'pending', v_expires, p_user,
          p_doc_html, p_snapshot, p_costs, p_supplier)
  returning id into v_id;

  update public.quotes set status = 'sent'
  where tenant_id = v_tenant and id = p_quote_id;

  perform private.audit_as(p_user, v_tenant, 'quote.approval_create', 'quote', p_quote_id::text,
    jsonb_build_object('quote_no', v_quote.quote_no, 'approval_id', v_id));

  return jsonb_build_object('token', v_token, 'expiresAt', v_expires);
end;
$$;

revoke all on function public.quote_sign_commit(uuid, uuid, integer, text, text, jsonb, jsonb, text, jsonb, timestamptz), public.quote_approval_create(uuid, uuid, integer, jsonb, jsonb, text, jsonb, timestamptz)
  from public, anon, authenticated;
grant execute on function public.quote_sign_commit(uuid, uuid, integer, text, text, jsonb, jsonb, text, jsonb, timestamptz), public.quote_approval_create(uuid, uuid, integer, jsonb, jsonb, text, jsonb, timestamptz)
  to service_role;

-- 카탈로그 크기·행 상한. 정상 사용보다 넉넉하다.
alter table public.options add constraint options_attrs_size check (octet_length(attrs::text) <= 4096) not valid;
alter table public.service_areas add constraint service_areas_keywords_size check (octet_length(keywords::text) <= 4096) not valid;
alter table public.auto_items add constraint auto_items_when_size check (octet_length("when"::text) <= 8192) not valid;
alter table public.promo_rules add constraint promo_rules_when_size check (octet_length("when"::text) <= 8192) not valid;

-- 0031처럼 로그인 사용자의 넣기만 제한하고, 권한 없는 호출은 RLS가 거부하게 둔다.
create function private.catalog_limit_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_count bigint;
begin
  if auth.uid() is null or new.tenant_id is distinct from private.current_tenant()
     or private.can_edit_pricing() is not true then
    return new;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('catalog_limit:' || new.tenant_id::text, 0));
  execute format('select count(*) from public.%I where tenant_id = $1', tg_table_name) into v_count using new.tenant_id;
  if v_count >= tg_argv[0]::bigint then
    raise exception 'catalog_limit';
  end if;
  return new;
end;
$$;

revoke all on function private.catalog_limit_guard() from public, anon, authenticated, service_role;

do $$
declare
  r record;
begin
  for r in select * from (values
    ('products', 500), ('option_groups', 200), ('options', 2000), ('product_option_groups', 5000),
    ('product_disabled_options', 20000), ('auto_items', 500), ('promo_rules', 500), ('service_areas', 500)) v (t, n)
  loop
    execute format('create trigger %I before insert on public.%I for each row execute function private.catalog_limit_guard(%L)',
                   r.t || '_limit_guard', r.t, r.n);
  end loop;
end;
$$;

create or replace function public.price_list_publish() returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  v_doc jsonb;
  v_bad text;
  v_seq integer;
  v_id uuid;
begin
  v_tenant := private.require_settings();
  v_doc := private.price_doc(v_tenant);

  -- 비율 규칙(비율 그룹의 옵션, 비율 자동 항목)은 금액·원가가 % 값이다
  select r ->> 'id' into v_bad
  from (
    select o.v as r
    from jsonb_array_elements(v_doc -> 'options') o (v)
    join jsonb_array_elements(v_doc -> 'groups') g (v) on g.v ->> 'id' = o.v ->> 'groupId'
    where g.v ->> 'unit' = 'percent'
    union all
    select a.v from jsonb_array_elements(v_doc -> 'autoItems') a (v) where a.v ->> 'unit' = 'percent'
  ) x
  where (r ->> 'price')::bigint > 100 or coalesce((r ->> 'cost')::bigint, 0) > 100
  limit 1;
  if v_bad is not null then
    raise exception 'percent over 100' using detail = v_bad;
  end if;

  -- 보이는 정률 프로모션이 한꺼번에 맞아도 100%를 넘지 않는다
  if (select coalesce(sum((p.v ->> 'value')::bigint), 0)
      from jsonb_array_elements(v_doc -> 'promos') p (v) where p.v ->> 'kind' = 'percent') > 100 then
    raise exception 'percent promos over 100';
  end if;

  -- 상품에 이어진 필수 그룹마다 그 상품에서 고를 수 있는 옵션이 하나는 있다
  select (p.v ->> 'id') || ' ' || gid.v into v_bad
  from jsonb_array_elements(v_doc -> 'products') p (v)
  cross join jsonb_array_elements_text(p.v -> 'groupIds') gid (v)
  join jsonb_array_elements(v_doc -> 'groups') g (v) on g.v ->> 'id' = gid.v
  where (g.v ->> 'required')::boolean
    and not exists (
      select 1 from jsonb_array_elements(v_doc -> 'options') o (v)
      where o.v ->> 'groupId' = gid.v
        and not (p.v -> 'disabledOptionIds') ? (o.v ->> 'id'))
  limit 1;
  if v_bad is not null then
    raise exception 'required group empty' using detail = v_bad;
  end if;

  -- 자동 항목·프로모션 조건이 가리키는 옵션이 문서에 있다
  select c.v ->> 'optionId' into v_bad
  from (
    select a.v -> 'when' as w from jsonb_array_elements(v_doc -> 'autoItems') a (v)
    union all
    select r.v -> 'when' from jsonb_array_elements(v_doc -> 'promos') r (v)
  ) x
  cross join jsonb_array_elements(x.w -> 'conds') c (v)
  where c.v ->> 'type' = 'option'
    and not exists (
      select 1 from jsonb_array_elements(v_doc -> 'options') o (v) where o.v ->> 'id' = c.v ->> 'optionId')
  limit 1;
  if v_bad is not null then
    raise exception 'condition option missing' using detail = v_bad;
  end if;

  -- 달라진 것이 없으면 새 버전(지울 수 없는 사본)을 만들지 않는다
  select v.id, v.seq into v_id, v_seq from public.price_list_versions v
  where v.tenant_id = v_tenant and v.seq = (
          select max(x.seq) from public.price_list_versions x where x.tenant_id = v_tenant)
    and v.doc = v_doc;
  if found then
    return jsonb_build_object('id', v_id, 'seq', v_seq);
  end if;
  if (select count(*) from public.price_list_versions v
      where v.tenant_id = v_tenant and v.published_at > now() - interval '24 hours') >= 200 then
    raise exception 'publish_limit';
  end if;

  select coalesce(max(v.seq), 0) + 1 into v_seq from public.price_list_versions v where v.tenant_id = v_tenant;
  insert into public.price_list_versions (tenant_id, seq, doc, published_by)
  values (v_tenant, v_seq, v_doc, auth.uid())
  returning id into v_id;

  perform private.audit(v_tenant, 'price_list.publish', 'price_list_version', v_id::text, jsonb_build_object('seq', v_seq));
  return jsonb_build_object('id', v_id, 'seq', v_seq);
end;
$$;
