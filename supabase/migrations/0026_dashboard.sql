-- 0026: 대시보드
-- 읽기 전용 함수 둘. 업체는 호출자에게서 정하고 인자로 받지 않는다. 새 표는 없다.
-- "오늘"은 업체 시간대의 날짜다. 삭제된 상담은 어디에도 넣지 않는다.

-- 확인할 것·새 상담은 상담을 볼 수 있는 사람에게만. 일정은 schedule_list의 범위(볼 수 있거나 배정)를 그대로 쓴다.
create function public.dashboard_todo() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := private.current_tenant();
  v_tz text;
  v_today date;
begin
  if v_tenant is null then
    return jsonb_build_object('today', null, 'overdue', '[]'::jsonb, 'unscheduled', '[]'::jsonb, 'revisions', '[]'::jsonb,
                              'expiring', '[]'::jsonb, 'fresh', '[]'::jsonb, 'schedules', '[]'::jsonb);
  end if;
  select t.timezone into v_tz from public.tenants t where t.id = v_tenant;
  v_today := (now() at time zone v_tz)::date;

  return (
    with mine as (
      select c.* from public.consults c
      where c.tenant_id = v_tenant and c.deleted_at is null
        and private.consult_access(v_uid, c.tenant_id, c.created_by, c.assignee_id, false)
    )
    select jsonb_build_object(
      'today', v_today,
      -- 날짜가 지났는데 완료도 취소도 안 한 시공
      'overdue', coalesce((
        select jsonb_agg(jsonb_build_object('scheduleId', s.id, 'consultId', c.id, 'customerName', c.customer_name,
                                            'onDate', s.on_date)
                         order by s.on_date, s.at_time nulls last, s.created_at, s.id)
        from mine c
        join private.schedules s on s.tenant_id = c.tenant_id and s.consult_id = c.id
        where c.status <> 'closed' and s.kind = 'install' and s.done_at is null and s.cancelled_at is null
          and s.on_date < v_today), '[]'::jsonb),
      -- 계약했는데 취소하지 않은 시공 일정이 없는 상담
      'unscheduled', coalesce((
        select jsonb_agg(jsonb_build_object('consultId', c.id, 'customerName', c.customer_name)
                         order by g.signed_at desc nulls last, c.id)
        from mine c
        left join public.quote_signatures g on g.tenant_id = c.tenant_id and g.quote_id = c.signed_quote_id
        where c.status = 'signed' and not exists (
          select 1 from private.schedules s
          where s.tenant_id = c.tenant_id and s.consult_id = c.id and s.kind = 'install' and s.cancelled_at is null)),
        '[]'::jsonb),
      -- 수정 요청. 계약한 상담은 서명 뒤에 온 요청(재견적)만: 서명 전에 남은 다른 안의 요청은 지난 일이다.
      'revisions', coalesce((
        select jsonb_agg(jsonb_build_object('quoteId', q.id, 'customerName', c.customer_name)
                         order by a.responded_at desc, q.id)
        from mine c
        join public.quotes q on q.tenant_id = c.tenant_id and q.consult_id = c.id and q.status = 'revision_requested'
        join lateral (
          select x.responded_at from public.quote_approvals x
          where x.tenant_id = q.tenant_id and x.quote_id = q.id and x.status = 'revision'
          order by x.responded_at desc limit 1
        ) a on true
        left join public.quote_signatures g on g.tenant_id = c.tenant_id and g.quote_id = c.signed_quote_id
        where c.status = 'open' or (c.status = 'signed' and a.responded_at > g.signed_at)), '[]'::jsonb),
      -- 만료됐거나 72시간 안에 만료되는 승인 링크. 만료돼도 견적안은 sent로 잠겨 있어 계속 알린다.
      'expiring', coalesce((
        select jsonb_agg(jsonb_build_object('quoteId', q.id, 'customerName', c.customer_name, 'expiresAt', a.expires_at)
                         order by a.expires_at, q.id)
        from mine c
        join public.quotes q on q.tenant_id = c.tenant_id and q.consult_id = c.id and q.status = 'sent'
        join public.quote_approvals a on a.tenant_id = q.tenant_id and a.quote_id = q.id and a.status = 'pending'
        where c.status in ('open', 'signed') and a.expires_at <= now() + interval '72 hours'), '[]'::jsonb),
      -- 오늘 포함 최근 7일에 등록했고 견적안이 없는 상담
      'fresh', coalesce((
        select jsonb_agg(jsonb_build_object('consultId', c.id, 'customerName', c.customer_name,
                                            'createdOn', (c.created_at at time zone v_tz)::date)
                         order by c.created_at desc, c.id)
        from mine c
        where c.status = 'open' and (c.created_at at time zone v_tz)::date >= v_today - 6
          and not exists (select 1 from public.quotes q where q.tenant_id = c.tenant_id and q.consult_id = c.id)),
        '[]'::jsonb),
      'schedules', public.schedule_list(v_today, v_today + 1, null, null)
    )
  );
end;
$$;

-- 시공 완료일별 매출(공급가). stats가 있으면 업체 전체, 원가는 cost까지 있어야 한다.
create function public.dashboard_sales() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.current_tenant();
  v_today date;
  v_cost boolean;
begin
  if v_tenant is null or private.has_perm('stats') is not true then
    raise exception 'forbidden';
  end if;
  v_cost := private.has_perm('cost');
  select (now() at time zone t.timezone)::date into v_today from public.tenants t where t.id = v_tenant;

  return jsonb_build_object('today', v_today, 'days', coalesce((
    select jsonb_agg(jsonb_build_object('date', d.done_on, 'count', d.n, 'supply', d.supply,
                                        'cost', case when v_cost then d.cost end,
                                        'costMissing', case when v_cost then d.missing end)
                     order by d.done_on)
    from (
      select c.done_on,
             count(*) as n,
             sum(coalesce((g.snapshot #>> '{result,supply}')::numeric, 0)) as supply,
             sum(coalesce((k.costs ->> 'total')::numeric, 0)) as cost,
             count(*) filter (where k.costs ->> 'customCosts' = 'missing') as missing
      from public.consults c
      join public.quote_signatures g on g.tenant_id = c.tenant_id and g.quote_id = c.signed_quote_id
      left join public.quote_signature_costs k on k.tenant_id = g.tenant_id and k.signature_id = g.id
      where c.tenant_id = v_tenant and c.deleted_at is null and c.done_on is not null
      group by c.done_on
    ) d), '[]'::jsonb));
end;
$$;

revoke all on function public.dashboard_todo(), public.dashboard_sales() from public, anon, authenticated, service_role;
grant execute on function public.dashboard_todo(), public.dashboard_sales() to authenticated;
