-- 0044: 옵션의 개수 입력 단위(per_count)와 3D 문의 새 모양 값.
-- 값 목록은 apps/web/src/lib/doorLook.ts와 같아야 한다.

-- 개수 입력은 사람이 고르는 옵션에만 쓴다. 자동 항목(auto_items)의 제약은 그대로다.
alter table public.option_groups drop constraint option_groups_unit;
alter table public.option_groups
  add constraint option_groups_unit check (unit in ('fixed', 'per_qty', 'per_length', 'percent', 'per_count'));

-- 0023의 함수를 바꾼다: 유리·손잡이·간살 값을 늘리고 부품(part), 나뭇결(wood), 도면 번호(design),
-- 레일(rail), 스위치(switch), 센서(sensor)를 더한다.
create or replace function private.composite_option_look(p jsonb) returns jsonb
language sql immutable set search_path = ''
as $$
  select case
    when jsonb_typeof(p) is distinct from 'object' then null
    when (select count(*) from jsonb_object_keys(p) as x(kname)) <> 1 then null
    else case (select x.kname from jsonb_object_keys(p) as x(kname))
      when 'frame' then
        case when jsonb_typeof(p -> 'frame') = 'string' and (p ->> 'frame') ~ '^#[0-9A-Fa-f]{6}$'
          then jsonb_build_object('frame', p ->> 'frame') end
      when 'glass' then
        case when jsonb_typeof(p -> 'glass') = 'string' and (p ->> 'glass') in (
          'clear', 'frosted', 'bronze', 'gray', 'aqua', 'reeded', 'fluted', 'bronze_wire', 'titanium_wire',
          'satin', 'bronze_satin', 'gray_satin', 'white', 'bp', 'bp_beige', 'reeded_gray', 'reeded_bronze',
          'fabric', 'fabric_brown')
          then jsonb_build_object('glass', p ->> 'glass') end
      when 'bars' then
        case when jsonb_typeof(p -> 'bars') = 'string' and (p ->> 'bars') in ('none', 'vertical', 'grid', 'partial')
          then jsonb_build_object('bars', p ->> 'bars') end
      when 'handle' then
        case when jsonb_typeof(p -> 'handle') = 'string' and (p ->> 'handle') in (
          'bar', 'knob', 'recessed', 'recessed_black', 'recessed_white', 'recessed_gold',
          'knob_white', 'knob_black', 'knob_gold', 'gs191', 'gs161', 'acrylic', 'wood')
          then jsonb_build_object('handle', p ->> 'handle') end
      when 'part' then
        case when jsonb_typeof(p -> 'part') = 'string'
          and (p ->> 'part') in ('arch', 'half_arch', 'panel', 'split', 'band')
          then jsonb_build_object('part', p ->> 'part') end
      when 'wood' then
        case when jsonb_typeof(p -> 'wood') = 'string' and (p ->> 'wood') ~ '^#[0-9A-Fa-f]{6}$'
          then jsonb_build_object('wood', p ->> 'wood') end
      when 'design' then
        -- 번호 범위는 lib/doorDesign.ts의 도면 수와 같다
        case when jsonb_typeof(p -> 'design') = 'string' and (p ->> 'design') ~
          '^(ONE-(0[1-9]|1[0-9]|2[0-3])|SOLO-(0[1-9]|1[0-2])|ASYM-(0[1-9]|1[0-5])|TRIPLE-(0[1-9]|1[0-9]|2[01])|PAIR-(0[1-9]|1[01]))$'
          then jsonb_build_object('design', p ->> 'design') end
      when 'rail' then
        case when jsonb_typeof(p -> 'rail') = 'string' and (p ->> 'rail') in ('nickel', 'black', 'white', 'gold', 'gray')
          then jsonb_build_object('rail', p ->> 'rail') end
      when 'switch' then
        case when jsonb_typeof(p -> 'switch') = 'string'
          and (p ->> 'switch') in ('oval_black', 'oval_white', 'round_white', 'round_gray', 'round_black')
          then jsonb_build_object('switch', p ->> 'switch') end
      when 'sensor' then
        case when jsonb_typeof(p -> 'sensor') = 'string' and (p ->> 'sensor') in ('exposed', 'recessed')
          then jsonb_build_object('sensor', p ->> 'sensor') end
      else null
    end
  end
$$;

-- 0043의 보호를 개수와 여닫이 방식에도 적용한다: 이를 모르는 예전 화면이 저장하면 값이 사라진다(개수는 금액이 줄어든다).
create or replace function private.quotes_open_side_guard() returns trigger
language plpgsql set search_path = ''
as $$
declare
  v_headers text := nullif(current_setting('request.headers', true), '');
begin
  -- 헤더가 없으면 API 요청이 아니다(마이그레이션, 서버 작업)
  if v_headers is not null
    and (v_headers::jsonb ->> 'x-munora-quote') is distinct from '2'
    and new.input is distinct from old.input
    and (jsonb_path_exists(old.input, '$.doors[*].openSide') or jsonb_path_exists(old.input, '$.doors[*].counts')
      or jsonb_path_exists(old.input, '$.doors[*].swing')) then
    raise exception 'conflict';
  end if;
  return new;
end;
$$;

-- 문마다의 개수는 1~999의 정수만 저장한다. 화면(toInput)은 맞지 않는 값을 버리고 개수 1로 계산하므로 저장할 때 막는다.
alter table public.quotes add constraint quotes_input_counts check (
  -- type()은 배열을 풀지 않는다. 필터로 바로 검사하면 lax 모드가 배열을 펼쳐 [] 가 빠져나간다
  not jsonb_path_exists(input, '$.doors[*].counts.type() ? (@ != "object")')
  and not jsonb_path_exists(input, '$.doors[*].counts.*.type() ? (@ != "number")')
  and not jsonb_path_exists(input, '$.doors[*].counts.* ? (@ < 1 || @ > 999 || @ != @.floor())')
);
