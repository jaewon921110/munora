-- 가격표 버전, 문서 만들기, 적용 (0012)
-- 아래 price-doc 구간의 JSON은 packages/pricing/src/db-doc.test.ts가 읽어 엔진(parsePriceList·price)으로도 검사한다.
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할, 고정 id)
select set_config('t.owner', tests.make_user('pl-owner@pl.test')::text, true);
select set_config('t.staff', tests.make_user('pl-staff@pl.test')::text, true);
select set_config('t.empty_owner', tests.make_user('pl-empty@pl.test')::text, true);
insert into public.tenants (name, slug) values ('가격표 업체', 'pl-co'), ('빈 업체', 'pl-empty');
select set_config('t.co', (select id::text from public.tenants where slug = 'pl-co'), true);
select set_config('t.empty', (select id::text from public.tenants where slug = 'pl-empty'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.staff')::uuid, 'staff'),
  (current_setting('t.empty')::uuid, current_setting('t.empty_owner')::uuid, 'owner');

insert into public.products (tenant_id, id, name, price, cost, leaves, auto, sort_order, hidden) values
  (current_setting('t.co')::uuid, '10000000-0000-0000-0000-000000000001', '3연동', 1200000, null, 3, false, 1, false),
  (current_setting('t.co')::uuid, '10000000-0000-0000-0000-000000000002', '자동 3연동', 2400000, 1500000, 3, true, 2, false),
  (current_setting('t.co')::uuid, '10000000-0000-0000-0000-000000000003', '숨긴 상품', 1, null, 1, false, 3, true);
insert into public.option_groups (tenant_id, id, name, select_mode, required, unit, qty_basis, sort_order, hidden) values
  (current_setting('t.co')::uuid, '20000000-0000-0000-0000-000000000001', '색상', 'single', true, 'fixed', null, 1, false),
  (current_setting('t.co')::uuid, '20000000-0000-0000-0000-000000000002', '손잡이', 'single', true, 'per_qty', 'handle_leaves', 2, false),
  (current_setting('t.co')::uuid, '20000000-0000-0000-0000-000000000003', '레일', 'multi', false, 'per_length', null, 3, false),
  (current_setting('t.co')::uuid, '20000000-0000-0000-0000-000000000004', '할증', 'multi', false, 'percent', null, 4, false),
  (current_setting('t.co')::uuid, '20000000-0000-0000-0000-000000000005', '숨긴 그룹', 'single', true, 'fixed', null, 5, true);
insert into public.options (tenant_id, id, group_id, name, price, cost, sort_order, hidden) values
  (current_setting('t.co')::uuid, '30000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', '화이트', 0, null, 1, false),
  (current_setting('t.co')::uuid, '30000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001', '블랙', 30000, 20000, 2, false),
  (current_setting('t.co')::uuid, '30000000-0000-0000-0000-000000000003', '20000000-0000-0000-0000-000000000001', '숨긴 색', 50000, null, 3, true),
  (current_setting('t.co')::uuid, '30000000-0000-0000-0000-000000000004', '20000000-0000-0000-0000-000000000002', '바형', 40000, null, 1, false),
  (current_setting('t.co')::uuid, '30000000-0000-0000-0000-000000000007', '20000000-0000-0000-0000-000000000002', '센서손잡이', 60000, null, 2, false),
  (current_setting('t.co')::uuid, '30000000-0000-0000-0000-000000000005', '20000000-0000-0000-0000-000000000003', '하부레일', 30000, null, 0, false),
  (current_setting('t.co')::uuid, '30000000-0000-0000-0000-000000000006', '20000000-0000-0000-0000-000000000004', '야간', 10, 5, 0, false),
  (current_setting('t.co')::uuid, '30000000-0000-0000-0000-000000000009', '20000000-0000-0000-0000-000000000005', '옛 옵션', 0, null, 0, false);
insert into public.product_option_groups (tenant_id, product_id, group_id)
select current_setting('t.co')::uuid, p::uuid, g::uuid from (values
  ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002'),
  ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000003'),
  ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000004'),
  ('10000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000005'),
  ('10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000001'),
  ('10000000-0000-0000-0000-000000000002', '20000000-0000-0000-0000-000000000002')) v(p, g);
insert into public.product_disabled_options (tenant_id, product_id, option_id) values
  (current_setting('t.co')::uuid, '10000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000007'),
  (current_setting('t.co')::uuid, '10000000-0000-0000-0000-000000000001', '30000000-0000-0000-0000-000000000003');
insert into public.auto_items (tenant_id, id, name, price, unit, "when") values
  (current_setting('t.co')::uuid, '40000000-0000-0000-0000-000000000001', '고시 막판', 150000, 'fixed',
   '{"match":"all","conds":[{"type":"context_flag","flag":"kick"}]}');
insert into public.promo_rules (tenant_id, id, name, kind, amount_won, percent, "when", sort_order, hidden) values
  (current_setting('t.co')::uuid, '50000000-0000-0000-0000-000000000001', '자동+센서', 'amount', 50000, null,
   '{"match":"all","conds":[{"type":"product_flag","flag":"auto"},{"type":"option","optionId":"30000000-0000-0000-0000-000000000007"}]}', 1, false),
  (current_setting('t.co')::uuid, '50000000-0000-0000-0000-000000000002', '300만 이상', 'percent', null, 3,
   '{"match":"all","conds":[{"type":"subtotal_min","amount":3000000}]}', 2, false),
  (current_setting('t.co')::uuid, '50000000-0000-0000-0000-000000000003', '숨긴 할인', 'percent', null, 100,
   '{"match":"all","conds":[]}', 3, true);
insert into public.service_areas (tenant_id, id, name, fee, keywords, sort_order) values
  (current_setting('t.co')::uuid, '60000000-0000-0000-0000-000000000001', '서울', 50000, '{서울,강남}', 1),
  (current_setting('t.co')::uuid, '60000000-0000-0000-0000-000000000002', '출장비 없음', 0, '{}', 2);

-- price-doc:begin
select set_config('t.doc', $doc$
{"version":1,"looks":true,
 "settings":{"vatRatePct":10,"vatDisplay":"exclusive","maxDiscountPct":50,"discountWarnPct":20,"costEstimatePct":60},
 "products":[
  {"id":"10000000-0000-0000-0000-000000000001","name":"3연동","price":1200000,"leaves":3,"auto":false,
   "groupIds":["20000000-0000-0000-0000-000000000001","20000000-0000-0000-0000-000000000002","20000000-0000-0000-0000-000000000003","20000000-0000-0000-0000-000000000004"],
   "disabledOptionIds":["30000000-0000-0000-0000-000000000007"]},
  {"id":"10000000-0000-0000-0000-000000000002","name":"자동 3연동","price":2400000,"cost":1500000,"leaves":3,"auto":true,
   "groupIds":["20000000-0000-0000-0000-000000000001","20000000-0000-0000-0000-000000000002"],"disabledOptionIds":[]}],
 "groups":[
  {"id":"20000000-0000-0000-0000-000000000001","name":"색상","select":"single","required":true,"unit":"fixed"},
  {"id":"20000000-0000-0000-0000-000000000002","name":"손잡이","select":"single","required":true,"unit":"per_qty","qtyBasis":"handle_leaves"},
  {"id":"20000000-0000-0000-0000-000000000003","name":"레일","select":"multi","required":false,"unit":"per_length"},
  {"id":"20000000-0000-0000-0000-000000000004","name":"할증","select":"multi","required":false,"unit":"percent"}],
 "options":[
  {"id":"30000000-0000-0000-0000-000000000001","groupId":"20000000-0000-0000-0000-000000000001","name":"화이트","price":0},
  {"id":"30000000-0000-0000-0000-000000000002","groupId":"20000000-0000-0000-0000-000000000001","name":"블랙","price":30000,"cost":20000},
  {"id":"30000000-0000-0000-0000-000000000004","groupId":"20000000-0000-0000-0000-000000000002","name":"바형","price":40000},
  {"id":"30000000-0000-0000-0000-000000000007","groupId":"20000000-0000-0000-0000-000000000002","name":"센서손잡이","price":60000},
  {"id":"30000000-0000-0000-0000-000000000005","groupId":"20000000-0000-0000-0000-000000000003","name":"하부레일","price":30000},
  {"id":"30000000-0000-0000-0000-000000000006","groupId":"20000000-0000-0000-0000-000000000004","name":"야간","price":10,"cost":5}],
 "autoItems":[
  {"id":"40000000-0000-0000-0000-000000000001","name":"고시 막판","price":150000,"unit":"fixed",
   "when":{"match":"all","conds":[{"type":"context_flag","flag":"kick"}]}}],
 "promos":[
  {"id":"50000000-0000-0000-0000-000000000001","name":"자동+센서","kind":"amount","value":50000,
   "when":{"match":"all","conds":[{"type":"product_flag","flag":"auto"},{"type":"option","optionId":"30000000-0000-0000-0000-000000000007"}]}},
  {"id":"50000000-0000-0000-0000-000000000002","name":"300만 이상","kind":"percent","value":3,
   "when":{"match":"all","conds":[{"type":"subtotal_min","amount":3000000}]}}],
 "areas":[
  {"id":"60000000-0000-0000-0000-000000000001","name":"서울","fee":50000},
  {"id":"60000000-0000-0000-0000-000000000002","name":"출장비 없음","fee":0}]}
$doc$, true);
-- price-doc:end

-- 1. 문서 만들기
select is(private.price_doc(current_setting('t.co')::uuid), current_setting('t.doc')::jsonb, '문서가 엔진 형식과 같다');

-- 2. 적용과 추가 전용 버전
select tests.as_user(current_setting('t.owner')::uuid);
select is((public.price_list_publish() ->> 'seq')::int, 1, '첫 적용은 순번 1');
select is((select doc from public.price_list_versions where seq = 1), current_setting('t.doc')::jsonb, '저장된 문서가 같다');
select is((select published_by from public.price_list_versions where seq = 1), current_setting('t.owner')::uuid, '적용한 사람이 남는다');
select is((select count(*) from public.audit_log where action = 'price_list.publish'), 1::bigint, '적용은 감사 기록을 남긴다');
select is((public.price_list_publish() ->> 'seq')::int, 1, '달라진 것이 없으면 최신 버전을 돌려준다');
select throws_ok($$insert into public.price_list_versions (tenant_id, seq, doc) values (current_setting('t.co')::uuid, 9, '{}')$$, '42501', null, '버전은 RPC로만 만든다');

select tests.as_service();
select throws_ok($$update public.price_list_versions set doc = '{}'$$, 'P0001', 'price list versions are append-only', '버전은 고칠 수 없다');
select throws_ok($$delete from public.price_list_versions$$, 'P0001', 'price list versions are append-only', '버전은 지울 수 없다');
select throws_ok($$truncate public.price_list_versions cascade$$, 'P0001', 'price list versions are append-only', '버전 표는 비울 수 없다');
select throws_ok(format($$insert into public.price_list_versions (tenant_id, seq, doc) values (%L, 1, '{}')$$, current_setting('t.co')), '23505', null, '같은 업체 같은 순번은 하나뿐');

-- 3. 권한
select tests.as_user(current_setting('t.staff')::uuid);
select throws_ok($$select public.price_list_publish()$$, 'P0001', 'forbidden', 'settings 없는 사람은 적용 못 함');
select is((select count(*) from public.price_list_versions), 0::bigint, 'settings 없는 사람은 버전 표를 읽지 못한다');

-- 4. 적용 검사: 바꾸고 → 사장으로 거부 확인 → 되돌린다
select tests.as_service();
update public.options set price = 101 where id = '30000000-0000-0000-0000-000000000006';
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select public.price_list_publish()$$, 'P0001', 'percent over 100', '비율 옵션 금액 101 거부');
select tests.as_service();
update public.options set price = 10, cost = 101 where id = '30000000-0000-0000-0000-000000000006';
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select public.price_list_publish()$$, 'P0001', 'percent over 100', '비율 옵션 원가 101 거부');
select tests.as_service();
update public.options set cost = 5 where id = '30000000-0000-0000-0000-000000000006';

update public.promo_rules set percent = 98 where id = '50000000-0000-0000-0000-000000000002';
insert into public.promo_rules (tenant_id, id, name, kind, percent, "when") values
  (current_setting('t.co')::uuid, '50000000-0000-0000-0000-000000000004', '추가 정률', 'percent', 3, '{"match":"all","conds":[]}');
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select public.price_list_publish()$$, 'P0001', 'percent promos over 100', '보이는 정률 합 101 거부');
select tests.as_service();
update public.promo_rules set percent = 3 where id = '50000000-0000-0000-0000-000000000002';
delete from public.promo_rules where id = '50000000-0000-0000-0000-000000000004';

insert into public.product_disabled_options (tenant_id, product_id, option_id) values
  (current_setting('t.co')::uuid, '10000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000001'),
  (current_setting('t.co')::uuid, '10000000-0000-0000-0000-000000000002', '30000000-0000-0000-0000-000000000002');
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select public.price_list_publish()$$, 'P0001', 'required group empty', '필수 그룹 옵션을 모두 끄면 거부');
select tests.as_service();
delete from public.product_disabled_options where product_id = '10000000-0000-0000-0000-000000000002';

update public.options set hidden = true where id = '30000000-0000-0000-0000-000000000007';
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select public.price_list_publish()$$, 'P0001', 'condition option missing', '조건이 쓰는 옵션을 숨기면 거부');
select tests.as_service();
update public.options set hidden = false where id = '30000000-0000-0000-0000-000000000007';

delete from public.options where id = '30000000-0000-0000-0000-000000000007';
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select public.price_list_publish()$$, 'P0001', 'condition option missing', '조건이 쓰는 옵션을 지우면 거부');
select is((select count(*) from public.price_list_versions), 1::bigint, '거부된 적용은 버전을 남기지 않는다');

-- 5. 빈 업체와 중지 업체
select tests.as_user(current_setting('t.empty_owner')::uuid);
select is((public.price_list_publish() ->> 'seq')::int, 1, '빈 업체도 적용된다');
select is((select doc -> 'settings' ->> 'vatRatePct' from public.price_list_versions), '10', '설정 행이 없으면 기본값');
select is((select doc -> 'products' from public.price_list_versions), '[]'::jsonb, '빈 업체의 상품 목록은 빈 배열');
select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok($$select public.price_list_publish()$$, 'P0001', 'forbidden', '중지 업체는 적용 못 함');

select * from finish();
rollback;
