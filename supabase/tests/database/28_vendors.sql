-- 거래처 표와 저장·목록 (0027)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.owner', tests.make_user('vd-owner@vd.test')::text, true);
select set_config('t.adm', tests.make_user('vd-adm@vd.test')::text, true);
select set_config('t.c1', tests.make_user('vd-c1@vd.test')::text, true);
select set_config('t.st', tests.make_user('vd-staff@vd.test')::text, true);
select set_config('t.fin', tests.make_user('vd-fin@vd.test')::text, true);
select set_config('t.bo', tests.make_user('vd-bowner@vd.test')::text, true);
insert into public.tenants (name, slug) values ('거래처 업체', 'vd-co'), ('거래처 타사', 'vd-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'vd-co'), true);
select set_config('t.co2', (select id::text from public.tenants where slug = 'vd-other'), true);
insert into public.memberships (tenant_id, user_id, role, perms) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner', '{}'),
  (current_setting('t.co')::uuid, current_setting('t.adm')::uuid, 'admin', '{}'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor', '{}'),
  (current_setting('t.co')::uuid, current_setting('t.st')::uuid, 'staff', '{}'),
  (current_setting('t.co')::uuid, current_setting('t.fin')::uuid, 'staff', '{"finance":true}'),
  (current_setting('t.co2')::uuid, current_setting('t.bo')::uuid, 'owner', '{}');

-- 고정 id (화면이 만드는 값)
select set_config('t.v1', 'a0000000-0000-4000-8000-000000000001', true);
select set_config('t.v2', 'a0000000-0000-4000-8000-000000000002', true);
select set_config('t.v3', 'a0000000-0000-4000-8000-000000000003', true);
select set_config('t.vx', 'a0000000-0000-4000-8000-000000000009', true);

create function pg_temp.save(p_id text, p_version integer, p_name text, p_kind text default 'supplier',
                             p_memo text default '', p_active boolean default true) returns uuid
language sql
as $$
  select public.vendor_save(current_setting(p_id)::uuid, p_version, p_name, p_kind, p_memo, p_active)
$$;
grant execute on function pg_temp.save(text, integer, text, text, text, boolean) to authenticated;

create function pg_temp.v(p_id text) returns jsonb
language sql
as $$
  select e from jsonb_array_elements(public.vendor_list()) e where e ->> 'id' = current_setting(p_id)
$$;
grant execute on function pg_temp.v(text) to authenticated;

-- 1. 권한
select ok(not has_function_privilege('anon', 'public.vendor_list()', 'execute'), 'anon은 목록을 못 부른다');
select ok(not has_function_privilege('anon', 'public.vendor_save(uuid,integer,text,text,text,boolean,jsonb)', 'execute'), 'anon은 저장을 못 부른다');

select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok('select * from private.vendors', '42501', null, '표는 직접 못 읽는다');

-- 2. 만들기와 재호출
select is(pg_temp.save('t.v1', null, '  가자재 '), current_setting('t.v1')::uuid, '만들면 그 id를 돌려준다');
select is(pg_temp.v('t.v1') - 'id',
  '{"name":"가자재","kind":"supplier","memo":"","active":true,"version":1,"bizNo":"","ownerName":"","phone":"","email":"","address":"","payable":0,"receivable":0}'::jsonb,
  '이름은 다듬어 저장하고 잔액은 0');
select is(pg_temp.save('t.v1', null, '가자재'), current_setting('t.v1')::uuid, '같은 id·같은 내용은 성공');
select is(jsonb_array_length(public.vendor_list()), 1, '한 건만 있다');
select throws_ok($$select pg_temp.save('t.v1', null, '다른이름')$$, 'P0001', 'conflict', '같은 id에 다른 내용');
select throws_ok($$select pg_temp.save('t.vx', null, '가자재')$$, 'P0001', 'duplicate_name', '같은 이름');
select is(pg_temp.save('t.v2', null, 'Glass', 'customer', '  메모 ', false), current_setting('t.v2')::uuid, '둘째 거래처');
select is(pg_temp.v('t.v2') ->> 'active', 'true', '새 거래처의 p_active는 무시한다');
select is(pg_temp.v('t.v2') ->> 'memo', '메모', '메모도 다듬는다');
select throws_ok($$select pg_temp.save('t.vx', null, 'glass')$$, 'P0001', 'duplicate_name', '대소문자만 다른 이름');
select throws_ok($$select pg_temp.save('t.vx', null, '   ')$$, 'P0001', 'invalid_input', '빈 이름');
select throws_ok($$select pg_temp.save('t.vx', null, repeat('가', 41))$$, 'P0001', 'invalid_input', '41자 이름');
select throws_ok($$select pg_temp.save('t.vx', null, '새것', 'x')$$, 'P0001', 'invalid_input', '모르는 구분');
select throws_ok($$select pg_temp.save('t.vx', null, '새것', null)$$, 'P0001', 'invalid_input', '구분 없음');
select throws_ok($$select pg_temp.save('t.vx', null, '새것', 'both', repeat('a', 501))$$, 'P0001', 'invalid_input', '501자 메모');
select throws_ok($$select public.vendor_save(null, null, '새것', 'both', '', true)$$, 'P0001', 'invalid_input', 'id 없음');

-- 2-1. 사업자 정보 (0048)
select set_config('t.v4', 'a0000000-0000-4000-8000-000000000004', true);
select is(public.vendor_save(current_setting('t.v4')::uuid, null, '유리상사', 'supplier', '', true,
  '{"bizNo":" 123-45-67891 ","ownerName":"김대표","phone":"02-123-4567","email":"a@b.co.kr","address":"서울"}'::jsonb),
  current_setting('t.v4')::uuid, '사업자 정보와 함께 만든다');
select is(pg_temp.v('t.v4') ->> 'bizNo', '123-45-67891', '앞뒤 공백을 빼고 저장한다');
select is(public.vendor_save(current_setting('t.v4')::uuid, null, '유리상사', 'supplier', '', true), current_setting('t.v4')::uuid, '정보 없이 다시 만들기(옛 화면의 재시도)');
select is(public.vendor_save(current_setting('t.v4')::uuid, 1, '유리상사', 'both', '', true), current_setting('t.v4')::uuid, '6개 인자로 고친다(옛 화면)');
select is(pg_temp.v('t.v4') ->> 'email', 'a@b.co.kr', '정보를 보내지 않으면 그대로 둔다');
select is(public.vendor_save(current_setting('t.v4')::uuid, 2, '유리상사', 'both', '', true, '{"ownerName":"이대표"}'::jsonb),
  current_setting('t.v4')::uuid, '정보를 보내면 통째로 바꾼다');
select is(pg_temp.v('t.v4') ->> 'bizNo', '', '빠진 칸은 비운다');
select throws_ok($$select public.vendor_save(current_setting('t.vx')::uuid, null, '긴대표', 'both', '', true,
  jsonb_build_object('ownerName', repeat('가', 31)))$$, 'P0001', 'invalid_input', '31자 대표자');

-- 3. 수정
select is(pg_temp.save('t.v1', 1, '가자재', 'both', '바꿈'), current_setting('t.v1')::uuid, '수정');
select is(pg_temp.v('t.v1') ->> 'version', '2', 'version이 오른다');
select throws_ok($$select pg_temp.save('t.v1', 1, '가자재')$$, 'P0001', 'conflict', '지난 version');
select throws_ok($$select pg_temp.save('t.vx', 1, '새것')$$, 'P0001', 'not_found', '없는 거래처 수정');
select throws_ok($$select pg_temp.save('t.v1', 2, 'GLASS')$$, 'P0001', 'duplicate_name', '다른 거래처 이름으로 바꾸기');
select is(pg_temp.save('t.v1', 2, '가자재', 'both', '바꿈', false), current_setting('t.v1')::uuid, '사용 중지');
select is(pg_temp.v('t.v1') ->> 'active', 'false', '중지됐다');
select is(public.vendor_list() -> 0 ->> 'name', 'Glass', '사용 중 거래처가 앞');

-- 4. 역할
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok('select public.vendor_list()', 'P0001', 'forbidden', '상담 역할은 못 본다');
select throws_ok($$select pg_temp.save('t.vx', null, '새것')$$, 'P0001', 'forbidden', '상담 역할은 못 쓴다');
select tests.as_user(current_setting('t.st')::uuid);
select throws_ok('select public.vendor_list()', 'P0001', 'forbidden', '시공 역할은 못 본다');
select tests.as_user(current_setting('t.adm')::uuid);
select is(jsonb_array_length(public.vendor_list()), 3, '관리자는 본다');
select tests.as_user(current_setting('t.fin')::uuid);
select is(pg_temp.save('t.v3', null, '다업체', 'both'), current_setting('t.v3')::uuid, '개별 권한으로 쓴다');

-- 5. 업체 격리
select tests.as_user(current_setting('t.bo')::uuid);
select is(public.vendor_list(), '[]'::jsonb, '다른 업체에는 안 보인다');
select throws_ok($$select pg_temp.save('t.v1', 3, '가로채기')$$, 'P0001', 'not_found', '남의 거래처 수정');
select is(pg_temp.save('t.vx', null, '가자재'), current_setting('t.vx')::uuid, '다른 업체의 같은 이름은 된다');

-- 6. 중지 업체
reset role;
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select is(jsonb_array_length(public.vendor_list()), 4, '중지 업체도 읽는다');
select throws_ok($$select pg_temp.save('t.v1', 3, '가자재')$$, 'P0001', 'forbidden', '중지 업체는 못 쓴다');
reset role;
update public.tenants set status = 'active' where id = current_setting('t.co')::uuid;

-- 7. 감사: v1 만들기 1 + 수정 2, v2·v3 만들기 1씩, v4 만들기 1 + 수정 2
select is((select count(*)::integer from public.audit_log
           where tenant_id = current_setting('t.co')::uuid and action = 'vendor.save'), 8, '쓴 것만 남는다');
select ok(not exists (select 1 from public.audit_log where entity = 'vendor' and detail <> '{}'::jsonb),
  '감사 detail에는 아무 내용도 없다');

select * from finish();
rollback;
