-- 보존 기간이 지난 상담만 지운다 (0035)
begin;
select no_plan();
set local client_min_messages = warning;

select set_config('t.owner', tests.make_user('keep-owner@keep.test')::text, true);
insert into public.tenants (name, slug) values ('파기 업체', 'keep-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'keep-co'), true);
insert into public.memberships (tenant_id, user_id, role)
values (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner');
select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);

-- 상담과 견적안, p_sign이면 승인 링크로 서명까지
create function pg_temp.consult(p_sign boolean) returns uuid
language plpgsql
as $$
declare
  v_consult uuid := tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid);
  v_quote uuid;
begin
  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
  values (current_setting('t.co')::uuid, v_consult, current_setting('t.pv')::uuid,
          '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.owner')::uuid)
  returning id into v_quote;
  if p_sign then
    perform public.quote_approval_approve(
      public.quote_approval_create(current_setting('t.owner')::uuid, v_quote, 1, '{}', '{}', '<html></html>', '{}') ->> 'token',
      '김고객', 'data:image/png;base64,iVBORw0KGgoAAAA=', '<html></html>');
  end if;
  return v_consult;
end;
$$;

select set_config('t.old_open', pg_temp.consult(false)::text, true);
select set_config('t.new_open', pg_temp.consult(false)::text, true);
select set_config('t.old_signed', pg_temp.consult(true)::text, true);
select set_config('t.new_signed', pg_temp.consult(true)::text, true);
insert into public.consult_photos (tenant_id, consult_id, width, height, created_by)
values (current_setting('t.co')::uuid, current_setting('t.old_open')::uuid, 10, 10, current_setting('t.owner')::uuid);

-- 시공 완료한 옛 계약이 들어 있는 마감 저장본
update public.consults set status = 'done', done_on = date '2021-03-05', customer_name = '옛고객'
where id = current_setting('t.old_signed')::uuid;
insert into private.month_closes (tenant_id, month, closed_by, snapshot)
values (current_setting('t.co')::uuid, date '2021-03-01', current_setting('t.owner')::uuid,
  '{"jobs":[{"date":"2021-03-05","customerName":"옛고객","total":1},{"date":"2021-03-06","customerName":"남는고객","total":2}]}');

-- 날짜를 과거로 돌린다. new_open은 상담 행만 오래됐고 견적안은 최근이다
alter table public.consults disable trigger user;
alter table public.quotes disable trigger user;
alter table public.quote_signatures disable trigger user;
alter table public.consult_photos disable trigger user;
update public.consults set updated_at = now() - interval '13 months' where tenant_id = current_setting('t.co')::uuid;
update public.quotes set updated_at = now() - interval '13 months'
  where consult_id <> current_setting('t.new_open')::uuid and tenant_id = current_setting('t.co')::uuid;
update public.consult_photos set created_at = now() - interval '13 months' where tenant_id = current_setting('t.co')::uuid;
update public.quote_signatures g set signed_at = now() - interval '61 months'
  from public.quotes q where q.id = g.quote_id and q.consult_id = current_setting('t.old_signed')::uuid;
alter table public.consults enable trigger user;
alter table public.quotes enable trigger user;
alter table public.quote_signatures enable trigger user;
alter table public.consult_photos enable trigger user;

select is(private.retention_purge(), '{"applied":false,"signed":1,"unsigned":1,"photos":1}'::jsonb, '대상만 센다');
select is((select count(*) from public.consults where tenant_id = current_setting('t.co')::uuid), 4::bigint, '세기만 하면 그대로');
select is(private.retention_purge(true), '{"applied":true,"signed":1,"unsigned":1,"photos":1}'::jsonb, '지운다');
select set_eq(
  format('select id from public.consults where tenant_id = %L', current_setting('t.co')),
  array[current_setting('t.new_open')::uuid, current_setting('t.new_signed')::uuid],
  '기간 안의 상담은 남는다');
select is((select count(*) from public.quotes where tenant_id = current_setting('t.co')::uuid), 2::bigint, '견적안도 함께');
select is((select count(*) from public.quote_signatures where tenant_id = current_setting('t.co')::uuid), 1::bigint, '기간 안의 서명본은 남는다');
select throws_ok(
  format('delete from public.quote_signatures where tenant_id = %L', current_setting('t.co')),
  'P0001', 'quote signatures are append-only', '파기 뒤에도 서명본은 추가 전용');
select is((select jsonb_path_query_array(snapshot, '$.jobs[*].customerName') from private.month_closes where tenant_id = current_setting('t.co')::uuid),
  '["(파기)", "남는고객"]'::jsonb, '마감 저장본의 고객 이름도 지운다');
select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok('select private.retention_purge(true)', '42501', null, '업체 사용자는 부를 수 없다');
select tests.as_service();

select * from finish();
rollback;
