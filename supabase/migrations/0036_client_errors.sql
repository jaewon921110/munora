-- 0036: 화면에서 난 오류 기록. 운영자만 SQL로 읽는다(docs/errors.md).
-- 로그인 전 화면의 오류도 받아야 해 anon에도 연다. 넘침은 한 시간 50건 상한으로, 보관은 30일로 막는다.

create table private.client_errors (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  tenant_id uuid,
  user_id uuid,
  route text not null,
  message text not null,
  agent text not null
);
alter table private.client_errors enable row level security;
revoke all on private.client_errors from public, anon, authenticated, service_role;
create index client_errors_at_idx on private.client_errors (at);

create function public.client_error_log(p_message text, p_route text, p_agent text) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  delete from private.client_errors where at < now() - interval '30 days';
  if (select count(*) from private.client_errors where at > now() - interval '1 hour') >= 50 then
    return;
  end if;
  insert into private.client_errors (tenant_id, user_id, route, message, agent)
  values (
    private.current_tenant(), auth.uid(), left(coalesce(p_route, ''), 100),
    -- 오류 문장에 섞일 수 있는 주소·이메일·긴 숫자(전화번호)를 지우고 남긴다
    left(regexp_replace(regexp_replace(regexp_replace(coalesce(p_message, ''),
      'https?://[^\s]+', '(주소)', 'g'),
      '[^\s@]+@[^\s@]+', '(이메일)', 'g'),
      '\d[\d -]{5,}\d', '(숫자)', 'g'), 500),
    left(coalesce(p_agent, ''), 200));
end;
$$;

revoke all on function public.client_error_log(text, text, text) from public;
grant execute on function public.client_error_log(text, text, text) to anon, authenticated;
