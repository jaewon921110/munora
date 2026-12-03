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
