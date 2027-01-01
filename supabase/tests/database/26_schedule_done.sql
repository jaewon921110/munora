-- 시공 완료와 완료 취소 (0025)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터. 날짜는 모두 업체 시간대(Asia/Seoul) 기준이다(current_date는 UTC라 CI 시각에 따라 깨진다).
select set_config('t.owner', tests.make_user('dn-owner@dn.test')::text, true);
select set_config('t.c1', tests.make_user('dn-c1@dn.test')::text, true);
select set_config('t.c2', tests.make_user('dn-c2@dn.test')::text, true);
select set_config('t.st', tests.make_user('dn-staff@dn.test')::text, true);
insert into public.tenants (name, slug) values ('완료 일정 업체', 'dn-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'dn-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.c2')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.st')::uuid, 'staff');
select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);
select set_config('t.today', ((now() at time zone 'Asia/Seoul')::date)::text, true);

select set_config('t.snap', '{"input":{},"result":{"total":1000}}', true);
select set_config('t.png', 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', true);

create function pg_temp.draft(p_consult uuid) returns uuid
language sql
as $$
  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
  values (current_setting('t.co')::uuid, p_consult, current_setting('t.pv')::uuid,
          '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.c1')::uuid)
  returning id
$$;

create function pg_temp.signed_consult() returns uuid
language plpgsql
as $$
declare
  v_c uuid := tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid);
begin
  perform public.quote_sign_commit(current_setting('t.c1')::uuid, pg_temp.draft(v_c), 1, '김고객', current_setting('t.png'),
    current_setting('t.snap')::jsonb, '{"total":600}', '<html></html>', '{"name":"업체"}');
  return v_c;
end;
$$;

-- Z: 서명 완료 + 승인 링크가 대기 중인 초안. Y: 서명 완료. X: 서명 전.
select set_config('t.z', pg_temp.signed_consult()::text, true);
select set_config('t.y', pg_temp.signed_consult()::text, true);
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.qd', pg_temp.draft(current_setting('t.z')::uuid)::text, true);
select set_config('t.token', public.quote_approval_create(current_setting('t.c1')::uuid, current_setting('t.qd')::uuid, 1,
  current_setting('t.snap')::jsonb, '{"total":600}', '<html></html>', '{"name":"업체"}') ->> 'token', true);

create function pg_temp.mk(p_consult uuid, p_kind text, p_days integer, p_crew uuid[]) returns uuid
language sql
as $$
  select public.schedule_save(null, null, p_consult, p_kind, current_setting('t.today')::date + p_days, null, '', p_crew)
$$;
grant execute on function pg_temp.mk(uuid, text, integer, uuid[]) to authenticated;

select tests.as_user(current_setting('t.owner')::uuid);
select set_config('t.a', pg_temp.mk(current_setting('t.z')::uuid, 'install', -1, array[current_setting('t.st')::uuid])::text, true);
select set_config('t.b', pg_temp.mk(current_setting('t.z')::uuid, 'install', 7, null)::text, true);
select set_config('t.mz', pg_temp.mk(current_setting('t.z')::uuid, 'measure', -5, array[current_setting('t.st')::uuid])::text, true);
select set_config('t.mx', pg_temp.mk(current_setting('t.x')::uuid, 'measure', 0, array[current_setting('t.st')::uuid])::text, true);
select set_config('t.ix', pg_temp.mk(current_setting('t.x')::uuid, 'install', -1, null)::text, true);
select set_config('t.iy', pg_temp.mk(current_setting('t.y')::uuid, 'install', 0, array[current_setting('t.st')::uuid])::text, true);

-- 1. 실행 권한
select tests.as_service();
select ok(not has_function_privilege('anon', 'public.schedule_done(uuid,integer)', 'execute'), 'anon은 완료를 못 부른다');
select ok(not has_function_privilege('anon', 'public.schedule_undone(uuid,integer)', 'execute'), 'anon은 완료 취소를 못 부른다');

-- 2. 누가, 언제
select tests.as_user(current_setting('t.st')::uuid);
select throws_ok(format('select public.schedule_done(%L, 1)', current_setting('t.a')), 'P0001', 'forbidden', 'end_done 없는 시공팀은 시공 완료 불가');
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(format('select public.schedule_done(%L, 1)', current_setting('t.a')), 'P0001', 'forbidden', '상담 작성자라도 end_done이 필요하다');
select tests.as_user(current_setting('t.c2')::uuid);
select throws_ok(format('select public.schedule_done(%L, 1)', current_setting('t.a')), 'P0001', 'not_found', '못 보는 일정');
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(format('select public.schedule_done(%L, 1)', current_setting('t.b')), 'P0001', 'future_date', '미래 날짜는 완료 불가');
select throws_ok(format('select public.schedule_done(%L, 1)', current_setting('t.ix')), 'P0001', 'not_signed', '서명 전 시공 완료 불가');

select tests.as_user(current_setting('t.st')::uuid);
select lives_ok(format('select public.schedule_done(%L, 1)', current_setting('t.mx')), '서명 전에도 실측은 배정만으로 완료');
select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.st')::uuid);
select throws_ok(format('select public.schedule_done(%L, 1)', current_setting('t.mz')), 'P0001', 'forbidden', '배정만으로도 중지 업체는 못 쓴다');
select tests.as_service();
update public.tenants set status = 'active' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.st')::uuid);
select lives_ok(format('select public.schedule_done(%L, 1)', current_setting('t.mz')), '실측 완료');
select tests.as_service();
select is((select status from public.consults where id = current_setting('t.z')::uuid), 'signed', '실측 완료는 상담 상태를 안 바꾼다');

-- 3. 시공 완료
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok(format('select public.schedule_done(%L, 1)', current_setting('t.iy')), '업체 오늘 날짜의 시공은 당일 완료');
select lives_ok(format('select public.schedule_done(%L, 1)', current_setting('t.a')), '시공 완료');
select tests.as_service();
select is((select status from public.consults where id = current_setting('t.z')::uuid), 'done', '상담이 done');
select is((select done_on from public.consults where id = current_setting('t.z')::uuid), current_setting('t.today')::date - 1,
          '누른 날이 아니라 일정 날짜');
select isnt((select cancelled_at from private.schedules where id = current_setting('t.b')::uuid), null, '남은 시공 일정은 취소');
select is((select status from public.quote_approvals where quote_id = current_setting('t.qd')::uuid), 'void', '대기 링크 무효');
select throws_ok(format('select public.quote_approval_approve(%L, %L, %L, %L)', current_setting('t.token'), '김고객',
                        current_setting('t.png'), '<html></html>'), 'P0001', 'conflict', '고객이 눌러도 서명 안 됨');
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(format('select public.schedule_done(%L, 1)', current_setting('t.a')), 'P0001', 'conflict', '낡은 버전: 완료는 한 번');
select throws_ok(format('select public.schedule_done(%L, 2)', current_setting('t.a')), 'P0001', 'schedule_locked', '이미 완료');
select throws_ok(format('select public.schedule_save(%L, 2, %L, %L, %L, null, %L, null)', current_setting('t.a'), current_setting('t.z'),
                        'install', current_setting('t.today'), ''), 'P0001', 'schedule_locked', '완료한 일정은 못 고친다');
select throws_ok(format('select public.schedule_cancel(%L, 2)', current_setting('t.a')), 'P0001', 'schedule_locked', '완료한 일정은 취소 불가');

-- 4. 완료 뒤 재방문
select set_config('t.c', pg_temp.mk(current_setting('t.z')::uuid, 'install', 0, array[current_setting('t.st')::uuid])::text, true);
select lives_ok(format('select public.schedule_done(%L, 1)', current_setting('t.c')), '재방문 완료');
select tests.as_service();
select is((select done_on from public.consults where id = current_setting('t.z')::uuid), current_setting('t.today')::date - 1,
          '재방문은 완료일을 안 바꾼다');
update public.memberships set perms = '{"end_done":true}' where user_id = current_setting('t.st')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select set_config('t.d', pg_temp.mk(current_setting('t.z')::uuid, 'install', 0, array[current_setting('t.st')::uuid])::text, true);
select tests.as_user(current_setting('t.st')::uuid);
select lives_ok(format('select public.schedule_done(%L, 1)', current_setting('t.d')), '배정 + end_done이면 시공 완료');
select tests.as_service();
update public.memberships set perms = '{}' where user_id = current_setting('t.st')::uuid;

-- 5. 완료 취소
select tests.as_user(current_setting('t.st')::uuid);
select throws_ok(format('select public.schedule_undone(%L, 2)', current_setting('t.a')), 'P0001', 'forbidden', 'end_done 없이 취소 불가');
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(format('select public.schedule_undone(%L, 1)', current_setting('t.c')), 'P0001', 'conflict', '낡은 버전');
select lives_ok(format('select public.schedule_undone(%L, 2)', current_setting('t.c')), '재방문 완료 취소');
select tests.as_service();
select is((select status from public.consults where id = current_setting('t.z')::uuid), 'done', '재방문 취소는 상담을 안 바꾼다');
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok(format('select public.schedule_undone(%L, 2)', current_setting('t.a')), '완료 취소');
select tests.as_service();
select is((select status from public.consults where id = current_setting('t.z')::uuid), 'signed', '서명 확정으로 돌아간다');
select is((select done_on from public.consults where id = current_setting('t.z')::uuid), null, '완료일을 비운다');
select is((select done_at from private.schedules where id = current_setting('t.a')::uuid), null, '일정은 다시 예정');
select isnt((select cancelled_at from private.schedules where id = current_setting('t.b')::uuid), null, '함께 취소한 일정은 되살리지 않는다');
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(format('select public.schedule_undone(%L, 3)', current_setting('t.a')), 'P0001', 'conflict', '완료가 아니면 취소할 것이 없다');
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(format($q$update public.quotes set input = '{"doors":[{"w":1000}],"areaId":null,"custom":[],"discountPct":0}' where id = %L$q$,
                       current_setting('t.qd')), '취소 뒤에는 견적을 다시 고친다');

-- 6. 감사 기록
select tests.as_service();
select is((select count(*) from public.audit_log where tenant_id = current_setting('t.co')::uuid and action = 'consult.done'), 2::bigint, 'consult.done 2');
select is((select count(*) from public.audit_log where tenant_id = current_setting('t.co')::uuid and action = 'consult.undone'), 1::bigint, 'consult.undone 1');
select is((select count(*) from public.audit_log where tenant_id = current_setting('t.co')::uuid and action = 'schedule.done'), 6::bigint, 'schedule.done 6');
select is((select count(*) from public.audit_log where tenant_id = current_setting('t.co')::uuid and action = 'schedule.undone'), 2::bigint, 'schedule.undone 2');

-- 7. 종료한 완료 상담
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok(format('select public.consult_close(%L, (select version from public.consults where id = %L))',
                       current_setting('t.y'), current_setting('t.y')), '완료 상담 종료');
select throws_ok(format('select public.schedule_undone(%L, 2)', current_setting('t.iy')), 'P0001', 'consult_closed', '종료 상담은 완료 취소 불가');

select * from finish();
rollback;
