-- 0005: 최종 리뷰 지적 반영 (이름 검사 · 마지막 사장 보호 · 색인 · 권한)
-- 0001~0004는 수정하지 않는다. 원격에는 아직 아무것도 적용하지 않았으므로 새 마이그레이션으로 고친다.

-- 1. 업체 이름: 전체 길이 1..60이고, 앞뒤 공백을 뺀 길이는 1 이상이어야 한다 (공백만 있는 이름 거부)
alter table public.tenants drop constraint tenants_name_len;
alter table public.tenants add constraint tenants_name_len
  check (char_length(name) between 1 and 60 and char_length(btrim(name, E' \t\n\r\f')) >= 1);

-- 2. 마지막 사장 보호: 사장 구성원이 삭제된 뒤 업체에 사장이 하나도 없으면 문장을 거부한다.
--    사용자 계정 삭제가 memberships를 연쇄 삭제하는 경로도 이 트리거를 거친다.
--    문장 단위 뒤 트리거를 쓰므로 한 문장에서 여러 사장이 함께 지워져도 최종 상태로 판단한다.
--    업체 행을 for update로 잠가 동시 삭제를 한 줄로 세운다(private.require_members와 같은 잠금).
--    잠금 뒤의 개수 조회는 READ COMMITTED에서 새 스냅샷을 보므로, 먼저 끝난 삭제가 보인다.
create function private.guard_last_owner() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_tenant uuid;
begin
  for v_tenant in select distinct o.tenant_id from old_table o where o.role = 'owner' order by o.tenant_id loop
    perform 1 from public.tenants t where t.id = v_tenant for update;
    if not exists (
      select 1 from public.memberships m where m.tenant_id = v_tenant and m.role = 'owner'
    ) then
      raise exception 'last owner';
    end if;
  end loop;
  return null;
end;
$$;

create trigger memberships_keep_owner
  after delete on public.memberships
  referencing old table as old_table
  for each statement execute function private.guard_last_owner();

-- 3. 색인: 업체별 감사 기록 최신순 조회, 수락자별 초대 조회
create index audit_log_tenant_at_idx on public.audit_log (tenant_id, at desc);
create index invitations_accepted_by_idx on public.invitations (accepted_by) where accepted_by is not null;

-- 4. tenant_create: service 키는 service_role로 실행되므로 anon 실행 권한은 필요 없다(0004의 anon 부여를 되돌린다).
--    authenticated(플랫폼 운영자 경로, 함수 안에서 검사)와 service_role은 유지한다.
revoke execute on function public.tenant_create(text, text, text) from anon;
