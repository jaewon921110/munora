-- 구성원을 삭제하면 그 사람이 토큰을 가진 대기 승인 링크가 취소된다 (0032)
begin;
select no_plan();
set local client_min_messages = warning;
-- 0046이 거둔 재발급 권한은 이 시험 트랜잭션에서만 다시 준다(끝나면 되돌아간다)
grant execute on function public.quote_approval_reissue(uuid) to authenticated;

select set_config('t.owner', tests.make_user('rm-owner@rm.test')::text, true);
select set_config('t.leaver', tests.make_user('rm-leaver@rm.test')::text, true);
select set_config('t.admin', tests.make_user('rm-admin@rm.test')::text, true);
insert into public.tenants (name, slug) values ('삭제 업체', 'rm-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'rm-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner'),
  (current_setting('t.co')::uuid, current_setting('t.leaver')::uuid, 'admin'),
  (current_setting('t.co')::uuid, current_setting('t.admin')::uuid, 'admin');
select set_config('t.pv', tests.ensure_price_version(current_setting('t.co')::uuid)::text, true);

-- 만든 사람의 상담·견적안·승인 링크를 만들고 {quote, token}을 돌려준다
create function pg_temp.link(p_user uuid) returns jsonb
language plpgsql
as $$
declare
  v_consult uuid := tests.make_consult(current_setting('t.co')::uuid, p_user);
  v_quote uuid;
begin
  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
  values (current_setting('t.co')::uuid, v_consult, current_setting('t.pv')::uuid,
          '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', p_user)
  returning id into v_quote;
  return jsonb_build_object('quote', v_quote, 'token',
    public.quote_approval_create(p_user, v_quote, 1, '{}', '{}', '<html></html>', '{}') ->> 'token');
end;
$$;
create function pg_temp.state(p_link text) returns text
language sql
as $$
  select public.quote_approval_view(current_setting(p_link)::jsonb ->> 'token') ->> 'state'
$$;

-- own: 떠날 사람이 만든 링크. taken: 남는 사람이 만들고 떠날 사람이 재발급.
-- handed: 떠날 사람이 만들고 남는 사람이 재발급. stay: 남는 사람의 링크.
select set_config('t.own', pg_temp.link(current_setting('t.leaver')::uuid)::text, true);
select set_config('t.taken', pg_temp.link(current_setting('t.owner')::uuid)::text, true);
select set_config('t.handed', pg_temp.link(current_setting('t.leaver')::uuid)::text, true);
select set_config('t.stay', pg_temp.link(current_setting('t.owner')::uuid)::text, true);

select tests.as_user(current_setting('t.leaver')::uuid);
select set_config('t.taken', jsonb_set(current_setting('t.taken')::jsonb, '{token}',
  public.quote_approval_reissue((current_setting('t.taken')::jsonb ->> 'quote')::uuid) -> 'token')::text, true);
select tests.as_service();
select tests.as_user(current_setting('t.admin')::uuid);
select set_config('t.handed', jsonb_set(current_setting('t.handed')::jsonb, '{token}',
  public.quote_approval_reissue((current_setting('t.handed')::jsonb ->> 'quote')::uuid) -> 'token')::text, true);
select tests.as_service();

select tests.as_user(current_setting('t.owner')::uuid);
select lives_ok(format('select public.member_remove(%L)', current_setting('t.leaver')), '구성원 삭제');
select tests.as_service();

select is(pg_temp.state('t.own'), 'void', '삭제된 사람이 만든 링크는 취소된다');
select is(pg_temp.state('t.taken'), 'void', '삭제된 사람이 재발급한 링크는 취소된다');
select is(pg_temp.state('t.handed'), 'pending', '남는 사람이 다시 발급한 링크는 남는다');
select is(pg_temp.state('t.stay'), 'pending', '남는 사람의 링크는 남는다');
select is((select status from public.quotes where id = (current_setting('t.own')::jsonb ->> 'quote')::uuid),
  'draft', '취소된 견적안은 초안으로 돌아간다');
select throws_ok(
  format($q$select public.quote_approval_approve(%L, '김고객', 'data:image/png;base64,iVBORw0KGgoAAAA=', '<html></html>')$q$,
    current_setting('t.own')::jsonb ->> 'token'),
  'P0001', 'conflict', '취소된 링크로는 서명할 수 없다');

select * from finish();
rollback;
