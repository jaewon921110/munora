-- 현장 사진 표·메모 표·저장소 정책 (0022)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할). 21_quote_approvals.sql과 같은 구성.
select set_config('t.owner', tests.make_user('photo-owner@photo.test')::text, true);
select set_config('t.c1', tests.make_user('photo-c1@photo.test')::text, true);
select set_config('t.c2', tests.make_user('photo-c2@photo.test')::text, true);
select set_config('t.viewer', tests.make_user('photo-viewer@photo.test')::text, true);
select set_config('t.oowner', tests.make_user('photo-other-owner@photo.test')::text, true);
insert into public.tenants (name, slug) values ('사진 업체', 'photo-co'), ('사진 타사', 'photo-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'photo-co'), true);
select set_config('t.other', (select id::text from public.tenants where slug = 'photo-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.c2')::uuid, 'counselor'),
  (current_setting('t.other')::uuid, current_setting('t.oowner')::uuid, 'owner');
insert into public.memberships (tenant_id, user_id, role, perms) values
  (current_setting('t.co')::uuid, current_setting('t.viewer')::uuid, 'staff', '{"view_all": true}');

-- 상담: X는 c1의 열린 상담, Y는 종료할 상담, D는 삭제할 상담, S는 서명된 상담, K·L은 마지막 사진 삭제 확인용, W는 c2의 상담
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.y', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.d', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.s', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.k', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.l', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.w', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c2')::uuid)::text, true);
select set_config('t.today', (now() at time zone 'Asia/Seoul')::date::text, true);

-- 사진 id는 미리 만든다(시험 안에서 값을 돌려받을 수 없으므로)
select set_config('t.p1', gen_random_uuid()::text, true);
select set_config('t.py', gen_random_uuid()::text, true);
select set_config('t.pd', gen_random_uuid()::text, true);
select set_config('t.ps', gen_random_uuid()::text, true);
select set_config('t.pk', gen_random_uuid()::text, true);
select set_config('t.pl1', gen_random_uuid()::text, true);
select set_config('t.pl2', gen_random_uuid()::text, true);
select set_config('t.pw', gen_random_uuid()::text, true);
select set_config('t.pyn', gen_random_uuid()::text, true);

-- 경로 도우미: {업체}/{상담}/{사진}.jpg
-- 로그인한 사람의 사진 행은 두 파일이 있어야 들어간다(0042). 이 파일은 행의 규칙을 보므로 삽입마다 파일을 만들어 둔다.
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

create function pg_temp.photo_path(p_tenant uuid, p_consult uuid, p_photo uuid) returns text
language sql
as $$
  select format('%s/%s/%s.jpg', p_tenant, p_consult, p_photo)
$$;

select set_config('t.path_p1', pg_temp.photo_path(current_setting('t.co')::uuid, current_setting('t.x')::uuid, current_setting('t.p1')::uuid), true);
select set_config('t.path_py', pg_temp.photo_path(current_setting('t.co')::uuid, current_setting('t.y')::uuid, current_setting('t.py')::uuid), true);
select set_config('t.path_pd', pg_temp.photo_path(current_setting('t.co')::uuid, current_setting('t.d')::uuid, current_setting('t.pd')::uuid), true);
select set_config('t.path_ps', pg_temp.photo_path(current_setting('t.co')::uuid, current_setting('t.s')::uuid, current_setting('t.ps')::uuid), true);
select set_config('t.path_pw', pg_temp.photo_path(current_setting('t.co')::uuid, current_setting('t.w')::uuid, current_setting('t.pw')::uuid), true);
select set_config('t.path_pyn', pg_temp.photo_path(current_setting('t.co')::uuid, current_setting('t.y')::uuid, current_setting('t.pyn')::uuid), true);

-- 1. 넣기: 작성자 c1은 자기 상담에 넣는다. 날짜·작성자는 DB가 정한다.
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  $$insert into public.consult_photos (id, consult_id, width, height) values (current_setting('t.p1')::uuid, current_setting('t.x')::uuid, 2000, 1500)$$,
  'c1은 자기 상담에 사진을 넣는다'
);
select is((select created_by from public.consult_photos where id = current_setting('t.p1')::uuid), current_setting('t.c1')::uuid, 'created_by는 로그인한 사람으로 정해진다');
select is((select day from public.consult_photos where id = current_setting('t.p1')::uuid), current_setting('t.today')::date, 'day는 업체 시간대의 오늘이다');
select throws_ok(
  $$insert into public.consult_photos (consult_id, width, height, day) values (current_setting('t.x')::uuid, 1, 1, '2000-01-01')$$,
  '42501', null, 'day를 직접 넣을 수 없다'
);
select throws_ok(
  $$insert into public.consult_photos (consult_id, width, height, created_by) values (current_setting('t.x')::uuid, 1, 1, current_setting('t.c2')::uuid)$$,
  '42501', null, 'created_by를 직접 넣을 수 없다'
);

-- 2. 100장 제한: 서비스 역할로 98장을 더해 99장, c1이 100번째를 넣고, 101번째는 거부된다.
select tests.as_service();
insert into public.consult_photos (tenant_id, consult_id, width, height, created_by)
select current_setting('t.co')::uuid, current_setting('t.x')::uuid, 1, 1, current_setting('t.c1')::uuid
from generate_series(1, 98);
select is((select count(*) from public.consult_photos where consult_id = current_setting('t.x')::uuid), 99::bigint, '서비스 역할 삽입으로 99장이 됐다');
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  $$insert into public.consult_photos (consult_id, width, height) values (current_setting('t.x')::uuid, 1, 1)$$,
  '상담 한 건에 100번째 사진은 들어간다'
);
select throws_ok(
  $$insert into public.consult_photos (consult_id, width, height) values (current_setting('t.x')::uuid, 1, 1)$$,
  'P0001', 'photo_limit', '101번째 사진은 photo_limit으로 거부된다'
);

-- 3. 읽기만 되는 사람과 남의 업체: c2(남의 상담), viewer(view_all), 타사 사장
select tests.as_user(current_setting('t.c2')::uuid);
select is((select count(*) from public.consult_photos where consult_id = current_setting('t.x')::uuid), 0::bigint, 'c2는 남의 상담 사진을 0건 본다');
select throws_ok(
  $$insert into public.consult_photos (consult_id, width, height) values (current_setting('t.x')::uuid, 1, 1)$$,
  '42501', null, 'c2는 남의 상담에 넣을 수 없다'
);

select tests.as_user(current_setting('t.viewer')::uuid);
select ok(exists (select 1 from public.consult_photos where id = current_setting('t.p1')::uuid), 'view_all 구성원은 사진을 본다');
select throws_ok(
  $$insert into public.consult_photos (consult_id, width, height) values (current_setting('t.x')::uuid, 1, 1)$$,
  '42501', null, 'view_all만 있는 구성원은 넣을 수 없다'
);

select tests.as_user(current_setting('t.oowner')::uuid);
select is((select count(*) from public.consult_photos where consult_id = current_setting('t.x')::uuid), 0::bigint, '타사 사장은 사진을 0건 본다');
select throws_ok(
  $$insert into public.consult_photos (consult_id, width, height) values (current_setting('t.x')::uuid, 1, 1)$$,
  '42501', null, '타사 사장은 넣을 수 없다'
);

-- 4. 저장소 경로 판정: 맞는 경로만 참
select tests.as_user(current_setting('t.c1')::uuid);
select ok(private.photo_object_access(current_setting('t.path_p1'), false), 'c1은 자기 상담 사진 경로를 읽는다');
select ok(private.photo_object_access(current_setting('t.path_p1'), true), 'c1은 자기 상담 사진 경로에 쓴다');
select ok(private.photo_object_access(format('%s/%s/%s.thumb.jpg', current_setting('t.co'), current_setting('t.x'), current_setting('t.p1')), true), '작은 그림 경로(.thumb.jpg)도 맞다');
select ok(not private.photo_object_access(format('%s/%s/%s.jpg', current_setting('t.other'), current_setting('t.x'), current_setting('t.p1')), false), '다른 업체 접두사는 거짓');
select ok(not private.photo_object_access(format('%s/%s/%s.jpg', current_setting('t.co'), gen_random_uuid(), current_setting('t.p1')), false), '없는 상담 id는 거짓');
select ok(not private.photo_object_access(format('%s/%s/%s.png', current_setting('t.co'), current_setting('t.x'), current_setting('t.p1')), false), '.png는 거짓');
select ok(not private.photo_object_access(format('%s/%s/../%s.jpg', current_setting('t.co'), current_setting('t.x'), current_setting('t.p1')), false), '../가 들어가면 거짓');
select ok(not private.photo_object_access(format('%s/%s.jpg', current_setting('t.co'), current_setting('t.x')), false), '접두사가 모자란 이름은 오류 없이 거짓');
select ok(not private.photo_object_access('', false), '빈 이름은 거짓');

select tests.as_user(current_setting('t.viewer')::uuid);
select ok(private.photo_object_access(current_setting('t.path_p1'), false), 'viewer는 경로를 읽는다');
select ok(not private.photo_object_access(current_setting('t.path_p1'), true), 'viewer는 경로에 쓸 수 없다');

select tests.as_user(current_setting('t.c2')::uuid);
select ok(not private.photo_object_access(current_setting('t.path_p1'), false), 'c2는 남의 상담 경로를 읽을 수 없다');

select tests.as_user(current_setting('t.oowner')::uuid);
select ok(not private.photo_object_access(current_setting('t.path_p1'), false), '타사 사장은 경로를 읽을 수 없다');

-- 5. 저장소 객체: c1은 넣을 수 있고, c2·타사는 42501, 규칙에 안 맞는 이름도 42501
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  format($$insert into storage.objects (bucket_id, name, owner_id) values ('consult-photos', %L, %L)$$,
         format('%s/%s/%s.jpg', current_setting('t.co'), current_setting('t.x'), gen_random_uuid()), current_setting('t.c1')),
  'c1은 규칙에 맞는 이름으로 저장소 객체를 넣는다'
);
select throws_ok(
  format($$insert into storage.objects (bucket_id, name, owner_id) values ('consult-photos', %L, %L)$$,
         format('%s/%s/%s.png', current_setting('t.co'), current_setting('t.x'), gen_random_uuid()), current_setting('t.c1')),
  '42501', null, '규칙에 안 맞는 이름(.png)은 저장소에서 거부된다'
);

select tests.as_user(current_setting('t.c2')::uuid);
select is((select count(*) from storage.objects where bucket_id = 'consult-photos' and name like current_setting('t.co') || '/' || current_setting('t.x') || '/%'), 0::bigint, 'c2는 남의 상담 저장소 객체를 0건 본다');
select throws_ok(
  format($$insert into storage.objects (bucket_id, name, owner_id) values ('consult-photos', %L, %L)$$,
         format('%s/%s/%s.jpg', current_setting('t.co'), current_setting('t.x'), gen_random_uuid()), current_setting('t.c2')),
  '42501', null, 'c2는 남의 상담 경로에 저장소 객체를 넣을 수 없다'
);

select tests.as_user(current_setting('t.oowner')::uuid);
select throws_ok(
  format($$insert into storage.objects (bucket_id, name, owner_id) values ('consult-photos', %L, %L)$$,
         format('%s/%s/%s.jpg', current_setting('t.co'), current_setting('t.x'), gen_random_uuid()), current_setting('t.oowner')),
  '42501', null, '타사 사장은 저장소 객체를 넣을 수 없다'
);

-- 6. 메모: 사진 있는 날짜에만 넣는다. 501자는 거부, 고치면 version이 오르고 updated_by는 DB가 정한다.
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  $$insert into public.consult_photo_notes (consult_id, day, memo) values (current_setting('t.x')::uuid, current_setting('t.today')::date, '현장 메모')$$,
  '사진이 있는 날짜에 메모를 넣는다'
);
select is((select version from public.consult_photo_notes where consult_id = current_setting('t.x')::uuid), 1, '새 메모의 version은 1이다');
select is((select updated_by from public.consult_photo_notes where consult_id = current_setting('t.x')::uuid), current_setting('t.c1')::uuid, '새 메모의 updated_by는 DB가 정한다');
select throws_ok(
  $$insert into public.consult_photo_notes (consult_id, day, memo) values (current_setting('t.x')::uuid, current_setting('t.today')::date - 1, '없는 날')$$,
  'P0001', 'conflict', '사진 없는 날짜의 메모는 conflict'
);
select throws_ok(
  $$update public.consult_photo_notes set memo = repeat('가', 501) where consult_id = current_setting('t.x')::uuid$$,
  '23514', null, '메모 501자는 거부된다'
);
select throws_ok(
  $$update public.consult_photo_notes set memo = '고침', version = 9 where consult_id = current_setting('t.x')::uuid$$,
  '42501', null, 'version을 직접 고칠 수 없다'
);
select throws_ok(
  $$update public.consult_photo_notes set memo = '고침', updated_by = current_setting('t.c2')::uuid where consult_id = current_setting('t.x')::uuid$$,
  '42501', null, 'updated_by를 직접 고칠 수 없다'
);
select lives_ok(
  $$update public.consult_photo_notes set memo = '현장 메모 2' where consult_id = current_setting('t.x')::uuid$$,
  '메모를 고칠 수 있다'
);
select is((select version from public.consult_photo_notes where consult_id = current_setting('t.x')::uuid), 2, '고치면 version이 1 오른다');

-- 7. 중지 업체: 읽기는 되고 쓰기는 거부된다
select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select ok(exists (select 1 from public.consult_photos where id = current_setting('t.p1')::uuid), '중지 업체도 사진은 읽는다');
select throws_ok(
  $$insert into public.consult_photos (consult_id, width, height) values (current_setting('t.x')::uuid, 1, 1)$$,
  '42501', null, '중지 업체는 넣을 수 없다'
);
select ok(not private.photo_object_access(current_setting('t.path_p1'), true), '중지 업체는 저장소에도 쓸 수 없다');
select ok(private.photo_object_access(current_setting('t.path_p1'), false), '중지 업체도 저장소는 읽는다');
select tests.as_service();
update public.tenants set status = 'active' where id = current_setting('t.co')::uuid;

-- 8. 서명 상담: 넣기가 된다
select tests.as_service();
update public.consults set status = 'signed' where id = current_setting('t.s')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  format($$insert into public.consult_photos (id, consult_id, width, height) values (%L, %L, 1, 1)$$, current_setting('t.ps'), current_setting('t.s')),
  '서명 상담에는 사진을 넣는다'
);
select ok(private.photo_object_access(current_setting('t.path_ps'), true), '서명 상담 경로에는 쓸 수 있다');

-- 9. 종료 상담: 사진 넣기·지우기와 메모 쓰기는 consult_closed, 읽기는 된다
select tests.as_service();
insert into public.consult_photos (id, tenant_id, consult_id, width, height, created_by)
values (current_setting('t.py')::uuid, current_setting('t.co')::uuid, current_setting('t.y')::uuid, 1, 1, current_setting('t.c1')::uuid);
insert into public.consult_photo_notes (tenant_id, consult_id, day, memo, updated_by)
values (current_setting('t.co')::uuid, current_setting('t.y')::uuid, current_setting('t.today')::date, '종료 전 메모', current_setting('t.c1')::uuid);
update public.consults set status = 'closed' where id = current_setting('t.y')::uuid;

select tests.as_user(current_setting('t.c1')::uuid);
select is((select count(*) from public.consult_photos where consult_id = current_setting('t.y')::uuid), 1::bigint, '종료 상담의 사진은 읽는다');
select is((select count(*) from public.consult_photo_notes where consult_id = current_setting('t.y')::uuid), 1::bigint, '종료 상담의 메모는 읽는다');
select throws_ok(
  $$insert into public.consult_photos (consult_id, width, height) values (current_setting('t.y')::uuid, 1, 1)$$,
  'P0001', 'consult_closed', '종료 상담에는 사진을 넣을 수 없다'
);
select throws_ok(
  $$delete from public.consult_photos where id = current_setting('t.py')::uuid$$,
  'P0001', 'consult_closed', '종료 상담의 사진은 지울 수 없다'
);
select throws_ok(
  $$update public.consult_photo_notes set memo = '고침' where consult_id = current_setting('t.y')::uuid$$,
  'P0001', 'consult_closed', '종료 상담의 메모는 고칠 수 없다'
);
select throws_ok(
  $$delete from public.consult_photo_notes where consult_id = current_setting('t.y')::uuid$$,
  'P0001', 'consult_closed', '종료 상담의 메모는 지울 수 없다'
);
select ok(not private.photo_object_access(current_setting('t.path_py'), true), '종료 상담은 저장소에 쓸 수 없다');
select ok(private.photo_object_access(current_setting('t.path_py'), false), '종료 상담은 저장소를 읽는다');

-- 9-1. 종료 상담의 지우기 판정: 행이 있으면 거짓, 행이 없고 본인 파일이면 참, 남의 파일이면 거짓
select ok(not private.photo_object_deletable(current_setting('t.path_py'), current_setting('t.c1')), '종료 상담: 행이 있으면 본인 파일도 지울 수 없다');
select ok(private.photo_object_deletable(current_setting('t.path_pyn'), current_setting('t.c1')), '종료 상담: 행이 없는 본인 파일은 지울 수 있다');
select ok(not private.photo_object_deletable(current_setting('t.path_pyn'), current_setting('t.c2')), '종료 상담: 남이 올린 파일은 지울 수 없다');
select ok(not private.photo_object_deletable(current_setting('t.path_pyn'), null), '종료 상담: 올린 사람이 비어 있는 파일은 지울 수 없다');

-- 10. 삭제 상담: 사진·메모는 0행, 저장소 읽기·쓰기 모두 거짓
select tests.as_service();
insert into public.consult_photos (id, tenant_id, consult_id, width, height, created_by)
values (current_setting('t.pd')::uuid, current_setting('t.co')::uuid, current_setting('t.d')::uuid, 1, 1, current_setting('t.c1')::uuid);
insert into public.consult_photo_notes (tenant_id, consult_id, day, memo, updated_by)
values (current_setting('t.co')::uuid, current_setting('t.d')::uuid, current_setting('t.today')::date, '삭제 전 메모', current_setting('t.c1')::uuid);
update public.consults set deleted_at = now() where id = current_setting('t.d')::uuid;

select tests.as_user(current_setting('t.c1')::uuid);
select is((select count(*) from public.consult_photos where consult_id = current_setting('t.d')::uuid), 0::bigint, '삭제 상담의 사진은 0건이다');
select is((select count(*) from public.consult_photo_notes where consult_id = current_setting('t.d')::uuid), 0::bigint, '삭제 상담의 메모는 0건이다');
select ok(not private.photo_object_access(current_setting('t.path_pd'), false), '삭제 상담의 저장소는 읽을 수 없다');
select ok(not private.photo_object_access(current_setting('t.path_pd'), true), '삭제 상담의 저장소에는 쓸 수 없다');

-- 11. 지우기: 그 날짜의 마지막 사진을 지우면 메모도 지워지고, 한 장이 남으면 메모는 남는다
select tests.as_service();
insert into public.consult_photos (id, tenant_id, consult_id, width, height, created_by)
values (current_setting('t.pk')::uuid, current_setting('t.co')::uuid, current_setting('t.k')::uuid, 1, 1, current_setting('t.c1')::uuid);
insert into public.consult_photos (id, tenant_id, consult_id, width, height, created_by)
values (current_setting('t.pl1')::uuid, current_setting('t.co')::uuid, current_setting('t.l')::uuid, 1, 1, current_setting('t.c1')::uuid),
       (current_setting('t.pl2')::uuid, current_setting('t.co')::uuid, current_setting('t.l')::uuid, 1, 1, current_setting('t.c1')::uuid);
insert into public.consult_photo_notes (tenant_id, consult_id, day, memo, updated_by)
values (current_setting('t.co')::uuid, current_setting('t.k')::uuid, current_setting('t.today')::date, 'K 메모', current_setting('t.c1')::uuid),
       (current_setting('t.co')::uuid, current_setting('t.l')::uuid, current_setting('t.today')::date, 'L 메모', current_setting('t.c1')::uuid);

select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  $$delete from public.consult_photos where id = current_setting('t.pk')::uuid$$,
  '마지막 사진은 지울 수 있다'
);
select is((select count(*) from public.consult_photo_notes where consult_id = current_setting('t.k')::uuid), 0::bigint, '그 날짜의 마지막 사진을 지우면 메모도 지워진다');
select lives_ok(
  $$delete from public.consult_photos where id = current_setting('t.pl1')::uuid$$,
  '한 장이 남는 사진은 지울 수 있다'
);
select is((select count(*) from public.consult_photo_notes where consult_id = current_setting('t.l')::uuid), 1::bigint, '사진이 한 장 남으면 메모는 남는다');

-- 12. 저장소 지우기 판정(정의된 함수로 시험한다): 행이 있는 사진의 파일은 누구도 지울 수 없다(같은 경로에 다른 그림을 올리는 바꿔치기 방지)
select tests.as_user(current_setting('t.c1')::uuid);
select ok(not private.photo_object_deletable(current_setting('t.path_p1'), current_setting('t.c1')), '쓰기 가능한 사람도 행이 있는 파일은 지울 수 없다');

-- 12-1. 날짜 메모 갱신: 수정자와 수정 시각은 DB가 정한다. 중지 업체는 0행이고 오류가 없다. 남이 올린 파일도 쓸 수 있는 사람은 지울 수 있다.
select tests.as_service();
select set_config('t.m', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.pm', gen_random_uuid()::text, true);
select set_config('t.pc2', gen_random_uuid()::text, true);
select set_config('t.pc2n', gen_random_uuid()::text, true);
select set_config('t.path_pc2', pg_temp.photo_path(current_setting('t.co')::uuid, current_setting('t.m')::uuid, current_setting('t.pc2')::uuid), true);
select set_config('t.path_pc2n', pg_temp.photo_path(current_setting('t.co')::uuid, current_setting('t.m')::uuid, current_setting('t.pc2n')::uuid), true);

select tests.as_service();
insert into public.consult_photos (id, tenant_id, consult_id, width, height, created_by) values
  (current_setting('t.pm')::uuid, current_setting('t.co')::uuid, current_setting('t.m')::uuid, 1, 1, current_setting('t.c1')::uuid),
  (current_setting('t.pc2')::uuid, current_setting('t.co')::uuid, current_setting('t.m')::uuid, 1, 1, current_setting('t.c2')::uuid);
insert into public.consult_photo_notes (tenant_id, consult_id, day, memo, updated_at) values
  (current_setting('t.co')::uuid, current_setting('t.m')::uuid, current_setting('t.today')::date, 'M 메모', '2000-01-01 00:00:00+00');

select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  $$update public.consult_photo_notes set memo = 'M 메모 2' where consult_id = current_setting('t.m')::uuid$$,
  '메모를 고칠 수 있다(수정 시각 검사용)'
);
select is((select updated_by from public.consult_photo_notes where consult_id = current_setting('t.m')::uuid), current_setting('t.c1')::uuid, '고친 뒤 updated_by는 호출자다');
select ok(
  (select updated_at from public.consult_photo_notes where consult_id = current_setting('t.m')::uuid) > '2000-01-01 00:00:00+00'::timestamptz,
  '고친 뒤 updated_at은 DB가 다시 정한 값이다'
);

select ok(not private.photo_object_deletable(current_setting('t.path_pc2'), current_setting('t.c2')), '행이 있으면 남이 올린 파일은 지울 수 없다');
select ok(private.photo_object_deletable(current_setting('t.path_pc2n'), current_setting('t.c2')), '쓸 수 있는 사람은 남이 올린 행 없는 파일도 지울 수 있다');
select lives_ok(
  $$delete from public.consult_photos where id = current_setting('t.pc2')::uuid$$,
  '행을 먼저 지운다'
);
select ok(private.photo_object_deletable(current_setting('t.path_pc2'), current_setting('t.c2')), '행을 지운 뒤에는 쓸 수 있는 사람이 남이 올린 파일을 지울 수 있다');

select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  $$delete from public.consult_photos where id = current_setting('t.pm')::uuid$$,
  '중지 업체: 사진 지우기는 오류 없이 0행이다'
);
select lives_ok(
  $$update public.consult_photo_notes set memo = '중지 고침' where consult_id = current_setting('t.m')::uuid$$,
  '중지 업체: 메모 고치기는 오류 없이 0행이다'
);
select lives_ok(
  $$delete from public.consult_photo_notes where consult_id = current_setting('t.m')::uuid$$,
  '중지 업체: 메모 지우기는 오류 없이 0행이다'
);
select tests.as_service();
update public.tenants set status = 'active' where id = current_setting('t.co')::uuid;
select is((select count(*) from public.consult_photos where id = current_setting('t.pm')::uuid), 1::bigint, '중지 업체: 사진은 그대로 남는다');
select is((select memo from public.consult_photo_notes where consult_id = current_setting('t.m')::uuid), 'M 메모 2', '중지 업체: 메모 내용은 그대로다');
select is((select count(*) from public.consult_photo_notes where consult_id = current_setting('t.m')::uuid), 1::bigint, '중지 업체: 메모 행은 그대로 남는다');

-- 12-2. 메모 길이: 저장되는 값은 앞뒤 공백을 뺀 뒤 500자 이하다. 공백만 있는 메모는 거부된다.
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  $$update public.consult_photo_notes set memo = repeat(' ', 10) || repeat('가', 500) || repeat(' ', 10) where consult_id = current_setting('t.m')::uuid$$,
  '앞뒤 공백을 빼면 500자인 메모는 넣을 수 있다'
);
select is((select char_length(memo) from public.consult_photo_notes where consult_id = current_setting('t.m')::uuid), 500, '저장된 메모는 앞뒤 공백을 뺀 500자다');
select throws_ok(
  $$update public.consult_photo_notes set memo = repeat(' ', 20) where consult_id = current_setting('t.m')::uuid$$,
  '23514', null, '공백만 있는 메모는 거부된다'
);
select throws_ok(
  $$update public.consult_photo_notes set memo = E'\t\r\n ' where consult_id = current_setting('t.m')::uuid$$,
  '23514', null, '탭·줄바꿈만 있는 메모는 거부된다'
);
select lives_ok(
  $$update public.consult_photo_notes set memo = E'\t 메모 \n' where consult_id = current_setting('t.m')::uuid$$,
  '앞뒤 탭·줄바꿈이 있는 메모는 넣을 수 있다'
);
select is((select memo from public.consult_photo_notes where consult_id = current_setting('t.m')::uuid), '메모', '저장되는 메모는 탭·줄바꿈도 뺀 값이다');

-- 12-2b. 사진 크기 상한: 긴 변은 사진 줄이기 상한(2000)보다 충분히 큰 4000까지만 받는다
select throws_ok(
  $$insert into public.consult_photos (consult_id, width, height) values (current_setting('t.m')::uuid, 4001, 1)$$,
  '23514', null, '가로 4001은 거부된다'
);
select throws_ok(
  $$insert into public.consult_photos (consult_id, width, height) values (current_setting('t.m')::uuid, 1, 4001)$$,
  '23514', null, '세로 4001은 거부된다'
);
select lives_ok(
  $$insert into public.consult_photos (consult_id, width, height) values (current_setting('t.m')::uuid, 4000, 4000)$$,
  '가로·세로 4000은 받는다'
);

-- 12-2c. 같은 이름으로 다시 올리면 거부된다(덮어쓰기 없음): 이름은 유일하고 고치기 정책이 없다
select tests.as_service();
insert into storage.objects (bucket_id, name, owner_id)
values ('consult-photos', format('%s/%s/11111111-1111-1111-1111-111111111111.jpg', current_setting('t.co'), current_setting('t.m')), current_setting('t.c1'));
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  format($$insert into storage.objects (bucket_id, name, owner_id) values ('consult-photos', %L, %L)$$,
         format('%s/%s/11111111-1111-1111-1111-111111111111.jpg', current_setting('t.co'), current_setting('t.m')), current_setting('t.c1')),
  '23505', null, '같은 이름의 저장소 객체는 다시 올릴 수 없다(덮어쓰기 없음)'
);

-- 12-3. 저장소 폴더 상한: 상담 폴더(업체/상담/)에 파일이 400개면 새 파일을 넣을 수 없다. 다른 상담 폴더는 영향이 없다.
select tests.as_service();
insert into storage.objects (bucket_id, name, owner_id)
select 'consult-photos', format('%s/%s/%s.jpg', current_setting('t.co'), current_setting('t.x'), gen_random_uuid()), current_setting('t.c1')
from generate_series(1, 399 - (
  select count(*)::int from storage.objects
  where bucket_id = 'consult-photos' and starts_with(name, format('%s/%s/', current_setting('t.co'), current_setting('t.x')))));
select is(
  (select count(*) from storage.objects where bucket_id = 'consult-photos' and starts_with(name, format('%s/%s/', current_setting('t.co'), current_setting('t.x')))),
  399::bigint, '상담 폴더에 파일이 399개 있다'
);
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  format($$insert into storage.objects (bucket_id, name, owner_id) values ('consult-photos', %L, %L)$$,
         format('%s/%s/%s.jpg', current_setting('t.co'), current_setting('t.x'), gen_random_uuid()), current_setting('t.c1')),
  '399개일 때는 한 개 더 넣을 수 있다(400개가 된다)'
);
select throws_ok(
  format($$insert into storage.objects (bucket_id, name, owner_id) values ('consult-photos', %L, %L)$$,
         format('%s/%s/%s.jpg', current_setting('t.co'), current_setting('t.x'), gen_random_uuid()), current_setting('t.c1')),
  '42501', null, '400개가 있으면 넣을 수 없다'
);
select lives_ok(
  format($$insert into storage.objects (bucket_id, name, owner_id) values ('consult-photos', %L, %L)$$,
         format('%s/%s/%s.jpg', current_setting('t.co'), current_setting('t.m'), gen_random_uuid()), current_setting('t.c1')),
  '다른 상담 폴더는 상한의 영향을 받지 않는다'
);
-- 12-4. 폴더 세기는 상담 폴더 하나만 센다: 옆 상담 폴더(m)가 400개여도 빈 상담 폴더(z)에는 넣을 수 있다
select tests.as_service();
select set_config('t.z', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
insert into storage.objects (bucket_id, name, owner_id)
select 'consult-photos', format('%s/%s/%s.jpg', current_setting('t.co'), current_setting('t.m'), gen_random_uuid()), current_setting('t.c1')
from generate_series(1, 400 - (
  select count(*)::int from storage.objects
  where bucket_id = 'consult-photos' and starts_with(name, format('%s/%s/', current_setting('t.co'), current_setting('t.m')))));
select tests.as_user(current_setting('t.c1')::uuid);
select ok(not private.photo_folder_has_room(format('%s/%s/%s.jpg', current_setting('t.co'), current_setting('t.m'), gen_random_uuid())), '옆 상담 폴더가 400개면 그 폴더에는 넣을 수 없다');
select ok(private.photo_folder_has_room(format('%s/%s/%s.jpg', current_setting('t.co'), current_setting('t.z'), gen_random_uuid())), '옆 폴더가 가득 차도 빈 상담 폴더에는 넣을 수 있다');

-- 13. 정책 구조: consult-photos 버킷과 객체 정책
select tests.as_service();
select is((select public from storage.buckets where id = 'consult-photos'), false, '버킷은 비공개다');
select is((select file_size_limit from storage.buckets where id = 'consult-photos'), 5242880::bigint, '파일당 5MB 제한');
select ok((select allowed_mime_types from storage.buckets where id = 'consult-photos') = array['image/jpeg'], 'image/jpeg만 허용한다');
select ok(
  not exists (
    select 1 from pg_policies
    where schemaname = 'storage' and tablename = 'objects' and cmd in ('UPDATE', 'ALL')
      and (coalesce(qual, '') like '%consult-photos%' or coalesce(with_check, '') like '%consult-photos%')
  ),
  'consult-photos 객체에는 고치기 정책이 없다'
);

-- 14. 작성자가 상담을 못 보게 된 뒤: 행이 있으면 거짓, 행을 지우면 본인 파일은 참
select tests.as_user(current_setting('t.c2')::uuid);
select lives_ok(
  $$insert into public.consult_photos (id, consult_id, width, height) values (current_setting('t.pw')::uuid, current_setting('t.w')::uuid, 1, 1)$$,
  'c2는 자기 상담에 사진을 넣는다'
);
select tests.as_service();
delete from public.memberships where tenant_id = current_setting('t.co')::uuid and user_id = current_setting('t.c2')::uuid;
select tests.as_user(current_setting('t.c2')::uuid);
select ok(not private.photo_object_deletable(current_setting('t.path_pw'), current_setting('t.c2')), '상담을 못 보게 돼도 행이 있으면 지울 수 없다');
select tests.as_service();
delete from public.consult_photos where id = current_setting('t.pw')::uuid;
select tests.as_user(current_setting('t.c2')::uuid);
select ok(private.photo_object_deletable(current_setting('t.path_pw'), current_setting('t.c2')), '상담을 못 보게 된 뒤에도 행이 없는 본인 파일은 지울 수 있다');

select * from finish();
rollback;
