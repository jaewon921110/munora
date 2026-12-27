-- 0032: 구성원을 지우면 그 사람이 토큰을 가진 대기 승인 링크를 취소한다
-- 링크를 가진 사람은 로그인 없이 고객 서명을 만들 수 있으므로, 떠난 사람의 링크는 남기지 않는다.
-- 토큰을 가진 사람은 마지막으로 발급(생성·재발급)받은 사람이다. 재발급하면 옛 토큰은 죽는다.
-- 서명자 열(created_by)의 뜻은 바꾸지 않고 issued_by를 더한다.

alter table public.quote_approvals add column issued_by uuid;

-- 기존 행: 마지막 재발급자(감사 기록), 없으면 만든 사람
update public.quote_approvals a set issued_by = coalesce(
  (select l.actor from public.audit_log l
    where l.tenant_id = a.tenant_id and l.action = 'quote.approval_reissue'
      and l.detail ->> 'approval_id' = a.id::text
    order by l.id desc limit 1),
  a.created_by);

-- 생성·재발급 때 토큰을 받는 사람을 적는다. 업체 행을 공유 잠금해 구성원 삭제와 줄을 세우고,
-- 잠금 뒤에도 구성원인지 본다(삭제와 겹친 발급이 대기 링크를 남기지 않게 한다).
-- 재발급은 견적안 → 업체, 삭제는 업체 → 견적안 순서라 겹치면 40P01이 날 수 있다. 중단된 쪽은 다시 시도하면 된다.
create function private.approval_issuer() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  new.issued_by := coalesce(auth.uid(), new.created_by);
  perform 1 from public.tenants t where t.id = new.tenant_id for share;
  if new.status = 'pending' and not exists (
    select 1 from public.memberships m where m.tenant_id = new.tenant_id and m.user_id = new.issued_by
  ) then
    raise exception 'forbidden';
  end if;
  return new;
end;
$$;

create trigger quote_approvals_issuer
  before insert or update of token_hash on public.quote_approvals
  for each row execute function private.approval_issuer();

-- 대기 링크를 void로 바꾸고 견적안을 초안으로 되돌린다. 잠금 순서는 private.void_approvals와 같다(견적안 먼저).
create function private.void_holder_approvals(p_tenant uuid, p_user uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_quotes uuid[];
begin
  perform 1 from public.quotes q
  where q.tenant_id = p_tenant and q.id in (
    select a.quote_id from public.quote_approvals a
    where a.tenant_id = p_tenant and a.status = 'pending' and a.issued_by = p_user)
  order by q.id
  for update;

  with gone as (
    update public.quote_approvals a set status = 'void'
    where a.tenant_id = p_tenant and a.status = 'pending' and a.issued_by = p_user
    returning a.quote_id
  )
  select coalesce(array_agg(quote_id), '{}') into v_quotes from gone;

  update public.quotes q set status = 'draft'
  where q.tenant_id = p_tenant and q.id = any (v_quotes) and q.status = 'sent';

  if cardinality(v_quotes) > 0 then
    perform private.audit(p_tenant, 'quote.approval_void_on_removal', 'membership', p_user::text,
      jsonb_build_object('count', cardinality(v_quotes)));
  end if;
end;
$$;

-- 제거 RPC든 auth.users 연쇄 삭제든 같이 처리한다(0009의 초대 만료와 같은 방식)
create function private.void_approvals_on_removal() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.tenants t where t.id = old.tenant_id for update;
  perform private.void_holder_approvals(old.tenant_id, old.user_id);
  return null;
end;
$$;

create trigger memberships_void_approvals
  after delete on public.memberships
  for each row execute function private.void_approvals_on_removal();

revoke all on function private.approval_issuer(), private.void_holder_approvals(uuid, uuid),
  private.void_approvals_on_removal()
  from public, anon, authenticated, service_role;

-- 이미 떠난 사람이 가진 대기 링크도 지금 취소한다
select private.void_holder_approvals(h.tenant_id, h.issued_by)
from (
  select distinct a.tenant_id, a.issued_by from public.quote_approvals a
  where a.status = 'pending' and not exists (
    select 1 from public.memberships m where m.tenant_id = a.tenant_id and m.user_id = a.issued_by)
) h;
