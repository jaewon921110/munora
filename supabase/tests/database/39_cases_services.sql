-- AS 이력과 download 권한 (0038)
begin;
select no_plan();
set local client_min_messages = warning;

-- 로그인한 사람의 사진 행은 두 파일이 있어야 들어간다(0042). 여기서는 AS 규칙을 보므로 삽입마다 파일을 만들어 둔다.
create function pg_temp.put_files() returns trigger
language plpgsql security definer
as $$
begin
  insert into storage.objects (bucket_id, name)
  values ('consult-photos', format('%s/%s/%s.jpg', new.tenant_id, new.consult_id, new.id)),
         ('consult-photos', format('%s/%s/%s.thumb.jpg', new.tenant_id, new.consult_id, new.id))
  on conflict do nothing;
  return new;
end;
$$;
create trigger zz_test_photo_files before insert on public.consult_photos
  for each row execute function pg_temp.put_files();

select set_config('t.owner', tests.make_user('as-owner@as.test')::text, true);
select set_config('t.staff', tests.make_user('as-staff@as.test')::text, true);
insert into public.tenants (name, slug) values ('AS 업체', 'as-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'as-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.staff')::uuid, 'staff');
select set_config('t.c', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid)::text, true);

select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(
  format('insert into public.consult_services (consult_id, served_on, content) values (%L, current_date, %L)', current_setting('t.c'), '점검'),
  'P0001', 'invalid_state', '시공 전 상담에는 AS를 남기지 못한다');
select tests.as_service();

alter table public.consults disable trigger user;
update public.consults set status = 'closed', done_on = current_date where id = current_setting('t.c')::uuid;
alter table public.consults enable trigger user;

select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok(
  format('insert into public.consult_services (id, consult_id, served_on, content) values (%L, %L, current_date, %L)',
    '39000000-0000-4000-8000-000000000001', current_setting('t.c'), '  레일 조정  '),
  '종료한 완료 상담에도 AS를 남긴다');
select is((select content from public.consult_services), '레일 조정', '앞뒤 공백을 지운다');
select lives_ok(
  format('insert into public.consult_photos (consult_id, width, height, service_id) values (%L, 10, 10, %L)',
    current_setting('t.c'), '39000000-0000-4000-8000-000000000001'),
  '종료 상담에 AS 사진');
select throws_ok(
  format('insert into public.consult_photos (consult_id, width, height) values (%L, 10, 10)', current_setting('t.c')),
  'P0001', 'consult_closed', '종료 상담의 일반 사진은 그대로 막는다');

select tests.as_user(current_setting('t.staff')::uuid);
select is((select count(*)::int from public.consult_services), 0, '상담을 볼 수 없으면 AS도 안 보인다');
select throws_ok(
  format('insert into public.consult_services (consult_id, served_on, content) values (%L, current_date, %L)', current_setting('t.c'), 'x'),
  '42501', null, '쓸 수 없는 사람은 남기지 못한다');

select tests.as_user(current_setting('t.owner')::uuid);
delete from public.consult_services where id = '39000000-0000-4000-8000-000000000001';
select is((select count(*)::int from public.consult_photos where consult_id = current_setting('t.c')::uuid and service_id is null), 1,
  'AS를 지워도 사진은 남는다');
select tests.as_service();

select * from finish();
rollback;
