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
-- 원가 잠금 시험용 청구 항목(견적에 줄이 없어도 원가 키가 된다)
insert into public.work_items (tenant_id, id, name, amount, unit, work, billed)
values (current_setting('t.co')::uuid, '00000000-0000-0000-0000-0000000000c9', '잠금 시험', 0, 'site', 'install', true);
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
select ok(not has_function_privilege('anon', 'public.quote_approval_create(uuid,uuid,integer,jsonb,jsonb,text,jsonb,timestamptz)', 'execute'), 'anon은 승인 요청 함수를 못 부른다');
select ok(not has_function_privilege('authenticated', 'public.quote_approval_create(uuid,uuid,integer,jsonb,jsonb,text,jsonb,timestamptz)', 'execute'), 'authenticated는 승인 요청 함수를 못 부른다');
select ok(has_function_privilege('service_role', 'public.quote_approval_create(uuid,uuid,integer,jsonb,jsonb,text,jsonb,timestamptz)', 'execute'), 'service_role만 승인 요청 함수를 부른다');
select ok(has_function_privilege('authenticated', 'public.quote_approval_cancel(uuid)', 'execute'), 'authenticated는 승인 취소를 부른다');
select ok(not has_function_privilege('anon', 'public.quote_approval_cancel(uuid)', 'execute'), 'anon은 승인 취소를 못 부른다');
select ok(not has_function_privilege('service_role', 'public.quote_approval_cancel(uuid)', 'execute'), 'service_role은 승인 취소를 못 부른다');
select ok(not has_function_privilege('authenticated', 'public.quote_approval_reissue(uuid)', 'execute'), 'authenticated는 링크 재발급을 못 부른다(0046)');
select ok(not has_function_privilege('anon', 'public.quote_approval_reissue(uuid)', 'execute'), 'anon은 링크 재발급을 못 부른다');
select ok(not has_function_privilege('service_role', 'public.quote_approval_reissue(uuid)', 'execute'), 'service_role은 링크 재발급을 못 부른다');
-- 아래의 재발급 동작 시험은 이 트랜잭션에서만 권한을 다시 주고 본다(끝나면 되돌아간다)
grant execute on function public.quote_approval_reissue(uuid) to authenticated;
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

-- 5. 승인 취소: c1이 취소하면 견적안은 draft, pending 행은 void
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$select public.quote_cost_set(current_setting('t.q')::uuid, '00000000-0000-0000-0000-0000000000c9', null, 1)$$,
  'P0001', 'quote_locked', 'sent 견적안의 원가 변경은 quote_locked');
select lives_ok(
  $$select public.quote_approval_cancel(current_setting('t.q')::uuid)$$,
  '작성자는 승인 요청을 취소한다');
select throws_ok(
  $$select public.quote_approval_cancel(current_setting('t.q')::uuid)$$,
  'P0001', 'conflict', 'draft 견적안은 취소할 수 없다(conflict)');
select tests.as_service();
select is((select status from public.quotes where id = current_setting('t.q')::uuid), 'draft', '취소 뒤 견적안 draft');
select is((select status from public.quote_approvals where id = current_setting('t.ap1')::uuid), 'void', '취소 뒤 승인 행 void');
select is(
  (select count(*) from public.audit_log where action = 'quote.approval_cancel' and entity_id = current_setting('t.q')),
  1::bigint, '취소는 감사 기록 quote.approval_cancel을 남긴다');
select is(
  (select actor from public.audit_log where action = 'quote.approval_cancel' and entity_id = current_setting('t.q')),
  current_setting('t.c1')::uuid, '취소 감사 기록의 actor는 취소한 사용자');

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
select is(
  (select count(*) from public.audit_log where action = 'quote.approval_reissue' and entity_id = current_setting('t.q')),
  1::bigint, '재발급은 감사 기록 quote.approval_reissue를 남긴다');
select is(
  (select count(*) from public.audit_log where action like 'quote.approval_%'
     and (detail::text like '%' || current_setting('t.tok1') || '%' or detail::text like '%' || current_setting('t.tok2') || '%')),
  0::bigint, '취소·재발급 감사 기록에 링크 토큰이 없다');
select is(
  (select count(*) from public.audit_log where action like 'quote.approval_%' and (detail ? 'token' or detail ? 'token_hash')),
  0::bigint, '승인 감사 기록의 detail에 토큰 키가 없다');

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

-- 13. 온라인 승인 성공: 서명본(channel='online'), 서명 원가, 상태 전이, 감사 기록
select set_config('t.s1', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.sq1', pg_temp.new_quote(current_setting('t.s1')::uuid)::text, true);
select set_config('t.tok_s1', pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.sq1')::uuid, 1)->>'token', true);
select set_config('t.ap_s1', (select id::text from public.quote_approvals where quote_id = current_setting('t.sq1')::uuid), true);
select lives_ok(
  $$select public.quote_approval_approve(current_setting('t.tok_s1'), '김고객', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', '<html>signed</html>', '203.0.113.7', 'TestBrowser/1')$$,
  '온라인 승인 성공');
select is((select status from public.quotes where id = current_setting('t.sq1')::uuid), 'signed', '승인 뒤 견적안 signed');
select is((select status from public.consults where id = current_setting('t.s1')::uuid), 'signed', '승인 뒤 상담 signed');
select is((select signed_quote_id from public.consults where id = current_setting('t.s1')::uuid), current_setting('t.sq1')::uuid, '승인 뒤 signed_quote_id는 승인한 견적안');
select is((select status from public.quote_approvals where id = current_setting('t.ap_s1')::uuid), 'approved', '승인 뒤 승인 행 approved');
select is((select channel from public.quote_signatures where quote_id = current_setting('t.sq1')::uuid), 'online', '승인 서명본 channel online');
select is((select responded_ip || ' ' || responded_ua from public.quote_approvals where id = current_setting('t.ap_s1')::uuid), '203.0.113.7 TestBrowser/1', '승인 행에 접속 IP와 브라우저 정보');
select ok(not has_column_privilege('authenticated', 'public.quote_approvals', 'responded_ip', 'SELECT'), 'authenticated는 고객 IP를 못 읽는다');
select is((select signed_by from public.quote_signatures where quote_id = current_setting('t.sq1')::uuid), current_setting('t.c1')::uuid, '서명자 열은 링크 만든 사람');
select is((select signer_name from public.quote_signatures where quote_id = current_setting('t.sq1')::uuid), '김고객', '서명 이름 저장');
select is((select doc_html from public.quote_signatures where quote_id = current_setting('t.sq1')::uuid), '<html>signed</html>', '서명본 문서는 인자로 받은 HTML');
select is((select snapshot from public.quote_signatures where quote_id = current_setting('t.sq1')::uuid), current_setting('t.snap')::jsonb, '서명 스냅샷은 승인 행의 값');
select is((select supplier from public.quote_signatures where quote_id = current_setting('t.sq1')::uuid), '{"name":"아네모네"}'::jsonb, '서명 공급자는 승인 행의 값');
select is(
  (select c.costs from public.quote_signature_costs c join public.quote_signatures s on s.id = c.signature_id where s.quote_id = current_setting('t.sq1')::uuid),
  current_setting('t.costs')::jsonb, '서명 원가 1행은 승인 행의 원가');
select is(
  (select count(*) from public.audit_log where action = 'quote.sign' and entity_id = current_setting('t.sq1') and detail->>'channel' = 'online'),
  1::bigint, '감사 quote.sign의 channel은 online');
select throws_ok(
  $$select public.quote_approval_approve(current_setting('t.tok_s1'), '김고객', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', '<html></html>')$$,
  'P0001', 'conflict', '같은 링크 두 번째 승인은 conflict');
select is((select count(*) from public.quote_signatures where quote_id = current_setting('t.sq1')::uuid), 1::bigint, '두 번째 승인은 서명본을 더하지 않는다');
select is(public.quote_approval_view(current_setting('t.tok_s1'))->>'state', 'approved', '승인 뒤 view는 approved');
select is(public.quote_approval_view(current_setting('t.tok_s1'))->>'docHtml', '<html>signed</html>', '승인 뒤 30일 동안 view는 서명본을 준다');
update public.quote_approvals set responded_at = now() - interval '31 days' where id = current_setting('t.ap_s1')::uuid;
select is((select count(*) from jsonb_object_keys(public.quote_approval_view(current_setting('t.tok_s1')))), 1::bigint, '30일이 지난 approved view는 state만 준다');
update public.quote_approvals set responded_at = now() where id = current_setting('t.ap_s1')::uuid;
update public.consults set deleted_at = now() where id = current_setting('t.s1')::uuid;
select is((select count(*) from jsonb_object_keys(public.quote_approval_view(current_setting('t.tok_s1')))), 1::bigint, '지워진 상담의 approved view는 state만 준다');
update public.consults set deleted_at = null where id = current_setting('t.s1')::uuid;

-- 14. 만료된 링크: expired, 서명본 0행, 행은 그대로
select set_config('t.s2', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.sq2', pg_temp.new_quote(current_setting('t.s2')::uuid)::text, true);
select set_config('t.tok_s2', pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.sq2')::uuid, 1)->>'token', true);
update public.quote_approvals set expires_at = now() - interval '1 minute' where quote_id = current_setting('t.sq2')::uuid;
select throws_ok(
  $$select public.quote_approval_approve(current_setting('t.tok_s2'), '김고객', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', '<html></html>')$$,
  'P0001', 'expired', '만료된 링크 승인은 expired');
select is((select count(*) from public.quote_signatures where quote_id = current_setting('t.sq2')::uuid), 0::bigint, '만료 거부 뒤 서명본 0행');
select is((select status from public.quote_approvals where quote_id = current_setting('t.sq2')::uuid), 'pending', '만료 거부는 승인 행을 바꾸지 않는다');
select is(public.quote_approval_view(current_setting('t.tok_s2'))->>'state', 'expired', '만료된 링크 view는 expired');
select is((select count(*) from jsonb_object_keys(public.quote_approval_view(current_setting('t.tok_s2')))), 1::bigint, 'expired view는 state만 준다');

-- 15. 취소·교체한 옛 링크: 취소는 conflict, 재발급은 not_found
select set_config('t.s3', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.sq3', pg_temp.new_quote(current_setting('t.s3')::uuid)::text, true);
select set_config('t.tok_s3a', pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.sq3')::uuid, 1)->>'token', true);
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok($$select public.quote_approval_cancel(current_setting('t.sq3')::uuid)$$, '취소 성공(옛 링크 시험용)');
select tests.as_service();
select throws_ok(
  $$select public.quote_approval_approve(current_setting('t.tok_s3a'), '김고객', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', '<html></html>')$$,
  'P0001', 'conflict', '취소한 옛 링크 승인은 conflict');
select is(public.quote_approval_view(current_setting('t.tok_s3a'))->>'state', 'void', '취소한 옛 링크 view는 void');
select set_config('t.tok_s3b', pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.sq3')::uuid,
  (select version from public.quotes where id = current_setting('t.sq3')::uuid))->>'token', true);
select tests.as_user(current_setting('t.c1')::uuid);
select set_config('t.tok_s3c', (public.quote_approval_reissue(current_setting('t.sq3')::uuid)->>'token'), true);
select tests.as_service();
select throws_ok(
  $$select public.quote_approval_approve(current_setting('t.tok_s3b'), '김고객', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', '<html></html>')$$,
  'P0001', 'not_found', '재발급으로 교체된 옛 링크 승인은 not_found');
select is(public.quote_approval_view(current_setting('t.tok_s3b'))->>'state', 'not_found', '재발급으로 교체된 옛 링크 view는 not_found');

-- 16. 업체 중지: view는 unavailable, 승인·수정 요청은 forbidden (sq3의 재발급 링크 tok_s3c 사용)
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select is(public.quote_approval_view(current_setting('t.tok_s3c'))->>'state', 'unavailable', '중지된 업체 view는 unavailable');
select throws_ok(
  $$select public.quote_approval_approve(current_setting('t.tok_s3c'), '김고객', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', '<html></html>')$$,
  'P0001', 'forbidden', '중지된 업체 승인은 forbidden');
select throws_ok(
  $$select public.quote_approval_revise(current_setting('t.tok_s3c'), '수정 요청')$$,
  'P0001', 'forbidden', '중지된 업체 수정 요청은 forbidden');
update public.tenants set status = 'trial' where id = current_setting('t.co')::uuid;

-- 17. 링크를 만든 사람의 멤버십을 지우면 대기 링크는 취소된다(0032)
select set_config('t.linker', tests.make_user('appr-linker@appr.test')::text, true);
insert into public.memberships (tenant_id, user_id, role) values (current_setting('t.co')::uuid, current_setting('t.linker')::uuid, 'counselor');
select set_config('t.s4', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.linker')::uuid)::text, true);
select set_config('t.sq4', pg_temp.new_quote(current_setting('t.s4')::uuid)::text, true);
select set_config('t.tok_s4', pg_temp.approve(current_setting('t.linker')::uuid, current_setting('t.sq4')::uuid, 1)->>'token', true);
delete from public.memberships where tenant_id = current_setting('t.co')::uuid and user_id = current_setting('t.linker')::uuid;
select throws_ok(
  $$select public.quote_approval_approve(current_setting('t.tok_s4'), '김고객', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', '<html></html>')$$,
  'P0001', 'conflict', '링크 만든 사람의 멤버십이 없으면 승인되지 않는다');
select is((select status from public.quotes where id = current_setting('t.sq4')::uuid), 'draft', '취소된 견적안은 초안이다');

-- 18. 수정 요청: revision_requested, 행 revision, note 저장, 입력 거부, 취소 뒤 행은 그대로
select set_config('t.s5', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.sq5', pg_temp.new_quote(current_setting('t.s5')::uuid)::text, true);
select set_config('t.tok_s5', pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.sq5')::uuid, 1)->>'token', true);
select throws_ok(
  $$select public.quote_approval_revise(current_setting('t.tok_s5'), '')$$,
  'P0001', 'invalid_input', '빈 수정 요청은 invalid_input');
select throws_ok(
  $$select public.quote_approval_revise(current_setting('t.tok_s5'), repeat('가', 1001))$$,
  'P0001', 'invalid_input', '1,001자 수정 요청은 invalid_input');
select lives_ok(
  $$select public.quote_approval_revise(current_setting('t.tok_s5'), '문 색을 바꿔 주세요')$$,
  '수정 요청 성공');
select is((select status from public.quotes where id = current_setting('t.sq5')::uuid), 'revision_requested', '수정 요청 뒤 견적안 revision_requested');
select is((select status from public.quote_approvals where quote_id = current_setting('t.sq5')::uuid), 'revision', '수정 요청 뒤 행 revision');
select is((select note from public.quote_approvals where quote_id = current_setting('t.sq5')::uuid), '문 색을 바꿔 주세요', '수정 요청 메시지 저장');
select is(public.quote_approval_view(current_setting('t.tok_s5'))->>'state', 'revision', '수정 요청 뒤 view는 revision');
select throws_ok(
  $$select public.quote_approval_approve(current_setting('t.tok_s5'), '김고객', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', '<html></html>')$$,
  'P0001', 'conflict', '수정 요청한 링크는 승인할 수 없다');
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok($$select public.quote_approval_cancel(current_setting('t.sq5')::uuid)$$, '수정 요청 뒤 상담자가 취소한다');
select tests.as_service();
select is((select status from public.quotes where id = current_setting('t.sq5')::uuid), 'draft', '취소 뒤 견적안 draft');
select is((select status from public.quote_approvals where quote_id = current_setting('t.sq5')::uuid), 'revision', '취소 뒤에도 행은 revision 그대로');

-- 19. 승인 입력 거부: 이름·PNG 형식은 invalid_input이고 대기 행은 그대로
select set_config('t.s6', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.sq6', pg_temp.new_quote(current_setting('t.s6')::uuid)::text, true);
select set_config('t.tok_s6', pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.sq6')::uuid, 1)->>'token', true);
select throws_ok(
  $$select public.quote_approval_approve(current_setting('t.tok_s6'), '   ', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', '<html></html>')$$,
  'P0001', 'invalid_input', '빈 이름은 invalid_input');
select throws_ok(
  $$select public.quote_approval_approve(current_setting('t.tok_s6'), '김고객', 'data:image/gif;base64,R0lGOD', '<html></html>')$$,
  'P0001', 'invalid_input', 'PNG가 아니면 invalid_input');
select is((select status from public.quote_approvals where quote_id = current_setting('t.sq6')::uuid), 'pending', '입력 거부 뒤 행은 pending 그대로');

-- 20. 같은 상담의 두 링크: A 승인 뒤 B는 void, B 견적안은 draft
select set_config('t.k6', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.qa', pg_temp.new_quote(current_setting('t.k6')::uuid)::text, true);
select set_config('t.qb', pg_temp.new_quote(current_setting('t.k6')::uuid)::text, true);
select set_config('t.tok_qa', pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.qa')::uuid, 1)->>'token', true);
select set_config('t.tok_qb', pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.qb')::uuid, 1)->>'token', true);
select lives_ok(
  $$select public.quote_approval_approve(current_setting('t.tok_qa'), '김고객', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', '<html></html>')$$,
  'A 링크 승인');
select is((select status from public.quotes where id = current_setting('t.qb')::uuid), 'draft', 'A 승인 뒤 B 견적안 draft');
select is((select status from public.quote_approvals where quote_id = current_setting('t.qb')::uuid), 'void', 'A 승인 뒤 B 행 void');
select throws_ok(
  $$select public.quote_approval_approve(current_setting('t.tok_qb'), '김고객', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', '<html></html>')$$,
  'P0001', 'conflict', 'A 승인 뒤 B 링크 승인은 conflict');

-- 21. 현장 서명도 다른 견적안의 대기 링크를 void로 바꾼다
select set_config('t.k7', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.qa7', pg_temp.new_quote(current_setting('t.k7')::uuid)::text, true);
select set_config('t.qb7', pg_temp.new_quote(current_setting('t.k7')::uuid)::text, true);
select pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.qa7')::uuid, 1);
select lives_ok(
  $$select pg_temp.sign(current_setting('t.c1')::uuid, current_setting('t.qb7')::uuid,
      (select version from public.quotes where id = current_setting('t.qb7')::uuid))$$,
  'B 견적안 현장 서명');
select is((select status from public.quotes where id = current_setting('t.qa7')::uuid), 'draft', '현장 서명 뒤 대기 중이던 A 견적안 draft');
select is((select status from public.quote_approvals where quote_id = current_setting('t.qa7')::uuid), 'void', '현장 서명 뒤 A 링크 void');
select is((select channel from public.quote_signatures where quote_id = current_setting('t.qb7')::uuid), 'onsite', '현장 서명본 channel onsite');

-- 22. 상담 종료: 대기 링크 취소·견적안 draft, 수정 요청 견적안은 그대로
select set_config('t.k8', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.qk8', pg_temp.new_quote(current_setting('t.k8')::uuid)::text, true);
select pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.qk8')::uuid, 1);
select set_config('t.k9', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.qr9', pg_temp.new_quote(current_setting('t.k9')::uuid)::text, true);
select set_config('t.tok_r9', pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.qr9')::uuid, 1)->>'token', true);
select lives_ok(
  $$select public.quote_approval_revise(current_setting('t.tok_r9'), '수정 부탁드려요')$$,
  'K9 견적안 수정 요청');
select set_config('t.v8', (select version::text from public.consults where id = current_setting('t.k8')::uuid), true);
select set_config('t.v9', (select version::text from public.consults where id = current_setting('t.k9')::uuid), true);
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(format('select public.consult_close(%L, %s)', current_setting('t.k8'), current_setting('t.v8')), '상담 종료 성공(대기 링크 있음)');
select lives_ok(format('select public.consult_close(%L, %s)', current_setting('t.k9'), current_setting('t.v9')), '수정 요청 견적안이 있는 상담도 종료');
select tests.as_service();
select is((select status from public.quotes where id = current_setting('t.qk8')::uuid), 'draft', '상담 종료 뒤 sent 견적안 draft');
select is((select status from public.quote_approvals where quote_id = current_setting('t.qk8')::uuid), 'void', '상담 종료 뒤 대기 링크 void');
select is((select status from public.consults where id = current_setting('t.k8')::uuid), 'closed', '상담 종료 뒤 상담 closed');
select is((select status from public.quotes where id = current_setting('t.qr9')::uuid), 'revision_requested', '상담 종료 뒤 수정 요청 견적안은 그대로');
select is((select status from public.quote_approvals where quote_id = current_setting('t.qr9')::uuid), 'revision', '상담 종료 뒤 수정 요청 행도 그대로');
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$select public.quote_approval_cancel(current_setting('t.qr9')::uuid)$$,
  'P0001', 'consult_closed', '종료된 상담의 수정 요청 견적안은 취소할 수 없다(consult_closed)');
select tests.as_service();

-- 23. 상담 삭제: 대기 링크 취소·견적안 draft, 삭제된 상담의 취소는 not_found
select set_config('t.k10', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.qd10', pg_temp.new_quote(current_setting('t.k10')::uuid)::text, true);
select pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.qd10')::uuid, 1);
select set_config('t.v10', (select version::text from public.consults where id = current_setting('t.k10')::uuid), true);
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(format('select public.consult_delete(%L, %s)', current_setting('t.k10'), current_setting('t.v10')), '상담 삭제 성공(대기 링크 있음)');
select throws_ok(
  $$select public.quote_approval_cancel(current_setting('t.qd10')::uuid)$$,
  'P0001', 'not_found', '삭제된 상담의 견적안 취소는 not_found');
select tests.as_service();
select is((select status from public.quotes where id = current_setting('t.qd10')::uuid), 'draft', '상담 삭제 뒤 sent 견적안 draft');
select is((select status from public.quote_approvals where quote_id = current_setting('t.qd10')::uuid), 'void', '상담 삭제 뒤 대기 링크 void');

-- 24. 서명본 추가 전용은 channel 열을 더해도 그대로, channel 값은 onsite·online만
select is((select channel from public.quote_signatures where quote_id = current_setting('t.wq')::uuid), 'onsite', '기존 서명본은 onsite');
select throws_ok(
  $$update public.quote_signatures set signer_name = '바꿈' where quote_id = current_setting('t.wq')::uuid$$,
  'P0001', 'quote signatures are append-only', '서명본 수정은 거부(channel 추가 뒤에도)');
select throws_ok(
  $$delete from public.quote_signatures where quote_id = current_setting('t.wq')::uuid$$,
  'P0001', 'quote signatures are append-only', '서명본 삭제는 거부(channel 추가 뒤에도)');
select throws_ok(
  $$insert into public.quote_signatures (tenant_id, quote_id, signed_by, signer_name, signature_png, snapshot, doc_html, supplier, channel)
    values (current_setting('t.co')::uuid, current_setting('t.zq')::uuid, gen_random_uuid(), '김고객', 'data:image/png;base64,iVBORw0KGgo=', '{}', '', '{}', 'phone')$$,
  '23514', null, 'channel은 onsite·online만');

-- 25. 서명 확정된 상담의 재견적: 새 견적안 요청과 승인이 되고 signed_quote_id가 새 견적안이다
select set_config('t.wq2', pg_temp.new_quote(current_setting('t.w')::uuid)::text, true);
select set_config('t.tok_wq2', pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.wq2')::uuid, 1)->>'token', true);
select lives_ok(
  $$select public.quote_approval_approve(current_setting('t.tok_wq2'), '김고객', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', '<html></html>')$$,
  '서명 확정 상담의 재견적 승인');
select is((select signed_quote_id from public.consults where id = current_setting('t.w')::uuid), current_setting('t.wq2')::uuid, '재견적 승인 뒤 signed_quote_id는 새 견적안');

-- 26. 접근 권한: 고객 응답 함수와 내부 함수는 service_role만 부른다
select ok(not has_function_privilege('anon', 'public.quote_approval_view(text)', 'execute'), 'anon은 링크 조회를 못 부른다');
select ok(not has_function_privilege('authenticated', 'public.quote_approval_view(text)', 'execute'), 'authenticated는 링크 조회를 못 부른다');
select ok(has_function_privilege('service_role', 'public.quote_approval_view(text)', 'execute'), 'service_role은 링크 조회를 부른다');
select ok(not has_function_privilege('anon', 'public.quote_approval_approve(text,text,text,text,text,text)', 'execute'), 'anon은 승인을 못 부른다');
select ok(not has_function_privilege('authenticated', 'public.quote_approval_approve(text,text,text,text,text,text)', 'execute'), 'authenticated는 승인을 못 부른다');
select ok(has_function_privilege('service_role', 'public.quote_approval_approve(text,text,text,text,text,text)', 'execute'), 'service_role은 승인을 부른다');
select ok(not has_function_privilege('anon', 'public.quote_approval_revise(text,text)', 'execute'), 'anon은 수정 요청을 못 부른다');
select ok(not has_function_privilege('authenticated', 'public.quote_approval_revise(text,text)', 'execute'), 'authenticated는 수정 요청을 못 부른다');
select ok(has_function_privilege('service_role', 'public.quote_approval_revise(text,text)', 'execute'), 'service_role은 수정 요청을 부른다');
select ok(not has_function_privilege('authenticated', 'private.void_approvals(uuid,uuid,uuid)', 'execute'), 'void_approvals는 API 역할이 못 부른다');
select ok(not has_function_privilege('service_role', 'private.void_approvals(uuid,uuid,uuid)', 'execute'), 'void_approvals는 service_role도 못 부른다');

-- 26b. 대기 중 링크 조회: 키는 state·docHtml·expiresAt뿐이고, docHtml은 저장된 사본이다
select set_config('t.s10', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.sq10', pg_temp.new_quote(current_setting('t.s10')::uuid)::text, true);
select set_config('t.tok_s10', pg_temp.approve(current_setting('t.c1')::uuid, current_setting('t.sq10')::uuid, 1)->>'token', true);
select is(
  (select array_agg(k order by k) from jsonb_object_keys(public.quote_approval_view(current_setting('t.tok_s10'))) k),
  array['docHtml', 'expiresAt', 'state'], '대기 중 view의 키는 state·docHtml·expiresAt뿐이다');
select is(public.quote_approval_view(current_setting('t.tok_s10'))->>'state', 'pending', '대기 중 view의 state는 pending');
select is(
  public.quote_approval_view(current_setting('t.tok_s10'))->>'docHtml',
  (select doc_html from public.quote_approvals where quote_id = current_setting('t.sq10')::uuid),
  '대기 중 view의 docHtml은 저장된 사본');
select is(
  (public.quote_approval_view(current_setting('t.tok_s10'))->>'expiresAt')::timestamptz,
  (select expires_at from public.quote_approvals where quote_id = current_setting('t.sq10')::uuid),
  '대기 중 view의 expiresAt은 저장된 기한');

-- 27. 불변식: 끝난 뒤 sent 견적안에는 항상 대기 링크가 하나 있다
select is_empty(
  $$ select 1 from public.quotes q where q.status = 'sent'
     and not exists (select 1 from public.quote_approvals a where a.quote_id = q.id and a.status = 'pending') $$,
  'sent 견적안에 대기 링크가 없는 경우가 없다');

select * from finish();
rollback;
