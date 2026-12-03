begin;
select * from no_plan();

-- tenant_id 열을 가진 public 일반·분할 표
create temp view iso_tenant_tables as
select c.oid, c.relname, c.relrowsecurity
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public'
  and c.relkind in ('r', 'p')
  and exists (
    select 1 from pg_attribute a
    where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped
  );

select ok(count(*) > 0, 'tenant_id 열을 가진 public 표를 하나 이상 찾았다') from iso_tenant_tables;

-- (a) RLS가 켜져 있다
select ok(t.relrowsecurity, format('%s: RLS가 켜져 있다', t.relname))
from iso_tenant_tables t;

-- (b) 격리 시험 등록부에 있다
select ok(
  exists (select 1 from tests.fixtures f where f.table_name = t.relname),
  format('%s: tests.fixtures에 등록돼 있다', t.relname)
)
from iso_tenant_tables t;

-- (c) 두 업체 표 사이의 외래키는 자식의 tenant_id와 부모의 tenant_id가 같은 자리에 짝지어 있다
-- (포함만 검사하면 (tenant_id, par_id) -> t_par(id, tenant_id) 같은 뒤바뀐 외래키가 통과한다)
select ok(
  exists (
    select 1
    from generate_subscripts(con.conkey, 1) as i
    join pg_attribute ca on ca.attrelid = con.conrelid and ca.attnum = con.conkey[i]
    join pg_attribute pa on pa.attrelid = con.confrelid and pa.attnum = con.confkey[i]
    where ca.attname = 'tenant_id' and pa.attname = 'tenant_id'
  ),
  format('%s: 외래키 %s는 자식 tenant_id를 부모 tenant_id와 짝지어 참조한다', child.relname, con.conname)
)
from pg_constraint con
join iso_tenant_tables child on child.oid = con.conrelid
join iso_tenant_tables parent on parent.oid = con.confrelid
where con.contype = 'f';

select * from finish();
rollback;
