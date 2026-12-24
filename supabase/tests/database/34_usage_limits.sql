-- 상담·견적안·사진 파일 상한 (0031)
-- 상담: 1인 24시간 100건, 업체 24시간 1,000건. 견적안: 상담당 50건, 1인 24시간 300건.
-- 사진 파일: 1인 24시간 1,000개, 업체 총 700MB.
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.owner', tests.make_user('lim-owner@lim.test')::text, true);
select set_config('t.c1', tests.make_user('lim-c1@lim.test')::text, true);
select set_config('t.c2', tests.make_user('lim-c2@lim.test')::text, true);
select set_config('t.oowner', tests.make_user('lim-other@lim.test')::text, true);
insert into public.tenants (name, slug) values ('상한 업체', 'lim-co'), ('상한 타사', 'lim-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'lim-co'), true);
select set_config('t.other', (select id::text from public.tenants where slug = 'lim-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.c2')::uuid, 'counselor'),
  (current_setting('t.other')::uuid, current_setting('t.oowner')::uuid, 'owner');

create function pg_temp.seed_consults(p_tenant text, p_by text, p_n integer, p_at timestamptz default now()) returns void
language sql
as $$
  insert into public.consults (tenant_id, customer_name, created_by, created_at)
  select p_tenant::uuid, 'seed', p_by::uuid, p_at from generate_series(1, p_n)
$$;
create function pg_temp.new_consult() returns uuid
language sql
as $$ insert into public.consults (customer_name) values ('새 상담') returning id $$;
grant execute on function pg_temp.new_consult() to authenticated;

-- 1. 상담: 1인 24시간 100건
select pg_temp.seed_consults(current_setting('t.co'), current_setting('t.c1'), 99);
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok('select pg_temp.new_consult()', '100번째 상담은 만든다');
select throws_ok('select pg_temp.new_consult()', 'P0001', 'consult_limit', '101번째는 거부한다');

select tests.as_user(current_setting('t.c2')::uuid);
select lives_ok('select pg_temp.new_consult()', '한 사람이 상한이어도 동료는 만든다');
select throws_ok(
  $$insert into public.consults (customer_name) select 'bulk' from generate_series(1, 100)$$,
  'P0001', 'consult_limit', '한 문장으로 여러 건을 넣어도 상한을 넘지 못한다');
select tests.as_user(current_setting('t.oowner')::uuid);
select lives_ok('select pg_temp.new_consult()', '다른 업체는 영향이 없다');

select tests.as_service();
update public.consults set deleted_at = now() where created_by = current_setting('t.c1')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok('select pg_temp.new_consult()', 'P0001', 'consult_limit', '지운 상담도 센다');
select tests.as_service();
update public.consults set created_at = now() - interval '25 hours' where created_by = current_setting('t.c1')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok('select pg_temp.new_consult()', '24시간이 지난 상담은 세지 않는다');

-- 2. 상담: 업체 24시간 1,000건
select tests.as_service();
select lives_ok(
  format('select pg_temp.seed_consults(%L, %L, 1000)', current_setting('t.co'), gen_random_uuid()),
  '로그인 사용자가 아닌 입력(운영 작업)은 제한하지 않는다');
select tests.as_user(current_setting('t.c2')::uuid);
select throws_ok('select pg_temp.new_consult()', 'P0001', 'consult_limit', '업체 합계 1,000건이면 거부한다');
select tests.as_user(current_setting('t.oowner')::uuid);
select lives_ok('select pg_temp.new_consult()', '업체 합계 상한도 다른 업체에는 영향이 없다');

-- 권한 없는 호출은 상한이 아니라 42501
select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.c2')::uuid);
select throws_ok('select pg_temp.new_consult()', '42501', null, '중지 업체에는 상한을 알리지 않는다');
select tests.as_service();
update public.tenants set status = 'active' where id = current_setting('t.co')::uuid;

-- 3. 견적안: 상담당 50건
select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.y', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);

create function pg_temp.seed_quotes(p_consult text, p_by text, p_n integer, p_at timestamptz default now()) returns void
language sql
as $$
  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by, created_at)
  select current_setting('t.co')::uuid, p_consult::uuid, current_setting('t.pv')::uuid,
         '{"doors":[],"areaId":null,"custom":[],"discountPct":0}', p_by::uuid, p_at
  from generate_series(1, p_n)
$$;
create function pg_temp.new_quote(p_consult text) returns uuid
language sql
as $$
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (p_consult::uuid, current_setting('t.pv')::uuid, '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')
  returning id
$$;
grant execute on function pg_temp.new_quote(text) to authenticated;

select pg_temp.seed_quotes(current_setting('t.x'), current_setting('t.c1'), 49);
select tests.as_user(current_setting('t.c1')::uuid);
select set_config('t.q', pg_temp.new_quote(current_setting('t.x'))::text, true);
select throws_ok(format('select pg_temp.new_quote(%L)', current_setting('t.x')), 'P0001', 'quote_limit', '상담의 51번째 견적안은 거부한다');
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(format('select pg_temp.new_quote(%L)', current_setting('t.x')), 'P0001', 'quote_limit', '상담 상한은 누가 넣어도 같다');
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(format('select pg_temp.new_quote(%L)', current_setting('t.y')), '다른 상담에는 만든다');
select tests.as_user(current_setting('t.c2')::uuid);
select throws_ok(format('select pg_temp.new_quote(%L)', current_setting('t.x')), '42501', null, '쓸 수 없는 상담에는 상한을 알리지 않는다');

-- 재견적도 같은 상한
select tests.as_service();
update public.quotes set status = 'signed' where id = current_setting('t.q')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(format('select public.quote_requote(%L)', current_setting('t.q')), 'P0001', 'quote_limit', '재견적도 상담 상한을 넘지 못한다');
select lives_ok(
  format('delete from public.quotes where id = (select id from public.quotes where consult_id = %L and status = %L limit 1)', current_setting('t.x'), 'draft'),
  '초안을 지운다');
select lives_ok(format('select pg_temp.new_quote(%L)', current_setting('t.x')), '지우면 다시 만든다');

-- 4. 견적안: 1인 24시간 300건 (지금까지 c1이 만든 것은 51건)
select tests.as_service();
select pg_temp.seed_quotes(tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text,
                           current_setting('t.c1'), 49)
from generate_series(1, 5);
select set_config('t.z', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select pg_temp.seed_quotes(current_setting('t.z'), current_setting('t.c1'), 3);
select is((select count(*) from public.quotes where created_by = current_setting('t.c1')::uuid), 299::bigint, 'c1의 견적안 299건');
select set_config('t.w', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c2')::uuid)::text, true);
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(format('select pg_temp.new_quote(%L)', current_setting('t.z')), '300번째는 만든다');
select throws_ok(format('select pg_temp.new_quote(%L)', current_setting('t.z')), 'P0001', 'quote_limit', '301번째는 거부한다');
select tests.as_user(current_setting('t.c2')::uuid);
select lives_ok(format('select pg_temp.new_quote(%L)', current_setting('t.w')), '동료는 만든다');
select tests.as_service();
update public.quotes set created_at = now() - interval '25 hours'
where consult_id = current_setting('t.z')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(format('select pg_temp.new_quote(%L)', current_setting('t.z')), '24시간이 지난 견적안은 세지 않는다');

-- 5. 사진 파일: 1인 24시간 1,000개
select tests.as_service();
create function pg_temp.path(p_consult text) returns text
language sql
as $$ select format('%s/%s/%s.jpg', current_setting('t.co'), p_consult, gen_random_uuid()) $$;
create function pg_temp.seed_files(p_by text, p_n integer, p_size bigint, p_at timestamptz default now()) returns void
language sql
as $$
  insert into storage.objects (bucket_id, name, owner_id, metadata, created_at)
  select 'consult-photos', pg_temp.path(gen_random_uuid()::text), p_by, jsonb_build_object('size', p_size), p_at
  from generate_series(1, p_n)
$$;
create function pg_temp.upload(p_consult text) returns void
language sql
as $$
  insert into storage.objects (bucket_id, name, owner_id) values ('consult-photos', pg_temp.path(p_consult), auth.uid()::text)
$$;
grant execute on function pg_temp.path(text), pg_temp.upload(text) to authenticated;

select pg_temp.seed_files(current_setting('t.c1'), 999, 1);
select pg_temp.seed_files(current_setting('t.c1'), 5, 1, now() - interval '25 hours');
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(format('select pg_temp.upload(%L)', current_setting('t.x')), '1,000번째 파일은 올린다(24시간 지난 파일은 세지 않는다)');
select throws_ok(format('select pg_temp.upload(%L)', current_setting('t.x')), '42501', 'photo_storage_limit', '1,001번째는 거부한다');
select tests.as_user(current_setting('t.c2')::uuid);
select lives_ok(format('select pg_temp.upload(%L)', current_setting('t.w')), '한 사람이 상한이어도 동료는 올린다');

-- 6. 사진 파일: 업체 총 700MB (734,003,200바이트). 지금까지 1,004바이트
select tests.as_service();
select pg_temp.seed_files(current_setting('t.owner'), 1, 734003200 - 1004 - 100);
select lives_ok(format('select pg_temp.seed_files(%L, 1, 100)', current_setting('t.c2')), '정확히 700MB까지는 들어간다');
select throws_ok(format('select pg_temp.seed_files(%L, 1, 1)', current_setting('t.c2')), '42501', 'photo_storage_limit', '1바이트라도 넘으면 거부한다(올린 뒤 저장 단계)');
select tests.as_user(current_setting('t.c2')::uuid);
select throws_ok(format('select pg_temp.upload(%L)', current_setting('t.w')), '42501', 'photo_storage_limit', '가득 차면 크기를 모르는 올리기 검사도 거부한다');
select tests.as_service();
select throws_ok(
  $$insert into storage.objects (bucket_id, name, owner_id)
    select bucket_id, name, owner_id from storage.objects where bucket_id = 'consult-photos' limit 1$$,
  '23505', null, '이미 있는 파일은 상한이 아니라 중복으로 알린다');
select lives_ok(
  format($$insert into storage.objects (bucket_id, name, owner_id, metadata) values ('consult-photos', %L, %L, '{"size": 100}')$$,
         format('%s/%s/%s.jpg', current_setting('t.other'), gen_random_uuid(), gen_random_uuid()), current_setting('t.oowner')),
  '다른 업체는 영향이 없다');

select * from finish();
rollback;
