-- 0035: 보존 기간이 지난 상담의 파기 (운영자 전용)
-- 서명한 상담은 서명일부터 5년, 서명하지 않은 상담은 마지막 수정일부터 1년이 지나면 지운다.
-- 서명본의 추가 전용 규칙은 이 함수 안에서만, 한 트랜잭션 동안 트리거를 꺼서 넘는다. 감사 기록은 지우지 않는다.
-- 사진 파일은 SQL로 지우지 않는다. 행이 없는 파일을 retention_orphan_files가 알려 주고 scripts/purge.ts가 지운다.

create function private.retention_due()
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
      (select max(h.updated_at) from private.schedules h where h.tenant_id = c.tenant_id and h.consult_id = c.id)
    ) < now() - interval '1 year'
  end
$$;

-- p_apply가 거짓이면 대상 수만 센다
create function private.retention_purge(p_apply boolean default false) returns jsonb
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
    -- 마감한 달의 저장본에는 상담 id가 없어 날짜와 이름으로 찾는다
    update private.month_closes m set snapshot = jsonb_set(m.snapshot, '{jobs}', (
        select coalesce(jsonb_agg(
          case when exists (
            select 1 from public.consults c
            where c.tenant_id = m.tenant_id and c.id = any (v_ids)
              and c.done_on = (j.job ->> 'date')::date and c.customer_name = j.job ->> 'customerName')
          then jsonb_set(j.job, '{customerName}', '"(파기)"') else j.job end order by j.n), '[]'::jsonb)
        from jsonb_array_elements(m.snapshot -> 'jobs') with ordinality j(job, n)))
    where exists (
      select 1 from public.consults c
      where c.tenant_id = m.tenant_id and c.id = any (v_ids) and date_trunc('month', c.done_on) = m.month);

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

    foreach v_table in array v_tables loop
      execute format('alter table public.%I enable trigger user', v_table);
    end loop;
  end if;

  return v_result;
end;
$$;

-- 행이 없는 사진 파일. 올리기가 행보다 먼저라 하루가 지난 것만 본다.
create function private.retention_orphan_files() returns setof text
language sql stable security definer set search_path = ''
as $$
  select o.name from storage.objects o
  where o.bucket_id = 'consult-photos' and o.created_at < now() - interval '1 day'
    and not exists (
      select 1 from public.consult_photos p
      where p.tenant_id::text = split_part(o.name, '/', 1)
        and p.id::text = split_part(split_part(o.name, '/', 3), '.', 1))
$$;

revoke all on function private.retention_due(), private.retention_purge(boolean), private.retention_orphan_files()
from public, anon, authenticated, service_role;
