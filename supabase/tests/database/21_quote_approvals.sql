-- 온라인 승인 요청 표와 상담자 쪽 상태 전이 (0021)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할). 17_quote_signing.sql과 같은 구성.
select set_config('t.owner', tests.make_user('appr-owner@appr.test')::text, true);
select set_config('t.c1', tests.make_user('appr-c1@appr.test')::text, true);
select set_config('t.c2', tests.make_user('appr-c2@appr.test')::text, true);
select set_config('t.viewer', tests.make_user('appr-viewer@appr.test')::text, true);
select set_config('t.other_owner', tests.make_user('appr-other-owner@appr.test')::text, true);
insert into public.tenants (name, slug) values ('승인 업체', 'appr-co'), ('승인 타사', 'appr-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'appr-co'), true);
select set_config('t.other', (select id::text from public.tenants where slug = 'appr-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.c2')::uuid, 'counselor'),
  (current_setting('t.other')::uuid, current_setting('t.other_owner')::uuid, 'owner');
insert into public.memberships (tenant_id, user_id, role, perms) values
  (current_setting('t.co')::uuid, current_setting('t.viewer')::uuid, 'staff', '{"view_all": true}');

-- nosign: 상담 작성자(쓰기 범위는 있음)이지만 sign 권한이 없는 상담사
select set_config('t.nosign', tests.make_user('appr-nosign@appr.test')::text, true);
insert into public.memberships (tenant_id, user_id, role, perms) values
  (current_setting('t.co')::uuid, current_setting('t.nosign')::uuid, 'counselor', '{"sign": false}');

select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);

-- 견적안 한 건을 세션 역할에서 만든다(문 목록을 JSON 문자열로 받는다)
create function pg_temp.new_quote(p_consult uuid, p_doors text default '[{"w":900}]') returns uuid
language plpgsql
as $$
declare
  v_id uuid;
begin
  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
  values (current_setting('t.co')::uuid, p_consult, current_setting('t.pv')::uuid,
          format('{"doors":%s,"areaId":null,"custom":[],"discountPct":0}', p_doors)::jsonb,
          current_setting('t.c1')::uuid)
  returning id into v_id;
  return v_id;
end;
$$;

-- Q: c1의 열린 상담, 문 1개 초안(version 1). 승인 요청의 주인공이다.
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.q', pg_temp.new_quote(current_setting('t.x')::uuid)::text, true);

-- Y: 종료할 상담의 견적안. Z: 문 0개 견적안. W: 서명될 견적안.
select set_config('t.y', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.yq', pg_temp.new_quote(current_setting('t.y')::uuid)::text, true);
update public.consults set status = 'closed' where id = current_setting('t.y')::uuid;
select set_config('t.z', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.zq', pg_temp.new_quote(current_setting('t.z')::uuid, '[]')::text, true);
select set_config('t.w', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.wq', pg_temp.new_quote(current_setting('t.w')::uuid)::text, true);

-- 승인 인자 기본값
select set_config('t.snap', '{"input":{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0},"result":{"total":1000}}', true);
select set_config('t.costs', '{"total":600}', true);

-- 승인 요청 호출 도우미(서비스 역할에서만 부른다)
create function pg_temp.approve(p_user uuid, p_quote uuid, p_version integer) returns jsonb
language sql
as $$
  select public.quote_approval_create(p_user, p_quote, p_version, current_setting('t.snap')::jsonb,
                                      current_setting('t.costs')::jsonb, '<html></html>', '{"name":"아네모네"}'::jsonb)
$$;

-- 서명 도우미(W를 서명 상태로 만든다)
create function pg_temp.sign(p_user uuid, p_quote uuid, p_version integer) returns uuid
language sql
as $$
  select public.quote_sign_commit(p_user, p_quote, p_version, '김고객',
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
    current_setting('t.snap')::jsonb, current_setting('t.costs')::jsonb,
    '<html></html>', '{"name":"아네모네"}'::jsonb)
$$;

-- 1. 실행 권한과 표 권한
select ok(not has_function_privilege('anon', 'public.quote_approval_create(uuid,uuid,integer,jsonb,jsonb,text,jsonb)', 'execute'), 'anon은 승인 요청 함수를 못 부른다');
select ok(not has_function_privilege('authenticated', 'public.quote_approval_create(uuid,uuid,integer,jsonb,jsonb,text,jsonb)', 'execute'), 'authenticated는 승인 요청 함수를 못 부른다');
select ok(has_function_privilege('service_role', 'public.quote_approval_create(uuid,uuid,integer,jsonb,jsonb,text,jsonb)', 'execute'), 'service_role만 승인 요청 함수를 부른다');
select ok(has_function_privilege('authenticated', 'public.quote_approval_cancel(uuid)', 'execute'), 'authenticated는 승인 취소를 부른다');
select ok(not has_function_privilege('anon', 'public.quote_approval_cancel(uuid)', 'execute'), 'anon은 승인 취소를 못 부른다');
select ok(not has_function_privilege('service_role', 'public.quote_approval_cancel(uuid)', 'execute'), 'service_role은 승인 취소를 못 부른다');
select ok(has_function_privilege('authenticated', 'public.quote_approval_reissue(uuid)', 'execute'), 'authenticated는 링크 재발급을 부른다');
select ok(not has_function_privilege('anon', 'public.quote_approval_reissue(uuid)', 'execute'), 'anon은 링크 재발급을 못 부른다');
select ok(not has_function_privilege('service_role', 'public.quote_approval_reissue(uuid)', 'execute'), 'service_role은 링크 재발급을 못 부른다');
select ok(not has_column_privilege('authenticated', 'public.quote_approvals', 'token_hash', 'SELECT'), 'authenticated는 token_hash를 못 읽는다');
select ok(not has_column_privilege('authenticated', 'public.quote_approvals', 'costs', 'SELECT'), 'authenticated는 costs를 못 읽는다');
select ok(not has_column_privilege('authenticated', 'public.quote_approvals', 'doc_html', 'SELECT'), 'authenticated는 doc_html을 못 읽는다');
select ok(not has_column_privilege('authenticated', 'public.quote_approvals', 'snapshot', 'SELECT'), 'authenticated는 snapshot을 못 읽는다');
select ok(not has_column_privilege('authenticated', 'public.quote_approvals', 'supplier', 'SELECT'), 'authenticated는 supplier를 못 읽는다');
select ok(has_column_privilege('authenticated', 'public.quote_approvals', 'status', 'SELECT'), 'authenticated는 status를 읽는다');
select ok(not has_table_privilege('authenticated', 'public.quote_approvals', 'INSERT'), 'authenticated는 승인 표에 insert 못 한다');
select ok(not has_table_privilege('authenticated', 'public.quote_approvals', 'UPDATE'), 'authenticated는 승인 표에 update 못 한다');
select ok(not has_table_privilege('authenticated', 'public.quote_approvals', 'DELETE'), 'authenticated는 승인 표에 delete 못 한다');
select ok(not has_table_privilege('service_role', 'public.quote_approvals', 'SELECT'), 'service_role도 승인 표를 직접 읽지 못한다');
select ok(has_column_privilege('authenticated', 'public.tenant_profiles', 'approval_valid_days', 'UPDATE'), '업체 설정의 승인 유효일을 고칠 수 있다');
select ok(has_column_privilege('authenticated', 'public.tenant_profiles', 'approval_valid_days', 'INSERT'), '업체 설정의 승인 유효일을 넣을 수 있다');

-- 2. 승인 요청 거부 경우 (서비스 역할로 호출)
select tests.as_service();
select throws_ok(
  $$select pg_temp.approve(current_setting('t.viewer')::uuid, current_setting('t.q')::uuid, 1)$$,
  'P0001', 'forbidden', 'sign 권한 없음(staff)');
select throws_ok(
  $$select pg_temp.approve(current_setting('t.other_owner')::uuid, current_setting('t.q')::uuid, 1)$$,
  'P0001', 'not_found', '다른 업체 사장에게는 견적안이 안 보인다');
select throws_ok(
  $$select pg_temp.approve(current_setting('t.c2')::uuid, current_setting('t.q')::uuid, 1)$$,
  'P0001', 'not_found', '상담이 안 보이는 구성원');
select throws_ok(
  $$select pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.q')::uuid, 2)$$,
  'P0001', 'conflict', '오래된 version');
select throws_ok(
  $$select pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.yq')::uuid, 1)$$,
  'P0001', 'consult_closed', 'Y 상담을 종료한 뒤 승인 요청');
select throws_ok(
  $$select pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.zq')::uuid, 1)$$,
  'P0001', 'invalid_input', '문 없는 견적안');

-- 서명된 견적안(W)은 승인 요청할 수 없다
select set_config('t.wsig', pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.wq')::uuid, 1)::text, true);
select throws_ok(
  $$select pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.wq')::uuid, 1)$$,
  'P0001', 'conflict', '서명된 견적안은 승인 요청 불가');

-- 업체 중지 → forbidden (되돌린다)
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select throws_ok(
  $$select pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.q')::uuid, 1)$$,
  'P0001', 'forbidden', '중지된 업체는 승인 요청 못 한다');
update public.tenants set status = 'trial' where id = current_setting('t.co')::uuid;

-- 3. 성공: 업체 설정 7일 → 만료일 = 생성 시각 + 7일
insert into public.tenant_profiles (tenant_id, name, approval_valid_days)
values (current_setting('t.co')::uuid, '아네모네', 7);

select set_config('t.tok1', pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.q')::uuid, 1)->>'token', true);
select ok(current_setting('t.tok1', true) is not null and current_setting('t.tok1', true) <> '', '승인 요청 토큰을 돌려준다');
select is((select status from public.quotes where id = current_setting('t.q')::uuid), 'sent', '견적안 sent');
select is((select count(*) from public.quote_approvals where quote_id = current_setting('t.q')::uuid and status = 'pending'), 1::bigint, 'pending 1행');
select set_config('t.ap1', (select id::text from public.quote_approvals where quote_id = current_setting('t.q')::uuid), true);
select is(
  (select token_hash from public.quote_approvals where id = current_setting('t.ap1')::uuid),
  encode(extensions.digest(current_setting('t.tok1'), 'sha256'), 'hex'),
  '저장은 토큰의 SHA-256 해시');
select is(
  (select expires_at - created_at from public.quote_approvals where id = current_setting('t.ap1')::uuid),
  interval '7 days',
  '만료일은 업체 설정(7일)을 따른다');
select is(
  (select count(*) from public.audit_log where action = 'quote.approval_create' and entity_id = current_setting('t.q')),
  1::bigint, '감사 기록 quote.approval_create');
select is(
  (select count(*) from public.audit_log where detail::text like '%' || current_setting('t.tok1') || '%'),
  0::bigint, '감사 기록에 원문 토큰이 없다');

-- 4. sent 상태의 잠금 (서비스 역할 = 정의자 검사를 그대로 받는다)
select throws_ok(
  $$update public.quotes set input = '{"doors":[{"w":1000}],"areaId":null,"custom":[],"discountPct":0}' where id = current_setting('t.q')::uuid$$,
  'P0001', 'quote_locked', 'sent 견적안의 입력 변경은 quote_locked');
insert into public.price_list_versions (tenant_id, seq, doc)
values (current_setting('t.co')::uuid, 99, '{}'::jsonb);
select throws_ok(
  $$update public.quotes set price_list_version_id = (select v.id from public.price_list_versions v where v.tenant_id = current_setting('t.co')::uuid and v.seq = 99) where id = current_setting('t.q')::uuid$$,
  'P0001', 'quote_locked', 'sent 견적안의 가격표 버전 변경은 quote_locked');
select throws_ok(
  $$delete from public.quotes where id = current_setting('t.q')::uuid$$,
  'P0001', 'quote_locked', 'sent 견적안 삭제는 quote_locked');
select throws_ok(
  $$insert into public.quote_costs (tenant_id, quote_id, custom) values (current_setting('t.co')::uuid, current_setting('t.q')::uuid, '[]')$$,
  'P0001', 'quote_locked', 'sent 견적안의 원가 변경은 quote_locked');

-- 5. 승인 취소: c1이 취소하면 견적안은 draft, pending 행은 void
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  $$select public.quote_approval_cancel(current_setting('t.q')::uuid)$$,
  '작성자는 승인 요청을 취소한다');
select throws_ok(
  $$select public.quote_approval_cancel(current_setting('t.q')::uuid)$$,
  'P0001', 'conflict', 'draft 견적안은 취소할 수 없다(conflict)');
select tests.as_service();
select is((select status from public.quotes where id = current_setting('t.q')::uuid), 'draft', '취소 뒤 견적안 draft');
select is((select status from public.quote_approvals where id = current_setting('t.ap1')::uuid), 'void', '취소 뒤 승인 행 void');

-- 다시 요청하면 성공하고 pending은 1개
select pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.q')::uuid,
  (select version from public.quotes where id = current_setting('t.q')::uuid));
select set_config('t.ap2', (select id::text from public.quote_approvals where quote_id = current_setting('t.q')::uuid and status = 'pending'), true);
select is((select count(*) from public.quote_approvals where quote_id = current_setting('t.q')::uuid and status = 'pending'), 1::bigint, '재요청 뒤 pending 1개');

-- 6. 링크 재발급: 새 토큰, 옛 해시 없음, 만료일 유지
select set_config('t.oldhash', (select token_hash from public.quote_approvals where id = current_setting('t.ap2')::uuid), true);
select set_config('t.exp2', (select expires_at::text from public.quote_approvals where id = current_setting('t.ap2')::uuid), true);
select tests.as_user(current_setting('t.c1')::uuid);
select set_config('t.tok2', (public.quote_approval_reissue(current_setting('t.q')::uuid)->>'token'), true);
select tests.as_service();
select ok(current_setting('t.tok2', true) <> current_setting('t.tok1', true), '재발급은 새 토큰');
select is(
  (select token_hash from public.quote_approvals where id = current_setting('t.ap2')::uuid),
  encode(extensions.digest(current_setting('t.tok2'), 'sha256'), 'hex'),
  '재발급 뒤 해시는 새 토큰의 해시');
select is((select count(*) from public.quote_approvals where token_hash = current_setting('t.oldhash')), 0::bigint, '옛 해시는 없다');
select is(
  (select expires_at::text from public.quote_approvals where id = current_setting('t.ap2')::uuid),
  current_setting('t.exp2'),
  '재발급은 만료일을 그대로 둔다');

-- 7. 만료된 링크는 재발급 못 한다. 취소는 된다.
update public.quote_approvals set expires_at = now() - interval '1 minute' where id = current_setting('t.ap2')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$select public.quote_approval_reissue(current_setting('t.q')::uuid)$$,
  'P0001', 'expired', '만료된 승인 요청은 재발급 못 한다');
select lives_ok(
  $$select public.quote_approval_cancel(current_setting('t.q')::uuid)$$,
  '만료된 승인 요청도 취소된다');
select throws_ok(
  $$select public.quote_approval_reissue(current_setting('t.q')::uuid)$$,
  'P0001', 'conflict', 'draft 견적안은 재발급 못 한다(conflict)');
select tests.as_service();

-- 8. 삭제 연쇄: draft 견적안(승인 void 행 있음) 삭제 시 승인 행도 지워진다
delete from public.quotes where id = current_setting('t.q')::uuid;
select is((select count(*) from public.quote_approvals where quote_id = current_setting('t.q')::uuid), 0::bigint, 'draft 견적안 삭제 시 승인 행도 지워진다');

-- revision_requested 견적안(승인 pending 행 있음) 삭제 시에도 지워진다
select set_config('t.r', pg_temp.new_quote(current_setting('t.x')::uuid)::text, true);
select pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.r')::uuid, 1);
update public.quotes set status = 'revision_requested' where id = current_setting('t.r')::uuid;
delete from public.quotes where id = current_setting('t.r')::uuid;
select is((select count(*) from public.quote_approvals where quote_id = current_setting('t.r')::uuid), 0::bigint, 'revision_requested 견적안 삭제 시 승인 행도 지워진다');

-- 9. 업체 설정 승인 유효일 범위 (1~90)
select throws_ok(
  $$update public.tenant_profiles set approval_valid_days = 0 where tenant_id = current_setting('t.co')::uuid$$,
  '23514', null, '승인 유효일 0은 거부');
select throws_ok(
  $$update public.tenant_profiles set approval_valid_days = 91 where tenant_id = current_setting('t.co')::uuid$$,
  '23514', null, '승인 유효일 91은 거부');

-- 10. 링크 해시는 유일하다
select tests.as_service();
select set_config('t.nsc', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.nosign')::uuid)::text, true);
select set_config('t.nq', pg_temp.new_quote(current_setting('t.nsc')::uuid)::text, true);
-- 상담 작성자는 nosign이라 승인 요청은 사장(sign 있음, 상담 보기 가능)이 만든다
select pg_temp.approve(current_setting('t.owner')::uuid, current_setting('t.nq')::uuid, 1);
select throws_ok(
  $$insert into public.quote_approvals (tenant_id, quote_id, token_hash, status, expires_at, created_by, doc_html, snapshot, costs, supplier)
    values (current_setting('t.co')::uuid, current_setting('t.nq')::uuid,
            (select token_hash from public.quote_approvals where quote_id = current_setting('t.nq')::uuid),
            'void', now(), current_setting('t.c1')::uuid, '', '{}', '{}', '{}')$$,
  '23505', null, '같은 링크 해시는 두 번 들어갈 수 없다');

-- 11. 재발급은 sign이 있어야 한다. 쓰기 범위만 있는 사람은 forbidden이고 해시는 그대로다.
select set_config('t.nhash', (select token_hash from public.quote_approvals where quote_id = current_setting('t.nq')::uuid and status = 'pending'), true);
select tests.as_user(current_setting('t.nosign')::uuid);
select throws_ok(
  $$select public.quote_approval_reissue(current_setting('t.nq')::uuid)$$,
  'P0001', 'forbidden', 'sign 없는 구성원은 재발급 못 한다');
select tests.as_service();
select is(
  (select token_hash from public.quote_approvals where quote_id = current_setting('t.nq')::uuid and status = 'pending'),
  current_setting('t.nhash'),
  '거부된 재발급은 해시를 바꾸지 않는다');

-- 쓰기 범위만 있는 사람은 취소할 수 있다(토큰을 만들지 않는다)
select tests.as_user(current_setting('t.nosign')::uuid);
select lives_ok(
  $$select public.quote_approval_cancel(current_setting('t.nq')::uuid)$$,
  'sign 없는 작성자도 승인 요청을 취소한다');
select tests.as_service();
select is((select status from public.quotes where id = current_setting('t.nq')::uuid), 'draft', '취소 뒤 견적안 draft');

-- 12. 다른 업체와 상담이 안 보이는 구성원은 not_found, 보기만 되는 구성원은 forbidden
select pg_temp.approve(current_setting('t.owner')::uuid, current_setting('t.nq')::uuid, (select version from public.quotes where id = current_setting('t.nq')::uuid));
select tests.as_user(current_setting('t.other_owner')::uuid);
select throws_ok($$select public.quote_approval_cancel(current_setting('t.nq')::uuid)$$, 'P0001', 'not_found', '다른 업체는 취소 못 한다(not_found)');
select throws_ok($$select public.quote_approval_reissue(current_setting('t.nq')::uuid)$$, 'P0001', 'not_found', '다른 업체는 재발급 못 한다(not_found)');
select tests.as_user(current_setting('t.c2')::uuid);
select throws_ok($$select public.quote_approval_cancel(current_setting('t.nq')::uuid)$$, 'P0001', 'not_found', '상담이 안 보이는 구성원은 취소 못 한다(not_found)');
select throws_ok($$select public.quote_approval_reissue(current_setting('t.nq')::uuid)$$, 'P0001', 'not_found', '상담이 안 보이는 구성원은 재발급 못 한다(not_found)');
select tests.as_user(current_setting('t.viewer')::uuid);
select throws_ok($$select public.quote_approval_cancel(current_setting('t.nq')::uuid)$$, 'P0001', 'forbidden', '보기만 되는 구성원은 취소 못 한다(forbidden)');
select throws_ok($$select public.quote_approval_reissue(current_setting('t.nq')::uuid)$$, 'P0001', 'forbidden', '보기만 되는 구성원은 재발급 못 한다(forbidden)');
select tests.as_service();

select * from finish();
rollback;
