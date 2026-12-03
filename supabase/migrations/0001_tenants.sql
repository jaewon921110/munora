-- 0001: 업체(tenant) 핵심 표, 현재 업체 함수, RLS
-- 권한 원칙: anon은 아무것도 못 하고, authenticated는 select만(profiles.display_name 제외). 쓰기는 이후 RPC로만.

create schema if not exists private;

-- 업체
create table public.tenants (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text not null unique,
  status text not null default 'trial',
  trial_ends_at timestamptz,
  timezone text not null default 'Asia/Seoul',
  created_at timestamptz default now(),
  constraint tenants_name_len check (char_length(name) between 1 and 60),
  constraint tenants_slug_format check (slug ~ '^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$'),
  constraint tenants_slug_reserved check (slug not in ('admin', 'api', 'app', 'www', 'auth', 'static', 'assets', 'support', 'status')),
  constraint tenants_status_check check (status in ('trial', 'active', 'suspended'))
);

-- 사용자 프로필 (업체 소속과 무관한 사용자 정보)
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text,
  created_at timestamptz default now()
);

-- 업체 구성원
create table public.memberships (
  tenant_id uuid not null references public.tenants (id),
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null,
  perm_set_id uuid,
  perms jsonb not null default '{}'::jsonb,
  created_at timestamptz default now(),
  primary key (tenant_id, user_id),
  constraint memberships_role_check check (role in ('owner', 'admin', 'counselor', 'staff'))
);

-- 출시 시점에는 사용자 한 명이 업체 한 곳에만 속한다
create unique index memberships_user_id_key on public.memberships (user_id);
comment on index public.memberships_user_id_key is '다중 업체 지원 시 제거';

-- 플랫폼 운영자 목록 (API로 직접 노출하지 않음)
create table public.platform_admins (
  user_id uuid primary key references auth.users (id)
);

-- 현재 사용자의 업체. 멤버십 조회는 함수 소유자 권한으로 하므로 정책 재귀가 생기지 않는다.
create function private.current_tenant() returns uuid
language sql stable security definer set search_path = ''
as $$
  select m.tenant_id from public.memberships m where m.user_id = auth.uid()
$$;

create function private.my_role() returns text
language sql stable security definer set search_path = ''
as $$
  select m.role from public.memberships m where m.user_id = auth.uid()
$$;

create function private.is_platform_admin() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.platform_admins p where p.user_id = auth.uid())
$$;

-- 기본 권한: 이후 마이그레이션이 postgres 역할로 만드는 표·시퀀스·함수가 Supabase 기본 ACL로 열리지 않게 한다.
-- 함수의 PUBLIC EXECUTE는 스키마별 기본 권한으로 회수되지 않으므로 전역 형태로 회수한다.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke execute on functions from anon, authenticated;
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema private revoke execute on functions from public;

-- 함수 권한: PUBLIC과 anon은 회수하고 authenticated만 실행 가능
revoke all on function private.current_tenant(), private.my_role(), private.is_platform_admin() from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.current_tenant(), private.my_role(), private.is_platform_admin() to authenticated;

-- 표 권한: Supabase 기본 권한을 전부 회수한 뒤 필요한 것만 다시 준다
revoke all on public.tenants, public.profiles, public.memberships, public.platform_admins from public, anon, authenticated;
grant select on public.tenants, public.memberships, public.profiles to authenticated;
grant update (display_name) on public.profiles to authenticated;

-- RLS
alter table public.tenants enable row level security;
alter table public.profiles enable row level security;
alter table public.memberships enable row level security;
alter table public.platform_admins enable row level security;

create policy tenants_select on public.tenants
  for select to authenticated
  using (
    id = (select private.current_tenant())
    or (select private.is_platform_admin())
  );

create policy memberships_select on public.memberships
  for select to authenticated
  using (tenant_id = (select private.current_tenant()));

create policy profiles_select on public.profiles
  for select to authenticated
  using (
    id = (select auth.uid())
    or id in (
      select m.user_id from public.memberships m
      where m.tenant_id = (select private.current_tenant())
    )
  );

create policy profiles_update_own on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));
