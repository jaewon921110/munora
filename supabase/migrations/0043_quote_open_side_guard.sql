-- 0043: 열림 방향(openSide)을 모르는 예전 화면이 저장하면서 방향을 지우지 못하게 한다.
-- 새 화면은 견적 입력을 쓸 때 x-munora-quote: 2 헤더를 보낸다. 권한 장치가 아니라 호환 장치다.
-- 거절 코드는 예전 화면도 아는 conflict를 쓴다(저장을 멈추고 새로 불러오라고 안내한다).
create function private.quotes_open_side_guard() returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_headers text := nullif(current_setting('request.headers', true), '');
begin
  -- 헤더가 없으면 API 요청이 아니다(마이그레이션, 서버 작업)
  if v_headers is not null
    and (v_headers::jsonb ->> 'x-munora-quote') is distinct from '2'
    and new.input is distinct from old.input
    and jsonb_path_exists(old.input, '$.doors[*].openSide') then
    raise exception 'conflict';
  end if;
  return new;
end;
$$;
revoke all on function private.quotes_open_side_guard() from public, anon, authenticated, service_role;

-- 이름 순서상 quotes_signed_lock 뒤에 돈다(서명·승인 잠금 오류가 먼저다)
create trigger quotes_writer_guard
  before update of input on public.quotes
  for each row execute function private.quotes_open_side_guard();
