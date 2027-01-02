# 화면 오류 기록

화면에서 못 잡은 오류(Vue 오류, 처리 안 된 Promise 거절, 화면 이동 실패)를 `private.client_errors`에 남긴다. 화면이 안내 문구로 처리한 오류는 남지 않는다.

- 담는 것: 시각, 업체·사용자 id, 화면 경로 틀(`/quotes/:id`), 오류 문장, 브라우저 정보. 주소·이메일·긴 숫자는 지운다. 오류 문장에 섞인 이름은 지우지 못한다.
- 경로가 `push-schedule`인 줄은 화면 오류가 아니라, 하루가 지났거나 다섯 번 실패해 버린 일정 알림의 건수다(업체마다). 한 시간 50건 제한을 받지 않는다.
- 30일이 지나면 다음 기록이나 `pnpm purge --apply` 때 지운다. 한 시간에 50건까지만 남긴다(로그인한 사용자와 로그인 없는 호출을 따로 센다). 로그인 없이도 쓸 수 있어, 누가 일부러 채우면 그 시간의 로그인 전 오류가 빠진다.
- 알림은 없다. 직접 확인한다.

```powershell
pnpm exec supabase db query --remote --yes "select at, route, message, agent from private.client_errors order by id desc limit 30"
```
