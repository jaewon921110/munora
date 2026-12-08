-- 빈 any 조건 거부, 할인 경고 기준 ≤ 상한 (0013)
begin;
select no_plan();

-- 0. 시험 데이터 (세션 postgres 역할)
select set_config('t.owner', tests.make_user('p1d-owner@p1d.test')::text, true);
insert into public.tenants (name, slug) values ('p1d 업체', 'p1d-co');
select set_config('t.co', (select id::text from public.tenants where slug = 'p1d-co'), true);
insert into public.memberships (tenant_id, user_id, role) values
  (current_setting('t.co')::uuid, current_setting('t.owner')::uuid, 'owner');

select tests.as_user(current_setting('t.owner')::uuid);

-- 1. 빈 any 조건
select throws_ok($$insert into public.promo_rules (name, kind, amount_won, "when") values ('빈any', 'amount', 1000, '{"match":"any","conds":[]}')$$, '23514', null, '빈 any 프로모션은 거부');
select throws_ok($$insert into public.auto_items (name, price, unit, "when") values ('빈any', 0, 'fixed', '{"match":"any","conds":[]}')$$, '23514', null, '빈 any 자동 항목은 거부');
select lives_ok($$insert into public.promo_rules (name, kind, amount_won, "when") values ('빈all', 'amount', 1000, '{"match":"all","conds":[]}')$$, '빈 all 프로모션은 허용');
select lives_ok($$insert into public.promo_rules (name, kind, amount_won, "when") values ('줄any', 'amount', 1000, '{"match":"any","conds":[{"type":"always"}]}')$$, '줄이 있는 any 프로모션은 허용');

-- 2. 할인 경고 기준 ≤ 상한
select throws_ok($$insert into public.pricing_settings (max_discount_pct, discount_warn_pct) values (30, 40)$$, '23514', null, '경고 기준이 상한보다 크면 거부');
select lives_ok($$insert into public.pricing_settings (max_discount_pct, discount_warn_pct) values (50, 20) on conflict (tenant_id) do update set max_discount_pct = 50, discount_warn_pct = 20$$, '업체 설정을 (상한 50, 경고 20)으로 넣는다');
select throws_ok($$update public.pricing_settings set max_discount_pct = 10$$, '23514', null, '상한을 경고 기준 아래로 낮추면 거부');
select lives_ok($$update public.pricing_settings set discount_warn_pct = 50$$, '경고 기준을 상한과 같게 두면 허용');

select * from finish();
rollback;
