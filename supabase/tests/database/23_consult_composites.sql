-- 문 합성 표(consult_composites)와 조회 함수(composite_catalog) (0023)
begin;
select no_plan();
set local client_min_messages = warning;

-- 0. 시험 데이터 (세션 postgres 역할). 22_consult_photos.sql과 같은 구성.
select set_config('t.owner', tests.make_user('comp-owner@comp.test')::text, true);
select set_config('t.c1', tests.make_user('comp-c1@comp.test')::text, true);
select set_config('t.c2', tests.make_user('comp-c2@comp.test')::text, true);
select set_config('t.viewer', tests.make_user('comp-viewer@comp.test')::text, true);
select set_config('t.staff', tests.make_user('comp-staff@comp.test')::text, true);
select set_config('t.oowner', tests.make_user('comp-other-owner@comp.test')::text, true);
select set_config('t.newbie', tests.make_user('comp-newbie@comp.test')::text, true);
insert into public.tenants (name, slug) values ('합성 업체', 'comp-co'), ('합성 타사', 'comp-other');
select set_config('t.co', (select id::text from public.tenants where slug = 'comp-co'), true);
select set_config('t.other', (select id::text from public.tenants where slug = 'comp-other'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.c1')::uuid, 'counselor'),
  (current_setting('t.co')::uuid, current_setting('t.c2')::uuid, 'counselor'),
  (current_setting('t.other')::uuid, current_setting('t.oowner')::uuid, 'owner');
insert into public.memberships (tenant_id, user_id, role, perms) values
  (current_setting('t.co')::uuid, current_setting('t.viewer')::uuid, 'staff', '{"view_all": true}'),
  (current_setting('t.co')::uuid, current_setting('t.staff')::uuid, 'staff', '{}');

-- 시험 도우미(이 파일 안에서만 쓴다)
create function pg_temp.cc_quote(p_tenant uuid, p_consult uuid) returns uuid
language plpgsql
as $$
declare
  v_id uuid;
begin
  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
  values (p_tenant, p_consult, tests.ensure_price_version(p_tenant),
          '{"doors":[],"areaId":null,"custom":[],"discountPct":0}', gen_random_uuid())
  returning id into v_id;
  return v_id;
end;
$$;

create function pg_temp.cc_photo(p_tenant uuid, p_consult uuid, p_creator uuid) returns uuid
language plpgsql
as $$
declare
  v_id uuid;
begin
  insert into public.consult_photos (tenant_id, consult_id, width, height, created_by)
  values (p_tenant, p_consult, 1, 1, p_creator)
  returning id into v_id;
  return v_id;
end;
$$;

create function pg_temp.cc_composite(p_tenant uuid, p_photo uuid, p_quote uuid) returns uuid
language plpgsql
as $$
declare
  v_id uuid;
begin
  insert into public.consult_composites (tenant_id, photo_id, quote_id, door_no, door_label, product_id, corners, look)
  values (p_tenant, p_photo, p_quote, 0, 'D0', current_setting('t.prod')::uuid, '[[0,0],[1,0],[1,1],[0,1]]',
          '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')
  returning id into v_id;
  return v_id;
end;
$$;

-- 1. 배치를 넣기 전(기준선, 0020 F1): 종료 상담의 견적 삭제는 작성자에게 consult_closed다.
-- 배치가 생긴 뒤에도 같아야 하므로 아래 8번에서 배치가 있는 견적으로 한 번 더 확인한다.
select set_config('t.q0', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.qq0', pg_temp.cc_quote(current_setting('t.co')::uuid, current_setting('t.q0')::uuid)::text, true);
update public.consults set status = 'closed' where id = current_setting('t.q0')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$delete from public.quotes where id = current_setting('t.qq0')::uuid$$,
  'P0001', 'consult_closed', '기준: 배치가 없는 종료 상담의 견적은 지울 수 없다(consult_closed)'
);

-- 2. 상담·사진·견적 준비 (세션 postgres 역할)
select tests.as_service();
select set_config('t.x', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.y', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.d', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.s', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.w', tests.make_consult(current_setting('t.co')::uuid, current_setting('t.c2')::uuid)::text, true);
select set_config('t.ox', tests.make_consult(current_setting('t.other')::uuid, current_setting('t.oowner')::uuid)::text, true);

select set_config('t.px', pg_temp.cc_photo(current_setting('t.co')::uuid, current_setting('t.x')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.pdel', pg_temp.cc_photo(current_setting('t.co')::uuid, current_setting('t.x')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.py', pg_temp.cc_photo(current_setting('t.co')::uuid, current_setting('t.y')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.pd', pg_temp.cc_photo(current_setting('t.co')::uuid, current_setting('t.d')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.ps', pg_temp.cc_photo(current_setting('t.co')::uuid, current_setting('t.s')::uuid, current_setting('t.c1')::uuid)::text, true);
select set_config('t.pw', pg_temp.cc_photo(current_setting('t.co')::uuid, current_setting('t.w')::uuid, current_setting('t.c2')::uuid)::text, true);
select set_config('t.po', pg_temp.cc_photo(current_setting('t.other')::uuid, current_setting('t.ox')::uuid, current_setting('t.oowner')::uuid)::text, true);

select set_config('t.qx', pg_temp.cc_quote(current_setting('t.co')::uuid, current_setting('t.x')::uuid)::text, true);
select set_config('t.qdel', pg_temp.cc_quote(current_setting('t.co')::uuid, current_setting('t.x')::uuid)::text, true);
select set_config('t.qy', pg_temp.cc_quote(current_setting('t.co')::uuid, current_setting('t.y')::uuid)::text, true);
select set_config('t.qd', pg_temp.cc_quote(current_setting('t.co')::uuid, current_setting('t.d')::uuid)::text, true);
select set_config('t.qs', pg_temp.cc_quote(current_setting('t.co')::uuid, current_setting('t.s')::uuid)::text, true);
select set_config('t.qw', pg_temp.cc_quote(current_setting('t.co')::uuid, current_setting('t.w')::uuid)::text, true);
select set_config('t.qo', pg_temp.cc_quote(current_setting('t.other')::uuid, current_setting('t.ox')::uuid)::text, true);

select set_config('t.cx', gen_random_uuid()::text, true);
select set_config('t.g1', gen_random_uuid()::text, true);
select set_config('t.prod', gen_random_uuid()::text, true);

-- 3. 작성자 상담원은 자기 상담의 사진·견적으로 넣는다. consult_id는 사진의 것이다.
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  $$insert into public.consult_composites (id, photo_id, quote_id, door_no, door_label, product_id, corners, handle_at, look)
    values (current_setting('t.cx')::uuid, current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 0, 'D1', current_setting('t.prod')::uuid,
            '[[0.1,0.1],[0.9,0.1],[0.9,0.9],[0.1,0.9]]', '[0.5,0.5]',
            '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  'c1은 자기 상담의 사진과 견적으로 문을 넣는다'
);
select is((select consult_id from public.consult_composites where id = current_setting('t.cx')::uuid), current_setting('t.x')::uuid, 'consult_id는 사진의 상담이다');
select is((select updated_by from public.consult_composites where id = current_setting('t.cx')::uuid), current_setting('t.c1')::uuid, 'updated_by는 로그인한 사람이다');
select is((select version from public.consult_composites where id = current_setting('t.cx')::uuid), 1, '새 행의 version은 1이다');
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, consult_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, current_setting('t.x')::uuid, 1, 'D2', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  '42501', null, 'consult_id를 직접 넣을 수 없다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look, version)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 1, 'D2', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}', 9)$$,
  '42501', null, 'version을 직접 넣을 수 없다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look, updated_by)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 1, 'D2', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}', current_setting('t.c2')::uuid)$$,
  '42501', null, 'updated_by를 직접 넣을 수 없다'
);

-- 3-1. 상품 id는 필수다(not null): 빠지면 23502
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 1, 'D9',
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  '23502', null, '상품 id가 없으면 거부된다(23502)'
);

-- 4. 참조 검사: 다른 상담의 견적, 다른 업체의 사진·견적, 없는 사진은 not_found
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qw')::uuid, 1, 'D3', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  'P0001', 'not_found', '다른 상담의 견적은 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.po')::uuid, current_setting('t.qx')::uuid, 1, 'D3', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  'P0001', 'not_found', '다른 업체의 사진은 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qo')::uuid, 1, 'D3', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  'P0001', 'not_found', '다른 업체의 견적은 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (gen_random_uuid(), current_setting('t.qx')::uuid, 1, 'D3', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  'P0001', 'not_found', '없는 사진은 거부된다'
);

-- 5. 읽기만 되는 사람과 남의 업체
select tests.as_user(current_setting('t.c2')::uuid);
select is((select count(*) from public.consult_composites where consult_id = current_setting('t.x')::uuid), 0::bigint, 'c2는 남의 상담의 문을 0건 본다');
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 2, 'D4', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  '42501', null, 'c2는 남의 상담에 문을 넣을 수 없다'
);

select tests.as_user(current_setting('t.viewer')::uuid);
select ok(exists (select 1 from public.consult_composites where id = current_setting('t.cx')::uuid), 'view_all 구성원은 문을 본다');
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 2, 'D4', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  '42501', null, 'view_all만 있는 구성원은 넣을 수 없다'
);

select tests.as_user(current_setting('t.oowner')::uuid);
select is((select count(*) from public.consult_composites where consult_id = current_setting('t.x')::uuid), 0::bigint, '타사 사장은 문을 0건 본다');
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 2, 'D4', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  'P0001', 'not_found', '타사 사장은 넣을 수 없다(사진이 그 업체에 없다)'
);

-- 6. 값 검사(23514): 점 네 개, 0~1, look의 모양 목록과 키 모두
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 30, 'D5', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  '23514', null, '문 번호 30은 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, -1, 'D5', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  '23514', null, '문 번호 -1은 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 5, '', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  '23514', null, '빈 문 이름은 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 5, repeat('가', 41), current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  '23514', null, '문 이름 41자는 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 5, 'D5', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  '23514', null, '점이 3개면 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 5, 'D5', current_setting('t.prod')::uuid,
            '[[0,0],[1.5,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  '23514', null, '모서리 값 1.5는 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 5, 'D5', current_setting('t.prod')::uuid,
            '[["0",0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  '23514', null, '모서리 값이 문자열이면 23514로 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, handle_at, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 5, 'D5', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '[1.2,0.5]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  '23514', null, '손잡이 위치 1.2는 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 5, 'D5', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none"}')$$,
  '23514', null, 'look 키가 빠지면 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 5, 'D5', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"pink","bars":"none","handle":"bar"}')$$,
  '23514', null, 'look의 유리 값이 목록에 없으면 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 5, 'D5', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"red","glass":"clear","bars":"none","handle":"bar"}')$$,
  '23514', null, 'look의 프레임 색이 #RRGGBB가 아니면 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 5, 'D5', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar","extra":1}')$$,
  '23514', null, 'look에 키가 더 있으면 거부된다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 5, 'D5', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":null,"frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  '23514', null, 'look의 모양은 비울 수 없다(세 값 중 하나)'
);

-- 7. 사진·견적 조합마다 30행: 29개를 서비스 역할로 더해 30행으로 만들고, 31번째는 composite_limit
select tests.as_service();
insert into public.consult_composites (tenant_id, photo_id, quote_id, door_no, door_label, product_id, corners, look)
select current_setting('t.co')::uuid, current_setting('t.px')::uuid, current_setting('t.qx')::uuid, g % 30, 'L' || g, current_setting('t.prod')::uuid,
       '[[0,0],[1,0],[1,1],[0,1]]',
       '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}'
from generate_series(1, 30 - (
  select count(*)::int from public.consult_composites
  where photo_id = current_setting('t.px')::uuid and quote_id = current_setting('t.qx')::uuid)) g;
select is(
  (select count(*) from public.consult_composites where photo_id = current_setting('t.px')::uuid and quote_id = current_setting('t.qx')::uuid),
  30::bigint, '같은 사진·견적 조합에 30행이 있다'
);
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.px')::uuid, current_setting('t.qx')::uuid, 7, 'D31', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  'P0001', 'composite_limit', '31번째는 composite_limit으로 거부된다'
);

-- 8. 고치기: version은 DB가 올리고, 옛 version 조건의 고치기는 0행이며, version을 직접 고칠 수 없다
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  $$update public.consult_composites set door_label = 'D1b' where id = current_setting('t.cx')::uuid$$,
  '문을 고칠 수 있다'
);
select is((select version from public.consult_composites where id = current_setting('t.cx')::uuid), 2, '고치면 version이 2가 된다');
select is((select updated_by from public.consult_composites where id = current_setting('t.cx')::uuid), current_setting('t.c1')::uuid, '고친 뒤 updated_by는 호출자다');
with u as (
  update public.consult_composites set door_label = 'stale' where id = current_setting('t.cx')::uuid and version = 1 returning 1
)
select is(count(*)::int, 0, '옛 version 조건의 고치기는 0행이다') from u;
select is((select door_label from public.consult_composites where id = current_setting('t.cx')::uuid), 'D1b', '옛 version 고치기는 내용을 바꾸지 않는다');
select throws_ok(
  $$update public.consult_composites set version = 9 where id = current_setting('t.cx')::uuid$$,
  '42501', null, 'version을 직접 고칠 수 없다'
);
select throws_ok(
  $$update public.consult_composites set consult_id = current_setting('t.y')::uuid where id = current_setting('t.cx')::uuid$$,
  '42501', null, 'consult_id를 고칠 수 없다'
);

-- 9. 연쇄 삭제(사진): 사진을 지우면 배치도 없어진다
select tests.as_service();
select set_config('t.cdel', pg_temp.cc_composite(current_setting('t.co')::uuid, current_setting('t.pdel')::uuid, current_setting('t.qx')::uuid)::text, true);
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  $$delete from public.consult_photos where id = current_setting('t.pdel')::uuid$$,
  '배치가 있는 사진을 지울 수 있다'
);
select tests.as_service();
select is((select count(*) from public.consult_composites where id = current_setting('t.cdel')::uuid), 0::bigint, '사진을 지우면 배치도 없어진다');

-- 10. 연쇄 삭제(견적, 열린 상담): 견적을 지우면 배치도 없어진다
select set_config('t.cqd', pg_temp.cc_composite(current_setting('t.co')::uuid, current_setting('t.px')::uuid, current_setting('t.qdel')::uuid)::text, true);
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  $$delete from public.quotes where id = current_setting('t.qdel')::uuid$$,
  '열린 상담의 배치 있는 견적은 지울 수 있다'
);
select tests.as_service();
select is((select count(*) from public.consult_composites where id = current_setting('t.cqd')::uuid), 0::bigint, '견적을 지우면 배치도 없어진다');

-- 11. 종료 상담: 넣기·고치기·지우기는 consult_closed, 읽기는 된다. 배치가 있는 견적의 삭제도 그대로 consult_closed다.
select set_config('t.cy', pg_temp.cc_composite(current_setting('t.co')::uuid, current_setting('t.py')::uuid, current_setting('t.qy')::uuid)::text, true);
select tests.as_service();
update public.consults set status = 'closed' where id = current_setting('t.y')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select is((select count(*) from public.consult_composites where id = current_setting('t.cy')::uuid), 1::bigint, '종료 상담의 문은 읽는다');
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.py')::uuid, current_setting('t.qy')::uuid, 9, 'D9', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  'P0001', 'consult_closed', '종료 상담에는 문을 넣을 수 없다'
);
select throws_ok(
  $$update public.consult_composites set door_label = 'closed' where id = current_setting('t.cy')::uuid$$,
  'P0001', 'consult_closed', '종료 상담의 문은 고칠 수 없다'
);
select throws_ok(
  $$delete from public.consult_composites where id = current_setting('t.cy')::uuid$$,
  'P0001', 'consult_closed', '종료 상담의 문은 지울 수 없다'
);
select throws_ok(
  $$delete from public.quotes where id = current_setting('t.qy')::uuid$$,
  'P0001', 'consult_closed', '배치가 있어도 종료 상담의 견적 삭제는 consult_closed다(배치 전과 같다)'
);
select tests.as_service();
select is((select count(*) from public.consult_composites where id = current_setting('t.cy')::uuid), 1::bigint, '거부된 삭제 뒤에도 문은 그대로 있다');

-- 12. 지운 상담: 문은 0건이고 고치기·지우기는 0행(오류 없음), 넣기는 consult_closed
select set_config('t.cd', pg_temp.cc_composite(current_setting('t.co')::uuid, current_setting('t.pd')::uuid, current_setting('t.qd')::uuid)::text, true);
select tests.as_service();
update public.consults set deleted_at = now() where id = current_setting('t.d')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select is((select count(*) from public.consult_composites where consult_id = current_setting('t.d')::uuid), 0::bigint, '지운 상담의 문은 0건이다');
select lives_ok(
  $$update public.consult_composites set door_label = 'gone' where id = current_setting('t.cd')::uuid$$,
  '지운 상담: 고치기는 오류 없이 0행이다'
);
select lives_ok(
  $$delete from public.consult_composites where id = current_setting('t.cd')::uuid$$,
  '지운 상담: 지우기는 오류 없이 0행이다'
);
select throws_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.pd')::uuid, current_setting('t.qd')::uuid, 1, 'D1', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"triple","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  'P0001', 'consult_closed', '지운 상담에는 문을 넣을 수 없다'
);
select tests.as_service();
select is((select count(*) from public.consult_composites where id = current_setting('t.cd')::uuid), 1::bigint, '지운 상담: 0행 지우기 뒤에도 문은 그대로 있다');

-- 13. 서명한 상담·견적: 문을 배치할 수 있다(견적은 바뀌지 않는다)
select tests.as_service();
update public.consults set status = 'signed' where id = current_setting('t.s')::uuid;
update public.quotes set status = 'signed' where id = current_setting('t.qs')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok(
  $$insert into public.consult_composites (photo_id, quote_id, door_no, door_label, product_id, corners, look)
    values (current_setting('t.ps')::uuid, current_setting('t.qs')::uuid, 0, 'S0', current_setting('t.prod')::uuid,
            '[[0,0],[1,0],[1,1],[0,1]]', '{"template":"swing","frame":"#C8C8C8","glass":"clear","bars":"none","handle":"bar"}')$$,
  '서명한 상담·견적에도 문을 배치한다'
);

-- 14. 조회 함수 composite_catalog (세션 postgres로 준비)
select tests.as_service();
select set_config('t.pA', gen_random_uuid()::text, true);
select set_config('t.pB', gen_random_uuid()::text, true);
select set_config('t.pO', gen_random_uuid()::text, true);
select set_config('t.o1', gen_random_uuid()::text, true);
select set_config('t.o2', gen_random_uuid()::text, true);
select set_config('t.o3', gen_random_uuid()::text, true);
select set_config('t.o4', gen_random_uuid()::text, true);
select set_config('t.o5', gen_random_uuid()::text, true);
select set_config('t.g2', gen_random_uuid()::text, true);
select set_config('t.o6', gen_random_uuid()::text, true);
insert into public.products (tenant_id, id, name, price, cost, leaves, template_key, sort_order, hidden) values
  (current_setting('t.co')::uuid, current_setting('t.pA')::uuid, 'Triple door', 12345, 6789, 2, 'triple', 1, false),
  (current_setting('t.co')::uuid, current_setting('t.pB')::uuid, 'Hidden door', 111, 222, 1, null, 2, true),
  (current_setting('t.other')::uuid, current_setting('t.pO')::uuid, 'Other door', 1, 1, 1, null, 1, false);
insert into public.option_groups (tenant_id, id, name, select_mode, required, unit, sort_order, hidden) values
  (current_setting('t.co')::uuid, current_setting('t.g1')::uuid, 'Frame group', 'single', false, 'fixed', 1, false),
  (current_setting('t.co')::uuid, current_setting('t.g2')::uuid, 'Hidden group', 'multi', false, 'fixed', 2, true);
insert into public.options (tenant_id, id, group_id, name, price, cost, attrs, sort_order, hidden) values
  (current_setting('t.co')::uuid, current_setting('t.o6')::uuid, current_setting('t.g2')::uuid, 'Early option', 0, 0, '{"look":{"bars":"grid"}}', 0, false),
  (current_setting('t.co')::uuid, current_setting('t.o1')::uuid, current_setting('t.g1')::uuid, 'White frame', 100, 50, '{"look":{"frame":"#FFFFFF"}}', 1, false),
  (current_setting('t.co')::uuid, current_setting('t.o2')::uuid, current_setting('t.g1')::uuid, 'Bad glass', 0, 0, '{"look":{"glass":"pink"}}', 2, false),
  (current_setting('t.co')::uuid, current_setting('t.o3')::uuid, current_setting('t.g1')::uuid, 'Two keys', 0, 0, '{"look":{"frame":"#000000","glass":"clear"}}', 3, false),
  (current_setting('t.co')::uuid, current_setting('t.o4')::uuid, current_setting('t.g1')::uuid, 'Bronze', 0, 0, '{"look":{"glass":"bronze"},"note":"x"}', 4, false),
  (current_setting('t.co')::uuid, current_setting('t.o5')::uuid, current_setting('t.g1')::uuid, 'Hidden knob', 0, 0, '{"look":{"handle":"knob"}}', 5, true);
insert into public.product_option_groups (tenant_id, product_id, group_id) values
  (current_setting('t.co')::uuid, current_setting('t.pA')::uuid, current_setting('t.g1')::uuid);
insert into public.product_disabled_options (tenant_id, product_id, option_id) values
  (current_setting('t.co')::uuid, current_setting('t.pA')::uuid, current_setting('t.o2')::uuid);

-- 14-1. 원가 권한이 없는 구성원(staff)은 원가 표를 못 읽지만, 조회 함수로 상품 이름과 모양은 받는다
select tests.as_user(current_setting('t.staff')::uuid);
select ok(not private.has_perm('cost'), '시험 전제: staff에는 원가 권한이 없다');
select is((select count(*) from public.products), 0::bigint, '시험 전제: staff는 상품 표를 0행으로 본다');
select ok(public.composite_catalog()::text like '%Triple door%', '원가 권한이 없는 구성원도 상품 이름을 받는다');

-- 14-2. 상담원(c1)은 숨긴 상품과 옵션도 담는다. 배열 순서와 연결이 맞다.
select tests.as_user(current_setting('t.c1')::uuid);
select is(jsonb_array_length(public.composite_catalog() -> 'products'), 2, '숨긴 상품도 담아 두 개를 준다');
select is(public.composite_catalog() -> 'products' -> 0 ->> 'name', 'Triple door', '상품은 정렬 순서대로 나온다');
select is(public.composite_catalog() -> 'products' -> 0 ->> 'template', 'triple', '상품의 template을 준다');
select is(public.composite_catalog() -> 'products' -> 0 -> 'groupIds', jsonb_build_array(current_setting('t.g1')), '상품과 그룹의 연결을 준다');
select is(public.composite_catalog() -> 'products' -> 0 -> 'disabledOptionIds', jsonb_build_array(current_setting('t.o2')), '끈 옵션을 준다');
select is((public.composite_catalog() -> 'products' -> 1 ->> 'hidden')::text, 'true', '숨긴 상품은 hidden이 참이다');
select is(jsonb_array_length(public.composite_catalog() -> 'groups'), 2, '숨긴 그룹도 담아 두 개를 준다');
select is(public.composite_catalog() -> 'groups' -> 0 ->> 'select', 'single', '그룹의 select를 준다');
select is(public.composite_catalog() -> 'groups' -> 0 ->> 'hidden', 'false', '보이는 그룹은 hidden이 거짓이다');
select is(public.composite_catalog() -> 'groups' -> 1 ->> 'hidden', 'true', '숨긴 그룹은 hidden이 참이다');
select is(jsonb_array_length(public.composite_catalog() -> 'options'), 6, '숨긴 옵션도 담아 여섯 개를 준다');
select is(public.composite_catalog() -> 'options' -> 0 ->> 'id', current_setting('t.o1'), '옵션 순서는 그룹 순서가 먼저다(앞 그룹의 옵션이 먼저 나온다)');
select is(public.composite_catalog() -> 'options' -> 5 ->> 'id', current_setting('t.o6'), '뒤 그룹의 옵션(정렬이 더 작아도)은 뒤에 나온다');
select is((select e -> 'look' from jsonb_array_elements(public.composite_catalog() -> 'options') e where e ->> 'id' = current_setting('t.o1')), '{"frame":"#FFFFFF"}'::jsonb, '프레임 색 옵션의 look을 준다');
select is((select e -> 'look' from jsonb_array_elements(public.composite_catalog() -> 'options') e where e ->> 'id' = current_setting('t.o2')), 'null'::jsonb, '잘못된 유리 값은 look이 null이다');
select is((select e -> 'look' from jsonb_array_elements(public.composite_catalog() -> 'options') e where e ->> 'id' = current_setting('t.o3')), 'null'::jsonb, '키가 두 개면 look이 null이다');
select is((select e -> 'look' from jsonb_array_elements(public.composite_catalog() -> 'options') e where e ->> 'id' = current_setting('t.o4')), '{"glass":"bronze"}'::jsonb, '다른 키는 빼고 look만 준다');
select ok(public.composite_catalog()::text not like '%Other door%', '다른 업체의 상품은 없다');
select ok(public.composite_catalog()::text not like '%price%', '조회 결과에 price가 없다');
select ok(public.composite_catalog()::text not like '%cost%', '조회 결과에 cost가 없다');

-- 14-3. 다른 업체 사장은 자기 업체 것만 본다. 구성원이 아닌 사용자와 중지 업체는 빈 결과다.
select tests.as_user(current_setting('t.oowner')::uuid);
select ok(public.composite_catalog()::text like '%Other door%' and public.composite_catalog()::text not like '%Triple door%', '타사 사장은 자기 업체 상품만 본다');

select tests.as_user(current_setting('t.newbie')::uuid);
select is(public.composite_catalog(), '{"products":[],"groups":[],"options":[]}'::jsonb, '구성원이 아니면 빈 결과다');

select tests.as_service();
update public.tenants set status = 'suspended' where id = current_setting('t.co')::uuid;
select tests.as_user(current_setting('t.c1')::uuid);
select is(public.composite_catalog(), '{"products":[],"groups":[],"options":[]}'::jsonb, '중지된 업체는 빈 결과다');
select tests.as_service();
update public.tenants set status = 'active' where id = current_setting('t.co')::uuid;

-- 14-4. 로그인하지 않은 호출은 실행할 수 없다
select tests.as_anon();
select throws_ok(
  $$select public.composite_catalog()$$,
  '42501', null, '로그인하지 않으면 조회 함수를 실행할 수 없다'
);

-- 15. 구조: RLS가 켜져 있고 consult_id·version은 고칠 수 없다
select tests.as_service();
select is((select relrowsecurity from pg_class where oid = 'public.consult_composites'::regclass), true, '표에 RLS가 켜져 있다');
select ok(not has_column_privilege('authenticated', 'public.consult_composites', 'consult_id', 'UPDATE'), 'consult_id 열은 고칠 수 없다');
select ok(not has_column_privilege('authenticated', 'public.consult_composites', 'version', 'UPDATE'), 'version 열은 고칠 수 없다');
select ok(not has_function_privilege('anon', 'public.composite_catalog()', 'EXECUTE'), 'anon은 조회 함수를 실행할 수 없다');

select * from finish();
rollback;
