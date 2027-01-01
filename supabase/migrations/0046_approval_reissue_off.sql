-- 0046: 온라인 승인 링크를 없앴다(2027-01-01). 설치된 옛 앱이 열리지 않는 새 링크를 만들지 못하게 재발급 실행 권한을 거둔다.
-- 대기 요청을 초안으로 되돌리는 quote_approval_cancel과 이력은 남긴다. 링크 만들기(quote_approval_create)는 service_role만 부르고 새 sign-quote는 부르지 않는다.
revoke execute on function public.quote_approval_reissue(uuid) from authenticated;
