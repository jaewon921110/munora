-- 0018: 상담 종료·재개·삭제 RPC
-- 상태·서명 연결·삭제 열에는 쓰기 권한이 없다(판정 4). 세 공개 함수가 상담 상태를 바꾸는 유일한 경로다.
-- 오류가 나면 아무것도 바뀌지 않는다(함수는 한 트랜잭션). 오류 코드는 P0001 + 짧은 영문 코드.

-- 현재 업체의 상담을 잠가 가져오고 권한·버전을 확인한다.
-- 순서: 안 보이거나 지워졌으면 not_found, 쓸 수 없거나(중지 포함) 권한이 없으면 forbidden, version이 다르면 conflict.
-- 사용자 id는 auth.uid()에서 얻으므로 API 역할에는 열지 않고, 아래 세 공개 함수만 부른다.
create function private.consult_for_action(p_id uuid, p_version integer, p_perm text) returns public.consults
language plpgsql security definer set search_path = ''
as $$
declare
  v public.consults%rowtype;
begin
  select * into v from public.consults c
  where c.tenant_id = private.current_tenant() and c.id = p_id and c.deleted_at is null
  for update;
  if not found then
    raise exception 'not_found';
  end if;
  if private.my_consult_access(v.tenant_id, v.created_by, v.assignee_id, false) is not true then
    raise exception 'not_found';
  end if;

  if private.my_consult_access(v.tenant_id, v.created_by, v.assignee_id, true) is not true
     or private.has_perm(p_perm) is not true then
    raise exception 'forbidden';
  end if;

  if v.version is distinct from p_version then
    raise exception 'conflict';
  end if;

  return v;
end;
$$;

-- 상담 종료: 이미 종료된 상담은 conflict
create function public.consult_close(p_id uuid, p_version integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v public.consults%rowtype;
begin
  v := private.consult_for_action(p_id, p_version, 'end_consult');
  if v.status = 'closed' then
    raise exception 'conflict';
  end if;

  update public.consults set status = 'closed'
  where tenant_id = v.tenant_id and id = v.id;

  perform private.audit(v.tenant_id, 'consult.close', 'consult', v.id::text,
    jsonb_build_object('from', v.status));
end;
$$;

-- 상담 재개: 종료된 상담만. 서명본이 있으면 signed, 없으면 open으로 돌아간다.
create function public.consult_reopen(p_id uuid, p_version integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v public.consults%rowtype;
begin
  v := private.consult_for_action(p_id, p_version, 'reopen');
  if v.status <> 'closed' then
    raise exception 'conflict';
  end if;

  update public.consults
  set status = case when v.signed_quote_id is not null then 'signed' else 'open' end
  where tenant_id = v.tenant_id and id = v.id;

  perform private.audit(v.tenant_id, 'consult.reopen', 'consult', v.id::text,
    jsonb_build_object('to', case when v.signed_quote_id is not null then 'signed' else 'open' end));
end;
$$;

-- 상담 삭제(소프트): 서명 확정 상담은 delete_signed 권한도 필요하다. 행과 그 견적안·서명본은 남는다.
create function public.consult_delete(p_id uuid, p_version integer) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v public.consults%rowtype;
begin
  v := private.consult_for_action(p_id, p_version, 'delete');
  if v.signed_quote_id is not null and private.has_perm('delete_signed') is not true then
    raise exception 'forbidden';
  end if;

  update public.consults set deleted_at = now()
  where tenant_id = v.tenant_id and id = v.id;

  perform private.audit(v.tenant_id, 'consult.delete', 'consult', v.id::text,
    jsonb_build_object('signed', v.signed_quote_id is not null));
end;
$$;

-- 함수 권한: 공개 세 함수만 authenticated에 연다. 내부 확인 함수는 정의자 호출로만 돈다.
revoke all on function private.consult_for_action(uuid, integer, text)
  from public, anon, authenticated, service_role;

revoke all on function public.consult_close(uuid, integer), public.consult_reopen(uuid, integer),
  public.consult_delete(uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.consult_close(uuid, integer), public.consult_reopen(uuid, integer),
  public.consult_delete(uuid, integer)
  to authenticated;
