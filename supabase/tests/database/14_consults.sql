-- 업체 정보, 상담, 보기·쓰기 범위 (0014)
begin;
select no_plan();

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.owner', tests.make_user('consult-owner@consult.test')::text, true);
select set_config('t.c1', tests.make_user('consult-c1@consult.test')::text, true);
select set_config('t.c2', tests.make_user('consult-c2@consult.test')::text, true);
select set_config('t.staff', tests.make_user('consult-staff@consult.test')::text, true);
select set_config('t.viewer', tests.make_user('consult-viewer@consult.test')::text, true);
select set_config('t.outsider', tests.make_user('consult-outsider@consult.test')::text, true);
select set_config('t.other_owner', tests.make_user('consult-other-owner@consult.test')::text, true);
insert into public.tenants (name, slug) values ('상담 업체', 'consult-co'), ('상담 타사', 'consult-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'consult-co'), true);
select set_config('t.other', (select id::text from public.tenants where slug = 'consult-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'staff'),
  (current_setting('t.co')::uuid, current_setting('t.c2')::uuid, 'staff'),
  (current_setting('t.co')::uuid, current_setting('t.staff')::uuid, 'staff'),
  (current_setting('t.other')::uuid, current_setting('t.other_owner')::uuid, 'owner');
insert into public.memberships (tenant_id, user_id, role, perms) values
  (current_setting('t.co')::uuid, current_setting('t.viewer')::uuid, 'staff', '{"view_all": true}');

-- X: c1이 만든 상담. Y: 사장이 만들고 c2를 담당자로 준 상담.
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
with ins as (
  insert into public.consults (tenant_id, customer_name, created_by, assignee_id)
  values (current_setting('t.co')::uuid, '와이', current_setting('t.owner')::uuid, current_setting('t.c2')::uuid)
  returning id
)
select set_config('t.y', id::text, true) from ins;

-- 1. 생성과 기본값
select tests.as_user(current_setting('t.staff')::uuid);
select lives_ok($$insert into public.consults (customer_name) values ('김고객')$$, '시공팀도 상담을 만든다');
select is((select created_by from public.consults where customer_name = '김고객'), current_setting('t.staff')::uuid, '작성자는 호출자');
select is((select status from public.consults where customer_name = '김고객'), 'open', '새 상담은 open');
select throws_ok($$insert into public.consults (customer_name, created_by) values ('x', gen_random_uuid())$$, '42501', null, '작성자는 지정할 수 없다');
select throws_ok($$insert into public.consults (customer_name) values ('   ')$$, '23514', null, '빈 고객 이름 거부');
select throws_ok($$insert into public.consults (customer_name) values (repeat('가', 61))$$, '23514', null, '고객 이름 61자 거부');

-- 2. 상태·삭제 열은 직접 못 쓴다
select throws_ok($$update public.consults set status = 'closed'$$, '42501', null, '상태는 직접 못 바꾼다');
select throws_ok($$update public.consults set deleted_at = now()$$, '42501', null, '삭제 표시는 직접 못 한다');
select throws_ok($$update public.consults set signed_quote_id = null$$, '42501', null, '서명 견적 연결은 직접 못 바꾼다');

-- 3. 보기 범위
select tests.as_user(current_setting('t.c1')::uuid);
select is((select count(*) from public.consults where id = current_setting('t.x')::uuid), 1::bigint, '작성자는 본다');
select is((select count(*) from public.consults where id = current_setting('t.y')::uuid), 0::bigint, '영업팀은 남의 상담을 못 본다');

select tests.as_user(current_setting('t.c2')::uuid);
select is((select count(*) from public.consults where id = current_setting('t.y')::uuid), 1::bigint, '담당자는 본다');

select tests.as_user(current_setting('t.viewer')::uuid);
select is((select count(*) from public.consults where id in (current_setting('t.x')::uuid, current_setting('t.y')::uuid)), 2::bigint, 'view_all은 전부 본다');

select tests.as_user(current_setting('t.owner')::uuid);
select is((select count(*) from public.consults where id in (current_setting('t.x')::uuid, current_setting('t.y')::uuid)), 2::bigint, '사장은 전부 본다');

select tests.as_user(current_setting('t.outsider')::uuid);
select is((select count(*) from public.consults where id in (current_setting('t.x')::uuid, current_setting('t.y')::uuid)), 0::bigint, '업체 밖 사람은 못 본다');

-- 4. 쓰기 범위와 version
select tests.as_service();
select is((select version from public.consults where id = current_setting('t.x')::uuid), 1, '처음 version 1');

select tests.as_user(current_setting('t.c1')::uuid);
update public.consults set memo = 'm1' where id = current_setting('t.x')::uuid;
select tests.as_service();
select is((select version from public.consults where id = current_setting('t.x')::uuid), 2, '수정하면 version이 오른다');
select is((select memo from public.consults where id = current_setting('t.x')::uuid), 'm1', '작성자는 고친다');

select tests.as_user(current_setting('t.viewer')::uuid);
update public.consults set memo = 'v' where id = current_setting('t.x')::uuid;
select tests.as_service();
select is((select memo from public.consults where id = current_setting('t.x')::uuid), 'm1', 'view_all만 있으면 남의 상담을 못 고친다(0행)');

select tests.as_user(current_setting('t.c2')::uuid);
update public.consults set memo = 'm2' where id = current_setting('t.y')::uuid;
select tests.as_service();
select is((select memo from public.consults where id = current_setting('t.y')::uuid), 'm2', '담당자는 고친다');

-- 5. 담당자는 같은 업체 구성원만
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(
  -- 만들 때는 본인만 담당이라(0050) 바꾸는 쪽으로 확인한다
  format($$update public.consults set assignee_id = %L$$, current_setting('t.other_owner')),
  '23503', null, '다른 업체 사람은 담당자가 될 수 없다');

-- 6. 소프트 삭제된 상담은 안 보인다 (삭제 RPC는 0018 몫, 여기서는 표 상태만 본다)
select tests.as_service();
select set_config('t.z', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
update public.consults set deleted_at = now() where id = current_setting('t.z')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select is((select count(*) from public.consults where id = current_setting('t.z')::uuid), 0::bigint, '소프트 삭제된 상담은 작성자에게도 안 보인다');

-- 7. 업체 정보
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok($$insert into public.tenant_profiles (name, biz_no) values ('아네모네', '123-45-67890')$$, '사장은 업체 정보를 넣는다');
select throws_ok($$update public.tenant_profiles set name = repeat('가', 61)$$, '23514', null, '상호 61자 거부');
select throws_ok($$update public.tenant_profiles set tenant_id = gen_random_uuid()$$, '42501', null, '업체 id는 못 바꾼다');
select throws_ok($$delete from public.tenant_profiles$$, '42501', null, '업체 정보는 지울 수 없다');

select tests.as_user(current_setting('t.staff')::uuid);
select is((select count(*) from public.tenant_profiles), 1::bigint, '구성원은 업체 정보를 읽는다');
update public.tenant_profiles set name = 'x';
select tests.as_service();
select is((select name from public.tenant_profiles where tenant_id = current_setting('t.co')::uuid), '아네모네', '설정 권한 없으면 업체 정보를 못 고친다');

select tests.as_user(current_setting('t.outsider')::uuid);
select is((select count(*) from public.tenant_profiles), 0::bigint, '업체 밖 사람은 업체 정보를 못 본다');

-- 8. 중지 업체: 읽기만
select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;

select tests.as_user(current_setting('t.c1')::uuid);
select is((select count(*) from public.consults where id = current_setting('t.x')::uuid), 1::bigint, '중지 업체도 상담을 읽는다');
select throws_ok($$insert into public.consults (customer_name) values ('x')$$, '42501', null, '중지 업체는 상담을 못 만든다');
update public.consults set memo = 's' where id = current_setting('t.x')::uuid;
select tests.as_service();
select is((select memo from public.consults where id = current_setting('t.x')::uuid), 'm1', '중지 업체는 상담을 못 고친다(0행)');

select tests.as_user(current_setting('t.owner')::uuid);
update public.tenant_profiles set owner_name = '홍길동';
select tests.as_service();
select is((select owner_name from public.tenant_profiles where tenant_id = current_setting('t.co')::uuid), '', '중지 업체는 업체 정보를 못 고친다(0행)');

-- 10. 인덱스: 담당자 외래키(구성원 삭제 시 set null)와 담당자 조건을 인덱스로 찾는다
select ok(exists (
  select 1 from pg_indexes
  where schemaname = 'public' and tablename = 'consults' and indexname = 'consults_assignee_idx'
    and indexdef like '%(tenant_id, assignee_id)%'
    and indexdef like '%WHERE (assignee_id IS NOT NULL)%'
), 'consults(tenant_id, assignee_id) 부분 인덱스가 있다');

-- 9. 함수 권한: 사용자 id를 받는 함수는 authenticated가 직접 부를 수 없다
select ok(not has_function_privilege('authenticated', 'private.consult_access(uuid,uuid,uuid,uuid,boolean)', 'execute'), 'consult_access는 authenticated가 못 부른다');
select ok(not has_function_privilege('authenticated', 'private.user_has_perm(uuid,uuid,text)', 'execute'), 'user_has_perm도 마찬가지');
select ok(has_function_privilege('authenticated', 'private.my_consult_access(uuid,uuid,uuid,boolean)', 'execute'), 'my_consult_access는 authenticated가 부른다(RLS용)');
select is(private.consult_access(null::uuid, current_setting('t.co')::uuid, null::uuid, null::uuid, false), false, 'user id가 null이면 거짓');

select * from finish();
rollback;
