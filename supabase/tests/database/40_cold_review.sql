-- 0042: 큰 견적의 서명·승인, 잠금 도우미 권한
begin;
select no_plan();
set local client_min_messages = warning;

select set_config('t.c1', tests.make_user('cr-c1@cr.test')::text, true);
insert into public.tenants (name, slug) values ('큰 견적 업체', 'cr-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'cr-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor');
select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);

create function pg_temp.draft(p_consult uuid) returns uuid
language sql
as $$
  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
  values (current_setting('t.co')::uuid, p_consult, current_setting('t.pv')::uuid,
          '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.c1')::uuid)
  returning id
$$;

-- 약 300KB. 0042 전 상한(256KiB)을 넘는 정상 크기다.
select set_config('t.big', jsonb_build_object('input', '{}'::jsonb, 'result', jsonb_build_object('total', 1000),
  'lines', repeat('가', 100000))::text, true);
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.y', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.qx', pg_temp.draft(current_setting('t.x')::uuid)::text, true);
select set_config('t.qy', pg_temp.draft(current_setting('t.y')::uuid)::text, true);

select tests.as_service();
select lives_ok($$select public.quote_sign_commit(current_setting('t.c1')::uuid, current_setting('t.qx')::uuid, 1, '김고객',
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==', current_setting('t.big')::jsonb, '{"total":600}', '<html></html>', '{"name":"업체"}',
  p_signed_at => '2027-01-01T00:00:59Z')$$,
  '256KiB를 넘는 스냅샷도 현장 서명한다');
select is((select signed_at from public.quote_signatures where quote_id = current_setting('t.qx')::uuid),
  '2027-01-01T00:00:59Z'::timestamptz, '문서에 찍은 시각을 signed_at으로 남긴다');
select lives_ok($$select public.quote_approval_create(current_setting('t.c1')::uuid, current_setting('t.qy')::uuid, 1,
  current_setting('t.big')::jsonb, '{"total":600}', '<html></html>', '{"name":"업체"}')$$,
  '256KiB를 넘는 스냅샷도 승인 요청한다');

select ok(not has_function_privilege('authenticated', 'private.lock_quote(uuid,uuid)', 'execute'), '잠금 도우미는 직접 부를 수 없다');

-- 단위 전환: 권한이 있으면 한 번에, 없거나 실패하면 아무것도 바꾸지 않는다
select tests.as_service();
select set_config('t.owner', tests.make_user('cr-owner@cr.test')::text, true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner');
insert into public.option_groups (tenant_id, id, name, select_mode, unit) values
  (current_setting('t.co')::uuid, '00000000-0000-0000-0000-0000000000a1', '색상', 'single', 'fixed');
insert into public.options (tenant_id, group_id, name, price, cost) values
  (current_setting('t.co')::uuid, '00000000-0000-0000-0000-0000000000a1', '블랙', 60000, 30000);

create function pg_temp.opt() returns text
language sql
as $$ select price::text || '/' || coalesce(cost::text, '-') from public.options where group_id = '00000000-0000-0000-0000-0000000000a1' $$;
grant execute on function pg_temp.opt() to authenticated;

-- 화면이 본 옵션 목록
create function pg_temp.seen() returns jsonb
language sql
as $$ select coalesce(jsonb_agg(jsonb_build_array(o.id, o.price, o.cost) order by o.id), '[]'::jsonb)
  from public.options o where o.group_id = '00000000-0000-0000-0000-0000000000a1' $$;
grant execute on function pg_temp.seen() to authenticated;

select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok($$select public.option_group_set_unit('00000000-0000-0000-0000-0000000000a1', 'fixed', 'percent', null, '[]')$$,
  'P0001', 'not_found', '가격표 권한이 없으면 단위를 못 바꾼다');
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select public.option_group_set_unit('00000000-0000-0000-0000-0000000000a1', 'fixed', 'bogus', null, pg_temp.seen())$$,
  '23514', null, '틀린 단위는 거절한다');
select is(pg_temp.opt(), '60000/30000', '실패하면 옵션 금액이 남는다');
select throws_ok($$select public.option_group_set_unit('00000000-0000-0000-0000-0000000000a1', 'fixed', 'percent', null, '[]')$$,
  'P0001', 'conflict', '확인 창에 없던 옵션이 있으면 지우지 않는다');
select is(pg_temp.opt(), '60000/30000', '거절되면 옵션 금액이 남는다');
select lives_ok($$select public.option_group_set_unit('00000000-0000-0000-0000-0000000000a1', 'fixed', 'percent', null, pg_temp.seen())$$, '사장은 단위를 바꾼다');
-- 금액 저장의 필터: 바뀐 뒤의 단위를 보고, 옛 단위(고정)로 보낸 저장은 아무 행도 바꾸지 않는다
select is_empty($$update public.options o set price = 50 where o.group_id = '00000000-0000-0000-0000-0000000000a1' and public.option_is_percent(o) = false returning 1$$,
  '옛 단위로 입력한 금액은 저장되지 않는다');
select ok(not has_function_privilege('anon', 'public.option_is_percent(public.options)', 'execute'), '익명은 단위 필터를 부를 수 없다');
select is(pg_temp.opt(), '0/-', '옵션 금액을 0·비움으로 맞춘다');
update public.options set price = 15 where group_id = '00000000-0000-0000-0000-0000000000a1';
select throws_ok($$select public.option_group_set_unit('00000000-0000-0000-0000-0000000000a1', 'fixed', 'per_length', null, pg_temp.seen())$$,
  'P0001', 'conflict', '옛 화면이 본 단위와 다르면 바꾸지 않는다');
select is(pg_temp.opt(), '15/-', '충돌이면 금액이 남는다');
select tests.as_service();

-- 단위를 바꾸는 사이 업체가 중지되면 옵션 행을 잠그지 못한다. 잠그지 못한 금액을 확인한 것으로 치면
-- 비우기 전에 업체가 재개됐을 때 그 사이 바뀐 금액까지 지운다
create function pg_temp.suspend() returns trigger language plpgsql security definer
as $$ begin update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid; return null; end $$;
create trigger zz_test_suspend after update on public.option_groups
  for each statement execute function pg_temp.suspend();
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select public.option_group_set_unit('00000000-0000-0000-0000-0000000000a1', 'percent', 'fixed', null, pg_temp.seen())$$,
  'P0001', 'conflict', '잠그지 못한 금액은 확인한 것으로 치지 않는다');
select is(
  (select unit from public.option_groups where id = '00000000-0000-0000-0000-0000000000a1'), 'percent', '단위 변경도 되돌린다');
select is(pg_temp.opt(), '15/-', '금액도 남는다');
select tests.as_service();
drop trigger zz_test_suspend on public.option_groups;

-- 잠근 뒤에 막히는 경우: 비운 행이 확인한 수보다 적으면 전체를 되돌린다
create function pg_temp.skip() returns trigger language plpgsql as $$ begin return null; end $$;
create trigger zz_test_skip before update on public.options for each row execute function pg_temp.skip();
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select public.option_group_set_unit('00000000-0000-0000-0000-0000000000a1', 'percent', 'fixed', null, pg_temp.seen())$$,
  'P0001', 'forbidden', '옵션을 다 비우지 못하면 성공하지 않는다');
select is(
  (select unit from public.option_groups where id = '00000000-0000-0000-0000-0000000000a1'), 'percent', '단위 변경도 되돌린다');
select tests.as_service();
drop trigger zz_test_skip on public.options;

-- 하루 넘게 행 없이 남은 파일에는 뒤늦게 사진 행을 달 수 없다(파기와 겹치지 않게)
insert into storage.objects (bucket_id, name, created_at) values
  ('consult-photos', current_setting('t.co') || '/' || current_setting('t.y') || '/00000000-0000-0000-0000-0000000000b1.jpg', now() - interval '2 days'),
  ('consult-photos', current_setting('t.co') || '/' || current_setting('t.y') || '/00000000-0000-0000-0000-0000000000b2.jpg', now()),
  ('consult-photos', current_setting('t.co') || '/' || current_setting('t.y') || '/00000000-0000-0000-0000-0000000000b2.thumb.jpg', now());
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(format($$insert into public.consult_photos (id, consult_id, width, height)
  values ('00000000-0000-0000-0000-0000000000b1', %L, 10, 10)$$,
  current_setting('t.y')), 'P0001', 'photo_file_stale', '오래된 파일에는 행을 달지 않는다');
select lives_ok(format($$insert into public.consult_photos (id, consult_id, width, height)
  values ('00000000-0000-0000-0000-0000000000b2', %L, 10, 10)$$,
  current_setting('t.y')), '방금 올린 파일에는 행을 단다');

-- 승인 대기 견적안: 직접 쓰기는 상담을 잠그기 전에 거절한다(qy는 위에서 승인 요청했다)
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$update public.quotes set input = jsonb_set(input, '{discountPct}', '1') where id = current_setting('t.qy')::uuid$$,
  'P0001', 'quote_locked', '승인 대기 견적안은 고치지 않는다');
select throws_ok($$insert into public.quote_costs (quote_id, custom) values (current_setting('t.qy')::uuid, '[]')$$,
  'P0001', 'quote_locked', '승인 대기 견적안의 원가는 쓰지 않는다');

-- 직접 입력 저장: 읽은 원가와 지금 원가가 같을 때만 고친다
select tests.as_service();
select set_config('t.qz', pg_temp.draft(tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid))::text, true);
select set_config('t.in', '{"doors":[{"w":900}],"areaId":null,"custom":[{"name":"추가","qty":1,"price":100}],"discountPct":0}', true);
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select * from public.quote_input_update(current_setting('t.qz')::uuid, 1, current_setting('t.in')::jsonb, '[5000]')$$,
  'P0001', 'conflict', '읽은 뒤 원가가 바뀌었으면 거절한다');
select is((select count(*) from public.quote_input_update(current_setting('t.qz')::uuid, 9, current_setting('t.in')::jsonb, '[]')),
  0::bigint, '버전이 다르면 0행');
select is((select version from public.quote_input_update(current_setting('t.qz')::uuid, 1, current_setting('t.in')::jsonb, '[]')),
  2, '원가가 그대로면 저장하고 새 버전을 준다');
insert into public.quote_costs (quote_id, custom) values (current_setting('t.qz')::uuid, '[70]');
select throws_ok($$select * from public.quote_input_update(current_setting('t.qz')::uuid, 2, current_setting('t.in')::jsonb, '[]')$$,
  'P0001', 'conflict', '다른 기기가 넣은 원가가 있으면 지우지 않는다');

select throws_ok(format($$insert into public.consult_photos (consult_id, width, height) values (%L, 10, 10)$$, current_setting('t.y')),
  'P0001', 'photo_file_stale', '파일이 없는 사진 행은 받지 않는다');

-- 원가 저장: 견적안 버전과 읽은 원가가 그대로일 때만
select throws_ok($$select public.quote_costs_save(current_setting('t.qz')::uuid, 1, '[70]', '[80]')$$,
  'P0001', 'conflict', '견적안이 그 사이 바뀌었으면 원가를 쓰지 않는다');
select throws_ok($$select public.quote_costs_save(current_setting('t.qz')::uuid, 2, '[]', '[80]')$$,
  'P0001', 'conflict', '원가가 그 사이 바뀌었으면 덮지 않는다');
select lives_ok($$select public.quote_costs_save(current_setting('t.qz')::uuid, 2, '[70]', '[80]')$$, '그대로면 쓴다');
select is((select custom from public.quote_costs where quote_id = current_setting('t.qz')::uuid), '[80]'::jsonb, '원가가 바뀌었다');
-- 로그인한 사람에게는 원가 지우기 권한이 없어 소유자 역할로 지운다
select tests.as_service();
delete from public.quote_costs where quote_id = current_setting('t.qz')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok($$select public.quote_costs_save(current_setting('t.qz')::uuid, 2, '[]', '[90]')$$, '원가 행이 없으면 넣는다');
select throws_ok($$update public.quotes set input = input where id = current_setting('t.qy')::uuid$$,
  'P0001', 'quote_locked', '승인 대기 견적안은 값이 같아도 다시 저장하지 않는다');

-- ZIP 저장 직전: 다운로드 권한과 담는 상담의 열람 범위를 한 문장으로 본다
select tests.as_service();
select set_config('t.other', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid)::text, true);
update public.memberships set perms = '{"download":true,"view_all":false}' where user_id = current_setting('t.c1')::uuid;
create function pg_temp.may(p_consults text[], p_tenant uuid default current_setting('t.co')::uuid) returns boolean
language sql as $$ select public.case_download_allowed(p_tenant, p_consults::uuid[]) $$;
grant execute on function pg_temp.may(text[], uuid) to authenticated;
select tests.as_user(current_setting('t.c1')::uuid);
select ok(pg_temp.may(array[current_setting('t.x')]), '자기 상담은 받는다');
select ok(not pg_temp.may(array[current_setting('t.x'), current_setting('t.other')]), '볼 수 없는 상담이 하나라도 있으면 거절한다');
select ok(not pg_temp.may(array[current_setting('t.x')], gen_random_uuid()), '다른 업체로 묻으면 거절한다');
select tests.as_service();
update public.memberships set perms = '{"download":true,"view_all":true}' where user_id = current_setting('t.c1')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select ok(pg_temp.may(array[current_setting('t.x'), current_setting('t.other')]), '전체 보기면 남의 상담도 받는다');
select ok(not pg_temp.may(array[current_setting('t.x'), gen_random_uuid()::text]), '없는 상담이 있으면 거절한다');
select tests.as_service();
update public.memberships set perms = '{"download":false,"view_all":true}' where user_id = current_setting('t.c1')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select ok(not pg_temp.may(array[current_setting('t.x')]), '다운로드 권한이 없으면 거절한다');
select tests.as_service();
update public.consults set deleted_at = now() where id = current_setting('t.other')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select ok(not pg_temp.may(array[current_setting('t.other')]), '지운 상담은 받지 않는다');
select tests.as_service();
select ok(not has_function_privilege('anon', 'public.case_download_allowed(uuid,uuid[])', 'execute'), '익명은 부를 수 없다');

select * from finish();
rollback;
