-- 보존 기간이 지난 상담에는 AS를 받지 않고, AS도 마지막 활동으로 센다 (0040)
begin;
select no_plan();
set local client_min_messages = warning;

select set_config('t.owner', tests.make_user('asr-owner@asr.test')::text, true);
insert into public.tenants (name, slug) values ('AS 보존 업체', 'asr-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'asr-co'), true);
insert into public.memberships (tenant_id, user_id, role)
values (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner');
select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);

-- 시공을 마친 상담. p_sign이면 승인 링크로 서명까지
create function pg_temp.consult(p_sign boolean) returns uuid
language plpgsql
as $$
declare
  v_consult uuid := tests.make_consult(current_setting('t.co')::uuid, current_setting('t.owner')::uuid);
  v_quote uuid;
begin
  if p_sign then
    insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
    values (current_setting('t.co')::uuid, v_consult, current_setting('t.pv')::uuid,
            '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', current_setting('t.owner')::uuid)
    returning id into v_quote;
    perform public.quote_approval_approve(
      public.quote_approval_create(current_setting('t.owner')::uuid, v_quote, 1, '{}', '{}', '<html></html>', '{}') ->> 'token',
      '김고객', 'data:image/png;base64,iVBORw0KGgoAAAA=', '<html></html>');
  end if;
  alter table public.consults disable trigger user;
  update public.consults set status = 'done', done_on = date '2021-03-05' where id = v_consult;
  alter table public.consults enable trigger user;
  return v_consult;
end;
$$;

select set_config('t.expired', pg_temp.consult(true)::text, true);
select set_config('t.kept', pg_temp.consult(true)::text, true);
select set_config('t.quiet', pg_temp.consult(false)::text, true);
select set_config('t.served', pg_temp.consult(false)::text, true);

alter table public.quote_signatures disable trigger user;
update public.quote_signatures g set signed_at = now() - interval '61 months'
  from public.quotes q where q.id = g.quote_id and q.consult_id = current_setting('t.expired')::uuid;
alter table public.quote_signatures enable trigger user;
alter table public.consults disable trigger user;
update public.consults set updated_at = now() - interval '13 months'
  where id in (current_setting('t.quiet')::uuid, current_setting('t.served')::uuid);
alter table public.consults enable trigger user;

-- 복원처럼 로그인 없이 넣는 AS는 그대로 들어간다
select lives_ok(
  format('insert into public.consult_services (tenant_id, id, consult_id, served_on, content, created_by) values (%L, %L, %L, current_date, %L, %L)',
    current_setting('t.co'), '41000000-0000-4000-8000-000000000001', current_setting('t.expired'), '옛 AS', current_setting('t.owner')),
  '로그인 없는 복원은 막지 않는다');

select tests.as_user(current_setting('t.owner')::uuid);
select throws_ok(
  format('insert into public.consult_services (consult_id, served_on, content) values (%L, current_date, %L)', current_setting('t.expired'), '점검'),
  'P0001', 'retention_expired', '서명한 지 5년이 지난 상담에는 AS를 남기지 않는다');
select throws_ok(
  format('insert into public.consult_photos (consult_id, width, height, service_id) values (%L, 10, 10, %L)',
    current_setting('t.expired'), '41000000-0000-4000-8000-000000000001'),
  'P0001', 'retention_expired', 'AS 사진도 받지 않는다');
-- 화면은 사진을 올리기 전에 이 함수로 묻는다
select is(public.consult_retention_closed(current_setting('t.expired')::uuid), true, '5년 지난 상담은 닫혔다');
select is(public.consult_retention_closed(current_setting('t.kept')::uuid), false, '기간 안의 상담은 열려 있다');
select lives_ok(
  format('insert into public.consult_services (consult_id, served_on, content) values (%L, current_date, %L)', current_setting('t.kept'), '점검'),
  '기간 안의 상담은 받는다');
select lives_ok(
  format('insert into public.consult_services (consult_id, served_on, content) values (%L, current_date, %L)', current_setting('t.served'), '점검'),
  '서명 없이 마친 상담의 AS');
-- AS·사진은 고칠 수 없어 넣기만 막으면 된다
select throws_ok(
  format('update public.consult_photos set service_id = null where consult_id = %L', current_setting('t.kept')),
  '42501', null, '사진의 AS 연결은 바꿀 수 없다');
select throws_ok(
  format('update public.consult_services set content = %L where consult_id = %L', 'x', current_setting('t.kept')),
  '42501', null, 'AS 이력은 고칠 수 없다');
select tests.as_service();

-- 쓸 수 없는 호출에는 보존 상태를 알리지 않는다
select set_config('t.outsider', tests.make_user('asr-out@asr.test')::text, true);
select tests.as_user(current_setting('t.outsider')::uuid);
select throws_ok(
  format('insert into public.consult_services (consult_id, served_on, content) values (%L, current_date, %L)', current_setting('t.expired'), '점검'),
  '42501', null, '업체 밖 사용자에게는 retention_expired가 아니라 권한 오류');
select is(public.consult_retention_closed(current_setting('t.expired')::uuid), false, '업체 밖 사용자에게는 보존 상태를 알리지 않는다');
select tests.as_service();

select is(
  (select count(*)::int from private.retention_due() d where d.consult_id = current_setting('t.served')::uuid), 0,
  '방금 적은 AS가 있으면 서명 없는 상담도 파기 대상이 아니다');
select is(
  (select count(*)::int from private.retention_due() d where d.consult_id = current_setting('t.quiet')::uuid), 1,
  'AS가 없으면 1년 뒤 파기 대상');

-- 파기는 consults를 잠그고 대상을 고른다. AS 저장이 그 잠금을 기다려야 방금 적은 AS가 함께 지워지지 않는다(0042)
select has_trigger('public', 'consult_services', 'consult_services_a_purge_wait','AS 저장은 파기와 순서를 맞춘다');

select * from finish();
rollback;
