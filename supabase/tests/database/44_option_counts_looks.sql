-- 개수 입력 옵션과 3D 문 새 모양 값 (0044)
begin;
select no_plan();
set local client_min_messages = warning;

select set_config('t.owner', tests.make_user('counts@count.test')::text, true);
insert into public.tenants (name, slug) values ('개수 업체', 'count-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'count-co'), true);

select lives_ok(
  $$insert into public.option_groups (tenant_id, name, select_mode, unit)
    values (current_setting('t.co')::uuid, '개수', 'multi', 'per_count')$$,
  '옵션 그룹은 개수 입력 단위를 쓸 수 있다');
select throws_ok(
  $$insert into public.auto_items (tenant_id, name, price, unit, "when")
    values (current_setting('t.co')::uuid, 'A', 1, 'per_count', '{"match":"all","conds":[]}')$$,
  '23514', null, '자동 항목에는 쓸 수 없다');

select is(private.composite_option_look(v.look), v.look, '새 모양 값은 그대로 내보낸다: ' || v.look::text)
from (values
  ('{"glass":"aqua"}'::jsonb), ('{"glass":"reeded"}'), ('{"glass":"fluted"}'),
  ('{"glass":"bronze_wire"}'), ('{"glass":"titanium_wire"}'), ('{"glass":"satin"}'), ('{"glass":"bronze_satin"}'),
  ('{"glass":"gray_satin"}'), ('{"glass":"white"}'), ('{"glass":"bp"}'), ('{"glass":"bp_beige"}'), ('{"glass":"reeded_gray"}'),
  ('{"glass":"reeded_bronze"}'), ('{"glass":"fabric"}'), ('{"glass":"fabric_brown"}'), ('{"bars":"partial"}'), ('{"part":"arch"}'),
  ('{"part":"half_arch"}'), ('{"part":"panel"}'), ('{"part":"split"}'), ('{"part":"band"}'),
  ('{"handle":"recessed_gold"}'), ('{"handle":"knob_black"}'), ('{"handle":"gs191"}'), ('{"handle":"gs161"}'),
  ('{"handle":"acrylic"}'), ('{"handle":"wood"}'), ('{"wood":"#C2AA79"}'), ('{"design":"ONE-23"}'), ('{"design":"SOLO-12"}'), ('{"design":"ASYM-15"}'), ('{"design":"TRIPLE-21"}'), ('{"design":"PAIR-11"}'),
  ('{"rail":"gold"}'), ('{"switch":"oval_black"}'), ('{"sensor":"exposed"}')
) v (look);
select is(private.composite_option_look('{"part":"x"}'), null, '모르는 값은 내보내지 않는다');
select is(private.composite_option_look('{"glass":"x"}'), null, '모르는 유리도 내보내지 않는다');
select is(private.composite_option_look(v.look), null, '목록 밖 값은 내보내지 않는다: ' || v.look::text)
from (values
  ('{"wood":"oak"}'::jsonb), ('{"design":"ONE-1"}'), ('{"design":"TWO-01"}'), ('{"design":"ONE-00"}'), ('{"design":"ONE-24"}'), ('{"design":"SOLO-13"}'),
  ('{"design":"ASYM-16"}'), ('{"design":"TRIPLE-22"}'), ('{"design":"PAIR-12"}'), ('{"rail":"pink"}'), ('{"switch":"square"}'),
  ('{"sensor":1}'), ('{"part":"sensor"}')
) v (look);

insert into public.memberships (tenant_id, user_id, role)
  values (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner');
insert into public.price_list_versions (tenant_id, seq, doc) values
  (current_setting('t.co')::uuid, 1, '{"products":[{"id":"p1","name":"P","price":1000,"cost":100}],"options":[],"autoItems":[]}');
select set_config('t.pv', (select id::text from public.price_list_versions where tenant_id = current_setting('t.co')::uuid), true);
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid)::text, true);

select tests.as_user(current_setting('t.owner')::uuid);
with ins as (
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (current_setting('t.x')::uuid, current_setting('t.pv')::uuid,
    '{"doors":[{"label":"a","counts":{"o":3}}],"areaId":null,"custom":[],"discountPct":0}')
  returning id
)
select set_config('t.q', id::text, true) from ins;

select set_config('request.headers', '{"x-client-info":"old"}', true);
select throws_ok(
  $$update public.quotes set input = input #- '{doors,0,counts}' where id = current_setting('t.q')::uuid$$,
  'P0001', 'conflict', '예전 화면은 개수가 있는 견적을 못 덮어쓴다');
-- 여닫이 방식의 보호는 개수·열림 방향이 없는 견적으로 따로 본다(있으면 그 조건이 대신 걸린다)
select set_config('request.headers', '', true);
with ins as (
  insert into public.quotes (consult_id, price_list_version_id, input)
  values (current_setting('t.x')::uuid, current_setting('t.pv')::uuid,
    '{"doors":[{"label":"a","swing":"both"}],"areaId":null,"custom":[],"discountPct":0}')
  returning id
)
select set_config('t.s', id::text, true) from ins;
select set_config('request.headers', '{"x-client-info":"old"}', true);
select throws_ok(
  $$update public.quotes set input = input #- '{doors,0,swing}' where id = current_setting('t.s')::uuid$$,
  'P0001', 'conflict', '예전 화면은 여닫이 방식이 있는 견적을 못 덮어쓴다');
select set_config('request.headers', '{"x-munora-quote":"2"}', true);
select lives_ok(
  $$update public.quotes set input = input #- '{doors,0,swing}' where id = current_setting('t.s')::uuid$$,
  '새 화면은 여닫이 방식을 바꿀 수 있다');
select set_config('request.headers', '{"x-munora-quote":"2"}', true);
select lives_ok(
  $$update public.quotes set input = input #- '{doors,0,counts}' where id = current_setting('t.q')::uuid$$,
  '새 화면은 개수를 바꿀 수 있다');

select throws_ok(
  format($$update public.quotes set input = jsonb_set(input, '{doors,0,counts}', %L::jsonb) where id = %L$$, bad, current_setting('t.q')),
  '23514', null, '잘못된 개수는 저장하지 않는다: ' || bad)
from (values ('{"o":0}'), ('{"o":1000}'), ('{"o":1.5}'), ('{"o":"3"}'), ('{"o":{}}'), ('{"o":3,"p":-1}'), ('5'), ('"3"'), ('[]'), ('{"o":[]}'), ('[{"o":5}]'), ('{"o":[3]}'), ('null')) as t(bad);
select lives_ok(
  $$update public.quotes set input = jsonb_set(input, '{doors,0,counts}', '{"o":1,"p":999}') where id = current_setting('t.q')::uuid$$,
  '1과 999는 저장한다');

select * from finish();
rollback;
