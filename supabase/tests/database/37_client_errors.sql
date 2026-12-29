-- 화면 오류 기록: 누구나 남기고 아무도 API로 못 읽는다 (0036)
begin;
select no_plan();
delete from private.client_errors;

select tests.as_anon();
select lives_ok(
  $$select public.client_error_log('실패 https://x.test/approve#tok a@b.co 010-1234-5678', '/approve', 'ua')$$,
  '로그인하지 않아도 남긴다');
select throws_ok('select * from private.client_errors', '42501', null, 'API 역할은 읽지 못한다');
select tests.as_service();
select is((select message from private.client_errors), '실패 (주소) (이메일) (숫자)', '주소·이메일·전화번호는 지운다');

update private.client_errors set at = now() - interval '31 days';
select public.client_error_log('새 오류', repeat('r', 300), 'ua');
select is((select count(*) from private.client_errors), 1::bigint, '30일 지난 기록은 지운다');
select is((select length(route) from private.client_errors), 100, '긴 값은 자른다');

select public.client_error_log('반복', '/', 'ua') from generate_series(1, 60);
select is((select count(*) from private.client_errors), 50::bigint, '한 시간 50건까지만 남긴다');

select * from finish();
rollback;
