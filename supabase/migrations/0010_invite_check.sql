-- 로그인 전 초대 링크 확인. 쓸 수 있는지(참/거짓)만 돌려주며 다른 정보는 내보내지 않는다.
-- 최종 판단은 invite_accept가 한다. 이 함수는 화면 안내용이다.
create function public.invite_check(p_token text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(p_token, '') <> '' and exists (
    select 1
    from public.invitations i
    join public.tenants t on t.id = i.tenant_id
    where i.token_hash = private.invite_hash(p_token)
      and i.accepted_at is null
      and i.expires_at > now()
      and t.status is distinct from 'suspended'
  );
$$;

revoke all on function public.invite_check(text) from public, anon, authenticated;
grant execute on function public.invite_check(text) to anon, authenticated;
