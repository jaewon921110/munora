-- 0041: ZIP 내려받기(download)만 켜고 끈다.
-- 화면이 권한 덮어쓰기 전체를 읽어 되쓰면, 그사이 바뀐 다른 권한이나 역할을 덮는다.
-- 권한 검사·상승 방지·감사 기록은 member_set_perms가 그대로 한다.

create function public.member_set_download(p_user uuid, p_on boolean) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid := private.require_members();
  v_old public.memberships%rowtype;
  v_perms jsonb;
begin
  select * into v_old from public.memberships m
    where m.tenant_id = v_tenant and m.user_id = p_user for update;
  if not found then
    raise exception 'forbidden';
  end if;
  v_perms := v_old.perms - 'download';
  -- 역할과 권한 세트가 이미 원하는 값을 주면 덮어쓰기를 남기지 않는다
  if private.eff_perm(v_old.role, v_perms, private.set_perms(v_tenant, v_old.perm_set_id), 'download') is distinct from p_on then
    v_perms := v_perms || jsonb_build_object('download', p_on);
  end if;
  perform public.member_set_perms(p_user, v_perms);
end;
$$;

revoke all on function public.member_set_download(uuid, boolean) from public, anon;
grant execute on function public.member_set_download(uuid, boolean) to authenticated;
