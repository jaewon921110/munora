-- 열림 방향을 모르는 예전 화면은 방향이 있는 견적 입력을 덮어쓰지 못한다 (0043)
begin;
select no_plan();
set local client_min_messages = warning;

select set_config('t.owner', tests.make_user('open-side@side.test')::text, true);
insert into public.tenants (name, slug) values ('방향 업체', 'side-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'side-co'), true);
insert into public.memberships (tenant_id, user_id, role)
  values (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner');
insert into public.price_list_versions (tenant_id, seq, doc) values
  (current_setting('t.co')::uuid, 1, '{"products":[{"id":"p1","name":"P","price":1000,"cost":100}],"options":[],"autoItems":[]}');
select set_config('t.pv', (select id::text from public.price_list_versions where tenant_id = current_setting('t.co')::uuid), true);
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid)::text, true);
select set_config('t.side', '{"doors":[{"label":"a","openSide":"right"}],"areaId":null,"custom":[],"discountPct":0}', true);
select set_config('t.bare', '{"doors":[{"label":"a"}],"areaId":null,"custom":[],"discountPct":0}', true);

select tests.as_user(current_setting('t.owner')::uuid);
with ins as (
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (current_setting('t.x')::uuid, current_setting('t.pv')::uuid, current_setting('t.side')::jsonb)
  returning id
)
select set_config('t.q', id::text, true) from ins;

-- 예전 화면: API 요청이지만 표시가 없다
select set_config('request.headers', '{"x-client-info":"old"}', true);
select throws_ok(
  $$update public.quotes set input = current_setting('t.bare')::jsonb where id = current_setting('t.q')::uuid$$,
  'P0001', 'conflict', '예전 화면의 직접 저장은 방향이 있는 견적을 못 덮어쓴다');
select throws_ok(
  $$select * from public.quote_input_update(current_setting('t.q')::uuid, 1, current_setting('t.bare')::jsonb, '[]')$$,
  'P0001', 'conflict', '원가를 확인하는 저장 함수로도 못 덮어쓴다');
select lives_ok(
  $$update public.quotes set input = input where id = current_setting('t.q')::uuid$$,
  '입력이 그대로인 갱신은 된다');
select is((select input #>> '{doors,0,openSide}' from public.quotes where id = current_setting('t.q')::uuid),
  'right', '거절한 뒤 방향이 남아 있다');

-- 새 화면: 표시를 보내면 방향을 바꾸거나 문을 뺄 수 있다
select set_config('request.headers', '{"x-munora-quote":"2"}', true);
select lives_ok(
  $$update public.quotes set input = jsonb_set(input, '{doors,0,openSide}', '"left"') where id = current_setting('t.q')::uuid$$,
  '새 화면은 방향을 바꾼다');
select lives_ok(
  $$update public.quotes set input = current_setting('t.bare')::jsonb where id = current_setting('t.q')::uuid$$,
  '새 화면은 방향이 있던 문을 뺄 수 있다');

-- 방향이 없는 견적은 예전 화면도 계속 고친다
select set_config('request.headers', '{"x-client-info":"old"}', true);
select lives_ok(
  $$update public.quotes set input = jsonb_set(input, '{discountPct}', '3') where id = current_setting('t.q')::uuid$$,
  '방향이 없는 견적은 예전 화면도 고친다');

select * from finish();
rollback;
