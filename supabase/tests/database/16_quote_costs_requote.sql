-- 견적안 원가 분리와 재견적 (0016)
begin;
select no_plan();

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.owner', tests.make_user('qc-owner@qc.test')::text, true);
select set_config('t.c1', tests.make_user('qc-c1@qc.test')::text, true);
select set_config('t.c2', tests.make_user('qc-c2@qc.test')::text, true);
select set_config('t.viewer', tests.make_user('qc-viewer@qc.test')::text, true);
select set_config('t.editor', tests.make_user('qc-editor@qc.test')::text, true);
select set_config('t.other_owner', tests.make_user('qc-other-owner@qc.test')::text, true);
insert into public.tenants (name, slug) values ('원가 업체', 'qc-co'), ('원가 타사', 'qc-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'qc-co'), true);
select set_config('t.other', (select id::text from public.tenants where slug = 'qc-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.c2')::uuid, 'staff'),
  (current_setting('t.other')::uuid, current_setting('t.other_owner')::uuid, 'owner');
insert into public.memberships (tenant_id, user_id, role, perms) values
  (current_setting('t.co')::uuid, current_setting('t.viewer')::uuid, 'staff', '{"view_all": true}'),
  (current_setting('t.co')::uuid, current_setting('t.editor')::uuid, 'staff', '{"view_all": true, "edit_all": true}');

select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);

-- X: c1이 만든 상담. 직접 입력 2개인 초안 Q.
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select tests.as_user(current_setting('t.c1')::uuid);
with ins as (
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (current_setting('t.x')::uuid, current_setting('t.pv')::uuid,
          '{"doors":[],"areaId":null,"custom":[{"name":"철거","qty":1,"price":50000},{"name":"폐기","qty":1,"price":30000}],"discountPct":0}')
  returning id
)
select set_config('t.q', id::text, true) from ins;

-- 1. 원가 행 권한과 보기
select lives_ok($$insert into public.quote_costs (quote_id, custom) values (current_setting('t.q')::uuid, '[30000, null]')$$,
  '원가 권한자는 직접 입력 원가를 넣는다');
select tests.as_user(current_setting('t.viewer')::uuid);
select is((select count(*) from public.quote_costs where quote_id = current_setting('t.q')::uuid), 0::bigint,
  'cost 없는 view_all은 원가 행을 못 본다');
select throws_ok(
  $$insert into public.quote_costs (quote_id, custom) values (current_setting('t.q')::uuid, '[30000, null]')$$,
  '42501', null, 'cost 없는 구성원은 원가를 못 넣는다(보기 권한만 있는 경우)');
select tests.as_user(current_setting('t.c2')::uuid);
select throws_ok(
  $$insert into public.quote_costs (quote_id, custom) values (current_setting('t.q')::uuid, '[30000, null]')$$,
  '42501', null, '보기 권한이 없는 일반 구성원은 원가를 못 넣는다');

select tests.as_service();
select set_config('t.q2', tests.make_quote(current_setting('t.co')::uuid)::text, true);
select tests.as_user(current_setting('t.editor')::uuid);
select throws_ok(
  $$insert into public.quote_costs (quote_id, custom) values (current_setting('t.q2')::uuid, '[]')$$,
  '42501', null, 'cost 없이 쓰기 권한만 있는 구성원은 원가를 못 넣는다');

-- 2. 길이·모양 검사 (원가 권한자 c1)
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$update public.quote_costs set custom = '[1]' where quote_id = current_setting('t.q')::uuid$$,
  'P0001', 'invalid_input', '길이가 다르면 거부');
select throws_ok(
  $$update public.quote_costs set custom = '[-1, null]' where quote_id = current_setting('t.q')::uuid$$,
  '23514', null, '음수 원가 거부');
select throws_ok(
  $$update public.quote_costs set custom = '[1.5, null]' where quote_id = current_setting('t.q')::uuid$$,
  '23514', null, '소수 원가 거부');
select throws_ok(
  $$update public.quote_costs set custom = '["a", null]' where quote_id = current_setting('t.q')::uuid$$,
  '23514', null, '문자열 원가 거부');
select throws_ok(
  $$update public.quote_costs set custom = '{}' where quote_id = current_setting('t.q')::uuid$$,
  '23514', null, '배열이 아니면 거부');
select throws_ok(
  $$update public.quote_costs set quote_id = quote_id where quote_id = current_setting('t.q')::uuid$$,
  '42501', null, '짝 열(quote_id)은 못 바꾼다');
select tests.as_service();
select throws_ok(
  $$insert into public.quote_costs (tenant_id, quote_id, custom) values (current_setting('t.co')::uuid, current_setting('t.q2')::uuid, '[1]')$$,
  'P0001', 'invalid_input', '새 행도 길이가 다르면 거부(직접 입력 0개인 초안)');

-- 3. 직접 입력이 바뀌면 원가가 지워진다. 문만 바꾸면 남는다.
select tests.as_user(current_setting('t.c1')::uuid);
update public.quotes set input = jsonb_set(input, '{custom,0,price}', '60000') where id = current_setting('t.q')::uuid;
select tests.as_service();
select is((select count(*) from public.quote_costs where quote_id = current_setting('t.q')::uuid), 0::bigint,
  '직접 입력을 고치면 원가 행이 지워진다');

select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok($$insert into public.quote_costs (quote_id, custom) values (current_setting('t.q')::uuid, '[30000, null]')$$,
  '직접 입력을 고친 뒤 원가를 다시 넣는다');
update public.quotes set input = jsonb_set(input, '{discountPct}', '5') where id = current_setting('t.q')::uuid;
select tests.as_service();
select is((select count(*) from public.quote_costs where quote_id = current_setting('t.q')::uuid), 1::bigint,
  '문(할인)만 바꾸면 원가 행이 남는다');

-- 4. 서명된 견적안의 원가는 고정된다 (상태만 바꿔도 원가 행은 지워지지 않는다)
update public.quotes set status = 'signed' where id = current_setting('t.q')::uuid;
select is((select count(*) from public.quote_costs where quote_id = current_setting('t.q')::uuid), 1::bigint,
  '상태만 서명으로 바뀌면 원가 행은 남는다');
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$update public.quote_costs set custom = custom where quote_id = current_setting('t.q')::uuid$$,
  'P0001', 'quote_signed', '서명된 견적안의 원가는 못 고친다');
select tests.as_user(current_setting('t.c2')::uuid);
select throws_ok(
  $$insert into public.quote_costs (quote_id, custom) values (current_setting('t.q')::uuid, '[30000, null]')$$,
  '42501', null, '일반 구성원은 서명된 견적안에도 42501(상태를 드러내지 않는다)');

-- 5. 재견적
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok($$select set_config('t.r', public.quote_requote(current_setting('t.q')::uuid)::text, true)$$,
  '서명된 견적안을 재견적한다');
select is((select status from public.quotes where id = current_setting('t.r')::uuid), 'draft', '새 안은 draft');
select is((select source_quote_id from public.quotes where id = current_setting('t.r')::uuid), current_setting('t.q')::uuid, '원본을 가리킨다');
select is((select created_by from public.quotes where id = current_setting('t.r')::uuid), current_setting('t.c1')::uuid, '작성자는 호출자');
select is((select price_list_version_id from public.quotes where id = current_setting('t.r')::uuid),
  (select price_list_version_id from public.quotes where id = current_setting('t.q')::uuid), '같은 가격표 버전');
select is((select input from public.quotes where id = current_setting('t.r')::uuid),
  (select input from public.quotes where id = current_setting('t.q')::uuid), '같은 입력');
select isnt((select quote_no from public.quotes where id = current_setting('t.r')::uuid),
  (select quote_no from public.quotes where id = current_setting('t.q')::uuid), '새 번호');
select is((select custom from public.quote_costs where quote_id = current_setting('t.r')::uuid), '[30000, null]'::jsonb,
  '원가 행을 그대로 복사한다(리터럴과 비교)');
select tests.as_service();
select is((select count(*) from public.quote_costs where quote_id = current_setting('t.r')::uuid), 1::bigint,
  '복사된 원가 행은 한 개');
select is((select actor from public.audit_log where action = 'quote.requote' and entity_id = current_setting('t.r')),
  current_setting('t.c1')::uuid, '감사 기록의 행위자는 호출자');
select is((select detail ->> 'source' from public.audit_log where action = 'quote.requote' and entity_id = current_setting('t.r')),
  current_setting('t.q'), '감사 기록에 원본 id');

-- 6. 재견적 오류: 순서는 not_found > forbidden > conflict > consult_closed
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(format('select public.quote_requote(%L)', current_setting('t.r')), 'P0001', 'conflict', '초안으로는 재견적하지 않는다');
select tests.as_user(current_setting('t.c2')::uuid);
select throws_ok(format('select public.quote_requote(%L)', current_setting('t.q')), 'P0001', 'not_found', '안 보이는 상담의 견적안은 not_found');
select tests.as_user(current_setting('t.viewer')::uuid);
select throws_ok(format('select public.quote_requote(%L)', current_setting('t.q')), 'P0001', 'forbidden', 'view_all만으로는 재견적 못 한다');
select tests.as_user(current_setting('t.other_owner')::uuid);
select throws_ok(format('select public.quote_requote(%L)', current_setting('t.q')), 'P0001', 'not_found', '다른 업체 견적안은 not_found');

-- 7. 종료된 상담: 원가 행 쓰기와 재견적 모두 consult_closed. 지워진 상담은 not_found
select tests.as_user(current_setting('t.c1')::uuid);
with ins as (
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (current_setting('t.x')::uuid, current_setting('t.pv')::uuid,
          '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')
  returning id
)
select set_config('t.qd', id::text, true) from ins;
with ins as (
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (current_setting('t.x')::uuid, current_setting('t.pv')::uuid,
          '{"doors":[],"areaId":null,"custom":[],"discountPct":0}')
  returning id
)
select set_config('t.qe', id::text, true) from ins;
select tests.as_service();
insert into public.quote_costs (tenant_id, quote_id, custom)
values (current_setting('t.co')::uuid, current_setting('t.qd')::uuid, '[]');
update public.consults set status = 'closed' where id = current_setting('t.x')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$insert into public.quote_costs (quote_id, custom) values (current_setting('t.qe')::uuid, '[]')$$,
  'P0001', 'consult_closed', '종료된 상담의 초안에는 원가 행을 못 넣는다');
select throws_ok(
  $$update public.quote_costs set custom = '[]' where quote_id = current_setting('t.qd')::uuid$$,
  'P0001', 'consult_closed', '종료된 상담의 초안 원가 행은 못 고친다');
select throws_ok(format('select public.quote_requote(%L)', current_setting('t.q')), 'P0001', 'consult_closed', '종료된 상담에는 재견적으로도 못 만든다');
select tests.as_service();
update public.consults set status = 'open' where id = current_setting('t.x')::uuid;
update public.consults set deleted_at = now() where id = current_setting('t.x')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(format('select public.quote_requote(%L)', current_setting('t.q')), 'P0001', 'not_found', '지워진 상담의 견적안은 not_found');

-- 8. 함수 권한
select tests.as_service();
select ok(has_function_privilege('authenticated', 'public.quote_requote(uuid)', 'execute'), '재견적은 authenticated가 부른다');
select ok(not has_function_privilege('anon', 'public.quote_requote(uuid)', 'execute'), '재견적은 anon이 못 부른다');
select ok(not has_function_privilege('service_role', 'public.quote_requote(uuid)', 'execute'), '재견적은 service_role이 못 부른다(서명 함수만 service_role)');
select ok(not has_function_privilege('authenticated', 'private.quote_costs_guard()', 'execute'), '원가 트리거 함수는 API 역할이 못 부른다');
select ok(not has_function_privilege('authenticated', 'private.quotes_custom_changed()', 'execute'), '견적안 트리거 함수는 API 역할이 못 부른다');
select ok(has_function_privilege('authenticated', 'private.valid_quote_costs(jsonb)', 'execute'), '원가 모양 검사는 authenticated가 쓴다(CHECK)');

select * from finish();
rollback;
