-- 일정 표와 조회·저장·취소 (0025)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.owner', tests.make_user('sch-owner@sch.test')::text, true);
select set_config('t.c1', tests.make_user('sch-c1@sch.test')::text, true);
select set_config('t.c2', tests.make_user('sch-c2@sch.test')::text, true);
select set_config('t.st', tests.make_user('sch-staff@sch.test')::text, true);
select set_config('t.other', tests.make_user('sch-other@sch.test')::text, true);
insert into public.tenants (name, slug) values ('일정 업체', 'sch-co'), ('일정 타사', 'sch-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'sch-co'), true);
select set_config('t.co2', (select id::text from public.tenants where slug = 'sch-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.c2')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.st')::uuid, 'staff'),
  (current_setting('t.co2')::uuid, current_setting('t.other')::uuid, 'owner');
update public.profiles set display_name = '최기사' where id = current_setting('t.st')::uuid;

insert into public.price_list_versions (tenant_id, seq, doc)
values (current_setting('t.co')::uuid, 1, '{"products":[{"id":"p1","name":"삼연동","price":100000}]}');
select set_config('t.pv', (select id::text from public.price_list_versions where tenant_id = current_setting('t.co')::uuid), true);

-- Z: c1의 서명 완료 상담(문 1종 2짝). X: c1의 서명 전 상담. K: c1의 종료 상담.
select set_config('t.z', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.k', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
update public.consults set customer_name = '김고객', customer_phone = '010-1111-2222', site_address = '마포구 1', memo = '비밀메모'
where id = current_setting('t.z')::uuid;
update public.consults set status = 'closed' where id = current_setting('t.k')::uuid;
insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
values (current_setting('t.co')::uuid, current_setting('t.z')::uuid, current_setting('t.pv')::uuid,
        '{"doors":[{"label":"안방","productId":"p1","options":[],"context":{"widthMm":900,"heightMm":2100,"qty":2,"flags":{}}}],"areaId":null,"custom":[],"discountPct":0}',
        current_setting('t.c1')::uuid);
select set_config('t.qz', (select id::text from public.quotes where consult_id = current_setting('t.z')::uuid), true);
select tests.as_service();
select public.quote_sign_commit(current_setting('t.c1')::uuid, current_setting('t.qz')::uuid, 1, '김고객',
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', '{"input":{},"result":{"total":1000}}', '{"total":600}', '<html></html>', '{"name":"업체"}');

select set_config('t.today', ((now() at time zone 'Asia/Seoul')::date)::text, true);
select set_config('t.d7', (current_setting('t.today')::date + 7)::text, true);
select set_config('t.past', (current_setting('t.today')::date - 3)::text, true);

-- 1. 실행 권한과 표 접근
select ok(not has_function_privilege('anon', 'public.schedule_list(date,date,uuid,date)', 'execute'), 'anon은 목록을 못 부른다');
select ok(not has_function_privilege('anon', 'public.schedule_save(uuid,integer,uuid,text,date,time,text,uuid[])', 'execute'), 'anon은 저장을 못 부른다');
select ok(not has_function_privilege('anon', 'public.schedule_cancel(uuid,integer)', 'execute'), 'anon은 취소를 못 부른다');
select ok(not has_function_privilege('anon', 'public.schedule_busy(uuid,date,uuid)', 'execute'), 'anon은 겹침 확인을 못 부른다');
select ok(not has_table_privilege('authenticated', 'private.schedules', 'select'), '일정 표는 직접 못 읽는다');
select ok(not has_table_privilege('authenticated', 'private.schedule_crew', 'select'), '배정 표는 직접 못 읽는다');

-- 2. 저장
select tests.as_user(current_setting('t.c1')::uuid);
select set_config('t.s1', public.schedule_save(null, null, current_setting('t.z')::uuid, 'install', current_setting('t.d7')::date,
  '14:00', '열쇠는 관리실', array[current_setting('t.st')::uuid])::text, true);
select ok(current_setting('t.s1') <> '', '작성자가 시공 일정을 만들고 시공팀을 배정한다');
select set_config('t.m1', public.schedule_save(null, null, current_setting('t.x')::uuid, 'measure', current_setting('t.d7')::date,
  null, '', null)::text, true);
select ok(current_setting('t.m1') <> '', '서명 전에도 실측 일정을 만든다');
select throws_ok(format('select public.schedule_save(null, null, %L, %L, %L, null, %L, null)', current_setting('t.z'), 'as', current_setting('t.d7'), ''),
                 'P0001', 'invalid_input', '모르는 종류');
select throws_ok(format('select public.schedule_save(null, null, %L, %L, %L, null, %L, array[%L::uuid])',
                        current_setting('t.z'), 'install', current_setting('t.d7'), '', current_setting('t.other')),
                 'P0001', 'invalid_input', '타사 사용자는 배정할 수 없다');
select throws_ok(format('select public.schedule_save(null, null, %L, %L, %L, null, %L, null)', current_setting('t.z'), 'install', current_setting('t.d7'), repeat('가', 501)),
                 'P0001', 'invalid_input', '메모 500자 초과');
select throws_ok(format('select public.schedule_save(null, null, %L, %L, %L, null, %L, null)', current_setting('t.k'), 'measure', current_setting('t.d7'), ''),
                 'P0001', 'consult_closed', '종료 상담에는 못 만든다');
select throws_ok(format('select public.schedule_save(%L, 9, %L, %L, %L, null, %L, null)', current_setting('t.s1'), current_setting('t.z'), 'install', current_setting('t.d7'), ''),
                 'P0001', 'conflict', '낡은 버전');
select throws_ok(format('select public.schedule_save(%L, 1, %L, %L, %L, null, %L, null)', current_setting('t.s1'), current_setting('t.x'), 'install', current_setting('t.d7'), ''),
                 'P0001', 'not_found', '다른 상담의 일정 id');
select tests.as_user(current_setting('t.c2')::uuid);
select throws_ok(format('select public.schedule_save(null, null, %L, %L, %L, null, %L, null)', current_setting('t.z'), 'install', current_setting('t.d7'), ''),
                 'P0001', 'not_found', '못 보는 상담에는 못 만든다');
select is(jsonb_array_length(public.schedule_list(null, null, null, null)), 0, '무관한 영업에게는 안 보인다');

select tests.as_service();
update public.memberships set perms = '{"crew":false}' where user_id = current_setting('t.c1')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(format('select public.schedule_save(null, null, %L, %L, %L, null, %L, array[%L::uuid])',
                        current_setting('t.z'), 'install', current_setting('t.d7'), '', current_setting('t.st')),
                 'P0001', 'forbidden', 'crew 없이 배정 불가');
select lives_ok(format('select public.schedule_save(%L, 1, %L, %L, %L, %L, %L, array[%L::uuid])',
                       current_setting('t.s1'), current_setting('t.z'), 'install', current_setting('t.d7'), '14:00', '열쇠는 관리실', current_setting('t.st')),
                '담당자가 그대로면 crew 없이도 고친다');
select tests.as_service();
update public.memberships set perms = '{}' where user_id = current_setting('t.c1')::uuid;
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(format('select public.schedule_save(null, null, %L, %L, %L, null, %L, null)', current_setting('t.z'), 'install', current_setting('t.d7'), ''),
                 'P0001', 'forbidden', '중지 업체는 못 쓴다');
select tests.as_service();
update public.tenants set status = 'active' where id = current_setting('t.co')::uuid;

-- 3. 시공팀의 좁은 보기
select tests.as_user(current_setting('t.st')::uuid);
select is(jsonb_array_length(public.schedule_list(null, null, null, null)), 1, '배정된 일정만');
select set_config('t.row', (public.schedule_list(null, null, null, null) -> 0)::text, true);
select is(array(select k from jsonb_object_keys(current_setting('t.row')::jsonb) k order by k collate "C"),
          array['atTime','canAssign','canDone','canEdit','canUndo','cancelledAt','consultId','consultStatus','crew','customerName',
                'customerPhone','doneAt','doors','id','kind','memo','onDate','otherInstalls','siteAddress','version'],
          '원소의 키는 정해진 것뿐');
select is(array(select k from jsonb_object_keys(current_setting('t.row')::jsonb -> 'doors' -> 0) k order by k collate "C"),
          array['heightMm','label','product','qty','widthMm'], '문은 다섯 키뿐');
select is(current_setting('t.row')::jsonb -> 'doors' -> 0,
          '{"label":"안방","product":"삼연동","widthMm":900,"heightMm":2100,"qty":2}'::jsonb, '문 내용');
select is(current_setting('t.row')::jsonb ->> 'customerPhone', '010-1111-2222', '현장 연락처');
select is(current_setting('t.row')::jsonb ->> 'atTime', '14:00', '시간은 HH:MM');
select is(current_setting('t.row')::jsonb -> 'crew' -> 0 ->> 'name', '최기사', '담당자 이름');
select ok(current_setting('t.row') !~ '비밀메모', '상담 메모가 없다');
select is(current_setting('t.row')::jsonb -> 'canEdit', 'false'::jsonb, '고칠 수 없다');
select is(current_setting('t.row')::jsonb -> 'canDone', 'false'::jsonb, 'end_done이 없으면 시공 완료 불가');
select is((select count(*) from public.consults), 0::bigint, '상담 0행');
select is((select count(*) from public.quotes), 0::bigint, '견적 0행');
select is((select count(*) from public.quote_signatures), 0::bigint, '서명본 0행');
select is((select count(*) from public.quote_costs), 0::bigint, '원가 0행');
select throws_ok('select * from private.schedules', '42501', null, '일정 표 직접 조회 거부');
select throws_ok(format('select public.schedule_cancel(%L, 2)', current_setting('t.s1')), 'P0001', 'forbidden', '배정만으로는 취소 불가');
select throws_ok(format('select public.schedule_save(%L, 2, %L, %L, %L, null, %L, null)', current_setting('t.s1'), current_setting('t.z'), 'install', current_setting('t.d7'), ''),
                 'P0001', 'forbidden', '배정만으로는 수정 불가');

-- 4. 타사
select tests.as_user(current_setting('t.other')::uuid);
select is(jsonb_array_length(public.schedule_list(null, null, null, null)), 0, '타사 0');
select throws_ok(format('select public.schedule_cancel(%L, 2)', current_setting('t.s1')), 'P0001', 'not_found', '타사는 취소 불가');
select throws_ok(format('select public.schedule_save(null, null, %L, %L, %L, null, %L, null)', current_setting('t.z'), 'install', current_setting('t.d7'), ''),
                 'P0001', 'not_found', '타사 상담에 생성 불가');
select is(public.schedule_busy(current_setting('t.st')::uuid, current_setting('t.d7')::date, null), '[]'::jsonb, '타사 구성원의 일정은 안 알려 준다');

-- 5. 범위·상담 거르기·지난 일정
select tests.as_user(current_setting('t.c1')::uuid);
select is(jsonb_array_length(public.schedule_list(null, null, null, null)), 2, '작성자는 두 건');
select is(public.schedule_list(null, null, null, null) -> 0 ->> 'kind', 'install', '시간 있는 일정이 먼저');
select is(jsonb_array_length(public.schedule_list(null, null, current_setting('t.x')::uuid, null)), 1, '상담으로 거른다');
select is(jsonb_array_length(public.schedule_list(current_setting('t.d7')::date + 1, null, null, null)), 0, '범위 밖');
select set_config('t.m2', public.schedule_save(null, null, current_setting('t.x')::uuid, 'measure', current_setting('t.past')::date,
  null, '', null)::text, true);
select is(jsonb_array_length(public.schedule_list(current_setting('t.today')::date, null, null, null)), 2, '지난 일정은 범위에 없다');
select is(jsonb_array_length(public.schedule_list(current_setting('t.today')::date, null, null, current_setting('t.today')::date)), 3, '끝내지 않은 지난 일정은 넣는다');

-- 6. 겹침 확인
select tests.as_user(current_setting('t.owner')::uuid);
select is(public.schedule_busy(current_setting('t.st')::uuid, current_setting('t.d7')::date, null),
          '[{"atTime":"14:00","kind":"install"}]'::jsonb, '시간과 종류만');
select is(public.schedule_busy(current_setting('t.st')::uuid, current_setting('t.d7')::date, current_setting('t.s1')::uuid),
          '[]'::jsonb, '고치는 일정은 뺀다');
select tests.as_user(current_setting('t.st')::uuid);
select throws_ok(format('select public.schedule_busy(%L, %L, null)', current_setting('t.st'), current_setting('t.d7')), 'P0001', 'forbidden', 'crew 없이는 못 부른다');

-- 7. 취소
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(format('select public.schedule_cancel(%L, 1)', current_setting('t.s1')), 'P0001', 'conflict', '낡은 버전으로 취소 불가');
select lives_ok(format('select public.schedule_cancel(%L, 2)', current_setting('t.s1')), '취소');
select throws_ok(format('select public.schedule_save(%L, 3, %L, %L, %L, null, %L, null)', current_setting('t.s1'), current_setting('t.z'), 'install', current_setting('t.d7'), ''),
                 'P0001', 'schedule_locked', '취소한 일정은 못 고친다');
select ok((select e ->> 'cancelledAt' from jsonb_array_elements(public.schedule_list(null, null, null, null)) e
           where e ->> 'id' = current_setting('t.s1')) is not null, '취소한 일정은 기록으로 남는다');
select tests.as_user(current_setting('t.owner')::uuid);
select is(public.schedule_busy(current_setting('t.st')::uuid, current_setting('t.d7')::date, null), '[]'::jsonb, '취소한 일정은 겹치지 않는다');
select tests.as_service();
select is((select count(*) from public.audit_log where action = 'schedule.cancel' and tenant_id = current_setting('t.co')::uuid), 1::bigint, '취소 감사 기록');

-- 8. 종료 상담의 일정은 숨긴다
update public.consults set status = 'closed' where id = current_setting('t.x')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select is(jsonb_array_length(public.schedule_list(null, null, current_setting('t.x')::uuid, null)), 0, '종료 상담의 일정은 안 보인다');
select tests.as_service();
update public.consults set status = 'open' where id = current_setting('t.x')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select is(jsonb_array_length(public.schedule_list(null, null, current_setting('t.x')::uuid, null)), 2, '재개하면 다시 보인다');

-- 9. 구성원 삭제: 배정만 사라진다
select set_config('t.s2', public.schedule_save(null, null, current_setting('t.z')::uuid, 'install', current_setting('t.d7')::date,
  '09:00', '', array[current_setting('t.st')::uuid])::text, true);
select tests.as_service();
delete from public.memberships where user_id = current_setting('t.st')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select is((select e -> 'crew' from jsonb_array_elements(public.schedule_list(null, null, null, null)) e
           where e ->> 'id' = current_setting('t.s2')), '[]'::jsonb, '일정은 남고 배정만 사라진다');

select * from finish();
rollback;
