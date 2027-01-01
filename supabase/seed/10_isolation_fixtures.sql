-- 이 파일은 로컬 데이터베이스 전용이다. --include-seed로 원격에 적용하지 말 것.
-- 업무 표 격리 시험 등록부. 업무 표를 만들 때마다 여기에 행을 추가한다(가드 시험이 누락을 잡는다).
--   prepare_sql : service 역할로 실행하며 uuid 한 개를 돌려주는 SQL(예: tests.make_user). 없으면 NULL.
--   insert_sql  : format() 서식. %1$L = 업체 id, %2$L = prepare_sql 결과 uuid.

create table tests.fixtures (
  table_name text primary key,
  prepare_sql text,
  insert_sql text not null
);

-- 시험 등록부는 API 역할이 읽거나 쓰지 않는다
revoke all on tests.fixtures from public, anon, authenticated, service_role;

-- memberships: 새 사용자는 tests.make_user로 service 역할에서 만든다(authenticated에서는 호출 불가).
-- 사용자 id는 출시 시점 유일 인덱스(memberships_user_id_key) 때문에 매번 새로 만든다.
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'memberships',
  $p$select tests.make_user('iso-member-' || gen_random_uuid()::text || '@iso.test')$p$,
  $i$insert into public.memberships (tenant_id, user_id, role) values (%1$L, %2$L, 'staff')$i$
);

-- perm_sets: 준비할 사용자가 필요 없다. 이름은 업체 안에서 유일해야 하므로 매번 새로 만든다.
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'perm_sets',
  null,
  $i$insert into public.perm_sets (tenant_id, name, perms) values (%1$L, 'iso-' || md5(gen_random_uuid()::text), '{}'::jsonb)$i$
);

-- invitations: 준비할 사용자가 없다. 토큰 해시(유일)와 이메일은 매번 새로 만든다. 작성자는 내부 uuid 하나다.
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'invitations',
  null,
  $i$insert into public.invitations (tenant_id, email, role, token_hash, expires_at, created_by, platform) values (%1$L, 'iso-' || md5(gen_random_uuid()::text) || '@iso.test', 'staff', md5(gen_random_uuid()::text) || md5(gen_random_uuid()::text), now() + interval '7 days', gen_random_uuid(), false)$i$
);

-- audit_log: 추가 전용 표라 준비할 사용자가 없다. 행은 service(postgres) 역할로 넣는다(트리거는 삽입을 막지 않는다).
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'audit_log',
  null,
  $i$insert into public.audit_log (tenant_id, action, entity) values (%1$L, 'iso.test', 'iso')$i$
);

-- 카탈로그(0011). 자식 표의 prepare_sql은 부모 행을 %1$L 업체에 같은 uuid로 만들고 그 uuid를 돌려준다.
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values
(
  'products',
  null,
  $i$insert into public.products (tenant_id, name, price, leaves, auto) values (%1$L, 'iso', 0, 1, false)$i$
),
(
  'option_groups',
  null,
  $i$insert into public.option_groups (tenant_id, name, select_mode, required, unit) values (%1$L, 'iso', 'single', false, 'fixed')$i$
),
(
  'options',
  $p$with u as (select gen_random_uuid() as id),
  g as (insert into public.option_groups (id, tenant_id, name, select_mode, required, unit) select id, %1$L, 'iso', 'single', false, 'fixed' from u)
select id from u$p$,
  $i$insert into public.options (tenant_id, group_id, name, price) values (%1$L, %2$L, 'iso', 0)$i$
),
(
  'product_option_groups',
  $p$with u as (select gen_random_uuid() as id),
  p as (insert into public.products (id, tenant_id, name, price, leaves, auto) select id, %1$L, 'iso', 0, 1, false from u),
  g as (insert into public.option_groups (id, tenant_id, name, select_mode, required, unit) select id, %1$L, 'iso', 'single', false, 'fixed' from u)
select id from u$p$,
  $i$insert into public.product_option_groups (tenant_id, product_id, group_id) values (%1$L, %2$L, %2$L)$i$
),
(
  'product_disabled_options',
  $p$with u as (select gen_random_uuid() as id),
  p as (insert into public.products (id, tenant_id, name, price, leaves, auto) select id, %1$L, 'iso', 0, 1, false from u),
  g as (insert into public.option_groups (id, tenant_id, name, select_mode, required, unit) select id, %1$L, 'iso', 'single', false, 'fixed' from u),
  o as (insert into public.options (id, tenant_id, group_id, name, price) select id, %1$L, id, 'iso', 0 from u)
select id from u$p$,
  $i$insert into public.product_disabled_options (tenant_id, product_id, option_id) values (%1$L, %2$L, %2$L)$i$
),
(
  'auto_items',
  null,
  $i$insert into public.auto_items (tenant_id, name, price, unit, "when") values (%1$L, 'iso', 0, 'fixed', '{"match":"all","conds":[]}')$i$
),
(
  'promo_rules',
  null,
  $i$insert into public.promo_rules (tenant_id, name, kind, amount_won, "when") values (%1$L, 'iso', 'amount', 0, '{"match":"all","conds":[]}')$i$
),
(
  'service_areas',
  null,
  $i$insert into public.service_areas (tenant_id, name, fee) values (%1$L, 'iso', 0)$i$
),
(
  -- 업체당 1행. probe는 A·B에 한 번씩만 성공 삽입한다.
  'pricing_settings',
  null,
  $i$insert into public.pricing_settings (tenant_id) values (%1$L)$i$
);

-- price_list_versions(0012): 추가 전용. 순번은 업체마다 다음 값을 쓴다.
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'price_list_versions',
  null,
  $i$insert into public.price_list_versions (tenant_id, seq, doc) values (%1$L, (select coalesce(max(seq), 0) + 1 from public.price_list_versions where tenant_id = %1$L), '{}'::jsonb)$i$
);

-- 업체 정보(0014): 업체당 1행
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'tenant_profiles',
  null,
  $i$insert into public.tenant_profiles (tenant_id, name) values (%1$L, 'iso')$i$
);

-- 상담(0014): 작성자는 내부 uuid 하나다(service 역할에서는 auth.uid()가 null)
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'consults',
  null,
  $i$insert into public.consults (tenant_id, customer_name, created_by) values (%1$L, 'iso', gen_random_uuid())$i$
);

-- 견적안(0015): 상담과 가격표 버전이 필요하다. 작성자는 내부 uuid 하나다.
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'quotes',
  $p$select tests.make_consult(%1$L)$p$,
  $i$insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by) values (%1$L, %2$L, tests.ensure_price_version(%1$L), '{"doors":[],"areaId":null,"custom":[],"discountPct":0}', gen_random_uuid())$i$
);

-- 견적안 원가(0016): 견적안의 입력 직접 입력 길이와 같은 배열. 빈 견적안(직접 입력 0개)으로 넣는다.
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'quote_costs',
  $p$select tests.make_quote(%1$L)$p$,
  $i$insert into public.quote_costs (tenant_id, quote_id, custom) values (%1$L, %2$L, '[]')$i$
);

-- 서명본(0017): 견적안 한 건이 필요하다. 서명자는 내부 uuid 하나다.
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'quote_signatures',
  $p$select tests.make_quote(%1$L)$p$,
  $i$insert into public.quote_signatures (tenant_id, quote_id, signed_by, signer_name, signature_png, snapshot, doc_html, supplier) values (%1$L, %2$L, gen_random_uuid(), 'iso', 'data:image/png;base64,iVBORw0KGgo=', '{}', '', '{}')$i$
),
(
  'quote_signature_costs',
  $p$select tests.make_signature(%1$L)$p$,
  $i$insert into public.quote_signature_costs (tenant_id, signature_id, costs) values (%1$L, %2$L, '{}')$i$
),
-- 승인 요청(0021): 견적안 한 건이 필요하다. 작성자는 내부 uuid 하나다. 상태는 void(대기 유일 제약을 피한다).
(
  'quote_approvals',
  $p$select tests.make_quote(%1$L)$p$,
  $i$insert into public.quote_approvals (tenant_id, quote_id, token_hash, status, expires_at, created_by, doc_html, snapshot, costs, supplier) values (%1$L, %2$L, gen_random_uuid()::text, 'void', now(), gen_random_uuid(), '', '{}', '{}', '{}')$i$
);

-- 현장 사진(0022): 상담이 필요하다. 작성자는 내부 uuid 하나다. 날짜는 DB가 정한다.
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'consult_photos',
  $p$select tests.make_consult(%1$L)$p$,
  $i$insert into public.consult_photos (tenant_id, consult_id, width, height, created_by) values (%1$L, %2$L, 1, 1, gen_random_uuid())$i$
);

-- 문 합성(0023): 사진과 견적이 같은 상담에 있어야 한다. 준비는 상담 id를 주고, 사진·견적 id는 그 상담에서 고른다.
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'consult_composites',
  $p$select tests.make_composite_consult(%1$L)$p$,
  $i$insert into public.consult_composites (tenant_id, photo_id, quote_id, door_no, door_label, product_id, corners, look) values (%1$L, (select p.id from public.consult_photos p where p.tenant_id = %1$L and p.consult_id = %2$L limit 1), (select q.id from public.quotes q where q.tenant_id = %1$L and q.consult_id = %2$L limit 1), 0, 'iso', gen_random_uuid(), '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$i$
);

-- 날짜 메모(0022): 사진이 있는 날짜에만 넣을 수 있으므로 사진이 있는 상담을 준비한다. 날짜는 그 사진의 날짜다.
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'consult_photo_notes',
  $p$select tests.make_photo_consult(%1$L)$p$,
  $i$insert into public.consult_photo_notes (tenant_id, consult_id, day, memo) values (%1$L, %2$L, (select p.day from public.consult_photos p where p.tenant_id = %1$L and p.consult_id = %2$L limit 1), 'iso')$i$
);
-- AS 이력(0038): 시공을 마친 상담에만 넣을 수 있다. 작성자는 내부 uuid 하나다.
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'consult_services',
  $p$select tests.make_done_consult(%1$L)$p$,
  $i$insert into public.consult_services (tenant_id, consult_id, served_on, content, created_by) values (%1$L, %2$L, date '2026-01-02', 'iso', gen_random_uuid())$i$
);

-- work_items(0050): 이름은 업체 안에서 유일하므로 매번 새로 만든다
insert into tests.fixtures (table_name, prepare_sql, insert_sql) values (
  'work_items',
  null,
  $i$insert into public.work_items (tenant_id, name, amount, unit, work) values (%1$L, 'iso-' || left(md5(gen_random_uuid()::text), 8), 0, 'site', 'install')$i$
);
