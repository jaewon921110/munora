-- 서명 함수(sign-quote)는 서버 키로 게시된 가격표를 읽는다. 읽기 권한을 준 적이 없어, 새 테이블에 자동 권한을
-- 주지 않는 호스팅 프로젝트에서는 현장 서명이 500(internal)으로 실패했다.
grant select on public.price_list_versions to service_role;
