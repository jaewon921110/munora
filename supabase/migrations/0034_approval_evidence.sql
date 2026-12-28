-- 0034: 온라인 승인한 고객의 접속 IP와 브라우저 정보를 승인 행에 남긴다(분쟁 근거).
-- 새 열은 0021의 열 단위 권한 밖이라 API 역할에 보이지 않는다. 운영자가 요청을 받으면 대시보드에서 읽는다.
alter table public.quote_approvals
  add column responded_ip text,
  add column responded_ua text;

-- 인자가 늘어 새로 만든다. 새 인자는 기본값이 있어 함수 배포 전의 호출(인자 4개)도 그대로 된다.
drop function public.quote_approval_approve(text, text, text, text);

create function public.quote_approval_approve(p_token text, p_signer_name text, p_signature_png text, p_doc_html text,
  p_client_ip text default null, p_client_ua text default null) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_ap public.quote_approvals%rowtype;
  v_consult uuid;
  v_sig uuid;
  v_quote_no text;
begin
  v_ap := private.approval_lock_pending(p_token);

  if p_signer_name is null or char_length(btrim(p_signer_name)) not between 1 and 60 then
    raise exception 'invalid_input';
  end if;
  if p_signature_png is null
     or p_signature_png !~ '^data:image/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$'
     or char_length(p_signature_png) > 273090 then
    raise exception 'invalid_input';
  end if;
  if p_doc_html is null or octet_length(p_doc_html) > 1048576 then
    raise exception 'invalid_input';
  end if;

  select q.consult_id, q.quote_no into v_consult, v_quote_no
  from public.quotes q where q.tenant_id = v_ap.tenant_id and q.id = v_ap.quote_id;

  insert into public.quote_signatures (tenant_id, quote_id, signed_by, signer_name, signature_png,
                                       snapshot, doc_html, supplier, channel)
  values (v_ap.tenant_id, v_ap.quote_id, v_ap.created_by, p_signer_name, p_signature_png,
          v_ap.snapshot, p_doc_html, v_ap.supplier, 'online')
  returning id into v_sig;

  insert into public.quote_signature_costs (tenant_id, signature_id, costs)
  values (v_ap.tenant_id, v_sig, v_ap.costs);

  update public.quotes set status = 'signed'
  where tenant_id = v_ap.tenant_id and id = v_ap.quote_id;

  update public.consults set status = 'signed', signed_quote_id = v_ap.quote_id
  where tenant_id = v_ap.tenant_id and id = v_consult;

  update public.quote_approvals
  set status = 'approved', responded_at = now(),
      responded_ip = left(p_client_ip, 200), responded_ua = left(p_client_ua, 500)
  where tenant_id = v_ap.tenant_id and id = v_ap.id;

  perform private.audit_as(v_ap.created_by, v_ap.tenant_id, 'quote.sign', 'quote', v_ap.quote_id::text,
    jsonb_build_object('quote_no', v_quote_no, 'signature_id', v_sig, 'channel', 'online'));
end;
$$;

revoke all on function public.quote_approval_approve(text, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.quote_approval_approve(text, text, text, text, text, text)
  to service_role;
