begin;
select * from no_plan();

-- 0. 시험 데이터: 사용자와 업체는 세션(postgres) 역할에서 만든다
select set_config('t.a', tests.make_user('iso-owner-a@iso.test')::text, true);
select set_config('t.b', tests.make_user('iso-owner-b@iso.test')::text, true);
insert into public.tenants (name, slug) values ('ISO A', 'iso-a'), ('ISO B', 'iso-b');
select set_config('t.ta', (select id::text from public.tenants where slug = 'iso-a'), true);
select set_config('t.tb', (select id::text from public.tenants where slug = 'iso-b'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.ta')::uuid, current_setting('t.a')::uuid, 'owner'),
  (current_setting('t.tb')::uuid, current_setting('t.b')::uuid, 'owner');

-- 1. 등록부가 비어 있거나 일부만 있으면 아래 시험이 빈 채로 통과하므로 먼저 막는다
create temp view iso_tenant_tables as
select c.relname
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relkind in ('r', 'p')
  and exists (
    select 1 from pg_attribute a
    where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
  );

select ok((select count(*) from tests.fixtures) > 0, '격리 등록부에 표가 하나 이상 있다');
select ok(
  not exists (
    select 1 from iso_tenant_tables t
    where not exists (select 1 from tests.fixtures f where f.table_name = t.relname)
  ),
  '업무 표(tenant_id 열 보유)는 모두 격리 등록부에 있다'
);

-- 2. 등록된 표마다 행동 시험
-- 표마다 service 역할로 준비·양성 대조·사전 개수를 잡고, 사용자 B(authenticated)로 공격한 뒤,
-- service 역할로 A의 행 수가 그대로인지 확인한다.
create or replace function pg_temp.isolation_probe(p_a uuid, p_b uuid, p_ub uuid)
returns table (r_tbl text, r_check text, r_ok boolean, r_detail text)
language plpgsql
as $fn$
declare
  v_names text[];
  v_name text;
  v_prep text;
  v_ins text;
  v_uid uuid;
  v_before bigint;
  v_base_a bigint;
  v_count bigint;
  v_rows bigint;
  v_state text;
  v_msg text;
begin
  select coalesce(array_agg(f.table_name order by f.table_name), '{}') into v_names from tests.fixtures f;

  foreach v_name in array v_names loop
    -- service 역할: 양성 대조군 (같은 insert_sql이 A에 성공해야 한다)
    perform tests.as_service();
    select f.prepare_sql, f.insert_sql into v_prep, v_ins from tests.fixtures f where f.table_name = v_name;

    if v_prep is null then v_uid := null; else execute format(v_prep, p_a) into v_uid; end if;
    execute format('select count(*) from public.%I where tenant_id = %L', v_name, p_a) into v_before;
    execute format(v_ins, p_a, v_uid);
    execute format('select count(*) from public.%I where tenant_id = %L', v_name, p_a) into v_base_a;
    r_tbl := v_name; r_check := 'positive: service 역할 삽입이 A 행을 한 개 늘린다';
    r_ok := v_base_a = v_before + 1; r_detail := format('before=%s after=%s', v_before, v_base_a);
    return next;

    -- service 역할: B 소유 행(사용자 B가 자기 업체 행을 볼 수 있는지 확인하는 용도)
    if v_prep is null then v_uid := null; else execute format(v_prep, p_b) into v_uid; end if;
    execute format(v_ins, p_b, v_uid);

    -- service 역할: 공격에 쓸 사용자 id 준비
    if v_prep is null then v_uid := null; else execute format(v_prep, p_a) into v_uid; end if;

    -- 사용자 B(authenticated)로 전환
    perform tests.as_user(p_ub);

    execute format('select count(*) from public.%I where tenant_id = %L', v_name, p_b) into v_count;
    r_tbl := v_name; r_check := 'B는 자기 업체 행을 읽는다(대조군)';
    r_ok := v_count >= 1; r_detail := format('count=%s', v_count);
    return next;

    execute format('select count(*) from public.%I where tenant_id = %L', v_name, p_a) into v_count;
    r_tbl := v_name; r_check := 'B가 A 행을 select하면 0건';
    r_ok := v_count = 0; r_detail := format('count=%s', v_count);
    return next;

    -- (2) A 업체 id로 삽입: 42501 중 "이 표에 대한" 권한 거부 또는 이 표의 RLS 위반만 인정
    v_state := ''; v_msg := 'no error';
    begin
      execute format(v_ins, p_a, v_uid);
    exception when others then
      v_state := sqlstate; v_msg := sqlerrm;
    end;
    r_tbl := v_name; r_check := 'B의 A 업체 삽입은 이 표 대상 42501로 거부된다';
    r_ok := v_state = '42501' and (
      v_msg = 'permission denied for table ' || v_name
      or v_msg = 'new row violates row-level security policy for table "' || v_name || '"'
    );
    r_detail := format('state=%s msg=%s', v_state, v_msg);
    return next;

    -- (3) A 행 update: 42501(이 표) 또는 0행 영향
    v_state := ''; v_msg := ''; v_rows := -1;
    begin
      execute format('update public.%I set tenant_id = tenant_id where tenant_id = %L', v_name, p_a);
      get diagnostics v_rows = row_count;
    exception when others then
      v_state := sqlstate; v_msg := sqlerrm;
    end;
    r_tbl := v_name; r_check := 'B의 A 행 update는 0행 또는 이 표 대상 42501';
    r_ok := (v_state = '' and v_rows = 0)
      or (v_state = '42501' and v_msg = 'permission denied for table ' || v_name);
    r_detail := format('state=%s rows=%s msg=%s', v_state, v_rows, v_msg);
    return next;

    -- (4) A 행 delete: 42501(이 표) 또는 0행 영향
    v_state := ''; v_msg := ''; v_rows := -1;
    begin
      execute format('delete from public.%I where tenant_id = %L', v_name, p_a);
      get diagnostics v_rows = row_count;
    exception when others then
      v_state := sqlstate; v_msg := sqlerrm;
    end;
    r_tbl := v_name; r_check := 'B의 A 행 delete는 0행 또는 이 표 대상 42501';
    r_ok := (v_state = '' and v_rows = 0)
      or (v_state = '42501' and v_msg = 'permission denied for table ' || v_name);
    r_detail := format('state=%s rows=%s msg=%s', v_state, v_rows, v_msg);
    return next;

    -- service 역할: A 행이 그대로인지 (공격으로 행이 사라지거나 생기지 않았는지)
    perform tests.as_service();
    execute format('select count(*) from public.%I where tenant_id = %L', v_name, p_a) into v_count;
    r_tbl := v_name; r_check := 'service로 보니 A 행 수가 공격 전과 같다';
    r_ok := v_count = v_base_a; r_detail := format('before=%s after=%s', v_base_a, v_count);
    return next;
  end loop;

  perform tests.as_service();
end;
$fn$;

select ok(r_ok, r_tbl || ': ' || r_check || ' [' || r_detail || ']')
from pg_temp.isolation_probe(
  current_setting('t.ta')::uuid,
  current_setting('t.tb')::uuid,
  current_setting('t.b')::uuid
);

select * from finish();
rollback;
