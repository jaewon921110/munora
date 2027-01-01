-- 0053: 일정 알림(FCM). 알림을 받을 기기 토큰과, 알림 함수(push-schedule)가 읽는 대상.
-- 표는 private에 두고 API 역할에는 열지 않는다. 사용자는 자기 기기의 토큰만 넣고 뺀다.

create table private.push_tokens (
  token text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  updated_at timestamptz not null default now(),
  constraint push_tokens_len check (char_length(token) between 1 and 4096)
);
create index push_tokens_user_idx on private.push_tokens (user_id);
alter table private.push_tokens enable row level security;
revoke all on private.push_tokens from public, anon, authenticated, service_role;

-- 한 기기의 토큰은 마지막으로 로그인한 사람의 것이다
create function public.push_token_save(p_token text) returns void
language sql security definer set search_path = ''
as $$
  insert into private.push_tokens (token, user_id) values (p_token, auth.uid())
  on conflict (token) do update set user_id = excluded.user_id, updated_at = now();
$$;

create function public.push_token_drop(p_token text) returns void
language sql security definer set search_path = ''
as $$
  delete from private.push_tokens where token = p_token and user_id = auth.uid();
$$;

-- 알림 서버가 지운다: FCM이 더는 없는 기기라고 한 토큰
create function public.push_token_gone(p_token text) returns void
language sql security definer set search_path = ''
as $$
  delete from private.push_tokens where token = p_token;
$$;

-- 알림 서버 전용. p_user(일정을 고친 사람)가 그 상담을 고칠 수 있어야 한다. 본인 기기에는 보내지 않는다.
-- 알림은 외부(Google)를 거치므로 고객 이름·주소·메모는 돌려주지 않는다.
create function public.push_schedule(p_user uuid, p_schedule uuid, p_removed uuid[]) returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_tenant uuid;
  s private.schedules%rowtype;
  c public.consults%rowtype;
begin
  select m.tenant_id into v_tenant from public.memberships m where m.user_id = p_user;
  select * into s from private.schedules x where x.tenant_id = v_tenant and x.id = p_schedule;
  if not found then
    raise exception 'not_found';
  end if;
  select * into c from public.consults x
  where x.tenant_id = v_tenant and x.id = s.consult_id and x.deleted_at is null;
  if not found or private.consult_access(p_user, v_tenant, c.created_by, c.assignee_id, true) is not true then
    raise exception 'not_found';
  end if;

  return jsonb_build_object(
    'kind', s.kind,
    'onDate', s.on_date,
    'atTime', to_char(s.at_time, 'HH24:MI'),
    'cancelled', s.cancelled_at is not null,
    'tokens', coalesce((
      select jsonb_agg(t.token)
      from private.schedule_crew m
      join private.push_tokens t on t.user_id = m.user_id
      where m.tenant_id = v_tenant and m.schedule_id = s.id and m.user_id <> p_user), '[]'::jsonb),
    -- 담당에서 빠진 사람. 같은 업체 사람이고 지금 담당이 아닌 경우만
    'removedTokens', coalesce((
      select jsonb_agg(t.token)
      from public.memberships m
      join private.push_tokens t on t.user_id = m.user_id
      where m.tenant_id = v_tenant and m.user_id = any(p_removed) and m.user_id <> p_user
        and not exists (select 1 from private.schedule_crew x
                        where x.tenant_id = v_tenant and x.schedule_id = s.id and x.user_id = m.user_id)), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.push_token_save(text), public.push_token_drop(text), public.push_token_gone(text),
  public.push_schedule(uuid, uuid, uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.push_token_save(text), public.push_token_drop(text) to authenticated;
grant execute on function public.push_token_gone(text), public.push_schedule(uuid, uuid, uuid[]) to service_role;
