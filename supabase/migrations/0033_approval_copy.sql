-- 0033: 승인한 고객이 같은 링크에서 30일 동안 서명본을 다시 본다(승인 시각 기준).
-- 지워진 상담의 서명본과 30일이 지난 링크는 상태만 준다. 권한은 0021 그대로다(create or replace).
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
