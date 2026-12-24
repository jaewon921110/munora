-- 업체 잠금 뒤 호출자의 업체를 다시 확인한다 (0030)
-- current_tenant()를 시험 안에서만 바꿔 첫 답은 A, 그 뒤는 지금 소속(B)이 되게 하고 rollback으로 되돌린다.
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할). moved의 지금 소속은 B(사장)이다.
select set_config('t.owner', tests.make_user('lock-owner@lock.test')::text, true);
select set_config('t.staff', tests.make_user('lock-staff@lock.test')::text, true);
select set_config('t.moved', tests.make_user('lock-moved@lock.test')::text, true);
insert into public.tenants (name, slug) values ('잠금 업체 A', 'lock-a'), ('잠금 업체 B', 'lock-b');
select set_config('t.a', (select id::text from public.tenants where slug = 'lock-a'), true);
select set_config('t.b', (select id::text from public.tenants where slug = 'lock-b'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.a')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.a')::uuid, current_setting('t.staff')::uuid, 'staff'),
  (current_setting('t.b')::uuid, current_setting('t.moved')::uuid, 'owner');

create or replace function private.current_tenant() returns uuid
language plpgsql volatile security definer set search_path = ''
as $$
begin
  if current_setting('t.stale', true) = 'on' then
    perform set_config('t.stale', 'off', true);
    return current_setting('t.a')::uuid;
  end if;
  return (select m.tenant_id from public.memberships m where m.user_id = auth.uid());
end;
$$;

select tests.as_user(current_setting('t.moved')::uuid);

-- 1. 구성원 RPC
select set_config('t.stale', 'on', true);
select throws_ok(
  format('select public.member_set_role(%L, %L)', current_setting('t.staff'), 'owner'),
  'P0001', 'forbidden', '지금 소속이 다른 호출자는 업체 A의 역할을 바꾸지 못한다');

-- 2. 가격표 게시
select set_config('t.stale', 'on', true);
select throws_ok('select public.price_list_publish()', 'P0001', 'forbidden', '지금 소속이 다른 호출자는 업체 A의 가격표를 게시하지 못한다');

select tests.as_service();
select is((select role from public.memberships where user_id = current_setting('t.staff')::uuid), 'staff', '업체 A의 역할은 그대로다');
select is((select count(*) from public.price_list_versions where tenant_id = current_setting('t.a')::uuid), 0::bigint, '업체 A에 게시된 가격표가 없다');

select * from finish();
rollback;
