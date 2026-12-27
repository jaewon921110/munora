# 메일 발송 설정

Supabase 기본 메일은 프로젝트 팀원에게만, 시간당 2통만 나간다. 외부 업체를 받으려면 SMTP를 연결해야 한다. 설정은 대시보드에서 직접 하며, 비밀번호·API 키를 저장소에 적지 않는다.

1. 보낼 곳을 고른다.
   - 도메인이 있으면: Resend 등 발송 서비스에 도메인을 등록한다(SPF·DKIM). `*.pages.dev` 주소로는 보낼 수 없다.
   - 도메인이 없으면(임시): Gmail의 앱 비밀번호로 `smtp.gmail.com:465`를 쓴다. 하루 발송 한도가 있고 보내는 주소가 개인 Gmail이 된다.
2. Supabase 대시보드 → Authentication → SMTP Settings에 입력한다.
3. Authentication → Emails에서 양식을 바꾼다.
   - Reset password: `supabase/templates/recovery.html` (제목 `[MUNORA] 비밀번호 재설정 인증번호`). **이 양식을 넣지 않으면 메일에 인증번호가 없어 앱의 비밀번호 재설정이 동작하지 않는다.**
   - Confirm signup: `supabase/templates/confirmation.html` (제목 `[MUNORA] 이메일 확인`)
4. 팀원이 아닌 주소로 가입과 비밀번호 재설정을 한 번씩 해 본다.
