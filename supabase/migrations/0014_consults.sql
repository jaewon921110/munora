-- 0014: 업체 정보(tenant_profiles)와 상담(consults), 상담 보기·쓰기 범위
-- 쓰기는 RLS 직접 쓰기(견적안 편집과 같은 방식). 상태·삭제·작성자 열에는 쓰기 권한을 주지 않는다(상태 전이는 0018 RPC).
-- 보기·쓰기 범위는 private.consult_access 한 곳에 모은다(판정 3).

-- 업체 정보: 업체당 1행
create table public.tenant_profiles (
  tenant_id uuid primary key default private.current_tenant() references public.tenants (id) on delete cascade,
  name text not null default '',
  owner_name text not null default '',
  biz_no text not null default '',
  address text not null default '',
  phone text not null default '',
  footer text not null default '',
  constraint tenant_profiles_name_len check (char_length(name) <= 60),
  constraint tenant_profiles_owner_name_len check (char_length(owner_name) <= 30),
  constraint tenant_profiles_biz_no_len check (char_length(biz_no) <= 20),
  constraint tenant_profiles_address_len check (char_length(address) <= 200),
  constraint tenant_profiles_phone_len check (char_length(phone) <= 30),
  constraint tenant_profiles_footer_len check (char_length(footer) <= 500)
);

-- 상담
create table public.consults (
  tenant_id uuid not null default private.current_tenant() references public.tenants (id),
  id uuid not null default gen_random_uuid(),
  customer_name text not null,
  customer_phone text not null default '',
  site_address text not null default '',
  memo text not null default '',
  assignee_id uuid,
  created_by uuid not null default auth.uid(),
  status text not null default 'open',
  signed_quote_id uuid,
  version integer not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (tenant_id, id),
  -- 담당자는 같은 업체 구성원이고, 구성원을 지우면 담당자만 비운다(판정 5: 상담 행에는 잠금 트리거가 없다)
  foreign key (tenant_id, assignee_id) references public.memberships (tenant_id, user_id) on delete set null (assignee_id),
  constraint consults_customer_name_len check (char_length(btrim(customer_name)) between 1 and 60),
  constraint consults_customer_phone_len check (char_length(customer_phone) <= 30),
  constraint consults_site_address_len check (char_length(site_address) <= 200),
  constraint consults_memo_len check (char_length(memo) <= 2000),
  constraint consults_status_check check (status in ('open', 'signed', 'closed'))
);
create index consults_created_idx on public.consults (tenant_id, created_at desc);
-- 담당자 외래키(구성원 삭제 시 set null)와 담당자 보기 조건용. 담당자가 없는 행은 뺀다.
create index consults_assignee_idx on public.consults (tenant_id, assignee_id) where assignee_id is not null;

-- 버전과 수정 시각: 모든 수정에서 DB가 올린다(Task 2의 견적안도 같은 함수를 쓴다)
create function private.bump_version() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.version := old.version + 1;
  new.updated_at := now();
  return new;
end;
$$;

create trigger consults_bump_version
  before update on public.consults
  for each row execute function private.bump_version();

-- 한 구성원의 권한 키 확인 (멤버십이 없으면 거짓). 사용자 id를 받으므로 authenticated에는 열지 않는다.
create function private.user_has_perm(p_user uuid, p_tenant uuid, p_key text) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select private.eff_perm(m.role, m.perms, private.set_perms(m.tenant_id, m.perm_set_id), p_key)
       from public.memberships m
      where m.tenant_id = p_tenant and m.user_id = p_user),
    false)
$$;

-- 상담 보기·쓰기 범위: 같은 업체 구성원이고, 작성자이거나 담당자이거나 view_all(보기) / edit_all(쓰기) 권한이 있다.
-- 쓰기는 업체가 중지 상태가 아니어야 한다. null 입력은 거짓. 사용자 id를 받으므로 authenticated에는 열지 않는다.
create function private.consult_access(p_user uuid, p_tenant uuid, p_created_by uuid, p_assignee uuid, p_write boolean) returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    exists (select 1 from public.memberships m where m.tenant_id = p_tenant and m.user_id = p_user)
    and (
      p_created_by = p_user
      or p_assignee = p_user
      or private.user_has_perm(p_user, p_tenant, case when p_write then 'edit_all' else 'view_all' end)
    )
    and (
      not p_write
      or exists (select 1 from public.tenants t where t.id = p_tenant and t.status <> 'suspended')
    ),
    false)
$$;

-- RLS용: 호출자 본인 기준. RLS 정책이 호출자 권한으로 부르므로 authenticated에 연다.
create function private.my_consult_access(p_tenant uuid, p_created_by uuid, p_assignee uuid, p_write boolean) returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.consult_access(auth.uid(), p_tenant, p_created_by, p_assignee, p_write)
$$;

-- 함수 권한: 사용자 id를 받는 두 함수는 정의자 권한으로만 돈다. 호출은 my_consult_access를 거친다.
revoke all on function private.user_has_perm(uuid, uuid, text), private.consult_access(uuid, uuid, uuid, uuid, boolean),
  private.bump_version() from public, anon, authenticated;
revoke all on function private.my_consult_access(uuid, uuid, uuid, boolean) from public, anon;
grant execute on function private.my_consult_access(uuid, uuid, uuid, boolean) to authenticated;

-- 표 권한: 쓰기 열만 연다
revoke all on public.tenant_profiles, public.consults from public, anon, authenticated;
grant select on public.tenant_profiles to authenticated;
grant insert (name, owner_name, biz_no, address, phone, footer), update (name, owner_name, biz_no, address, phone, footer)
  on public.tenant_profiles to authenticated;

grant select on public.consults to authenticated;
grant insert (customer_name, customer_phone, site_address, memo, assignee_id),
  update (customer_name, customer_phone, site_address, memo, assignee_id)
  on public.consults to authenticated;

-- RLS: 업체 정보는 구성원이 읽고, 설정 권한자가 중지 전이 아닐 때만 쓴다. 삭제 정책은 없다.
alter table public.tenant_profiles enable row level security;

create policy tenant_profiles_select on public.tenant_profiles
  for select to authenticated
  using (tenant_id = (select private.current_tenant()));

create policy tenant_profiles_insert on public.tenant_profiles
  for insert to authenticated
  with check (
    tenant_id = (select private.current_tenant())
    and (select private.has_perm('settings')) is true
    and exists (select 1 from public.tenants t where t.id = tenant_id and t.status <> 'suspended')
  );

create policy tenant_profiles_update on public.tenant_profiles
  for update to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and (select private.has_perm('settings')) is true
    and exists (select 1 from public.tenants t where t.id = tenant_id and t.status <> 'suspended')
  )
  with check (
    tenant_id = (select private.current_tenant())
    and (select private.has_perm('settings')) is true
    and exists (select 1 from public.tenants t where t.id = tenant_id and t.status <> 'suspended')
  );

-- RLS: 상담. 소프트 삭제된 행은 안 보이고, 쓰기는 작성자 본인 이름으로만 만든다.
alter table public.consults enable row level security;

create policy consults_select on public.consults
  for select to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and deleted_at is null
    and private.my_consult_access(tenant_id, created_by, assignee_id, false)
  );

create policy consults_insert on public.consults
  for insert to authenticated
  with check (
    tenant_id = (select private.current_tenant())
    and created_by = (select auth.uid())
    and private.my_consult_access(tenant_id, created_by, assignee_id, true)
  );

create policy consults_update on public.consults
  for update to authenticated
  using (
    tenant_id = (select private.current_tenant())
    and deleted_at is null
    and private.my_consult_access(tenant_id, created_by, assignee_id, true)
  )
  with check (
    tenant_id = (select private.current_tenant())
    and deleted_at is null
    and private.my_consult_access(tenant_id, created_by, assignee_id, true)
  );
