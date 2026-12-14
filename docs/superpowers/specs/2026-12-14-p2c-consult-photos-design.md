# p2c 현장 사진 설계

상태: 검토 중
상위 설계: `2026-12-03-saas-redesign-design.md` §6·§8·§9, 순서 결정 `2026-12-08-p2a-consult-quote-sign-design.md` §3-1

## 1. 의도

영업 담당자가 현장에서 문을 달 자리를 찍어 상담에 남기고, 사무실과 시공 때 날짜와 메모로 다시 본다. 뒤의 3D 계획이 이 사진 위에 문 모양을 합성한다. 휴대폰에서 카메라를 실제로 쓰는 것은 스토어 앱 출시에도 필요하다.

## 2. 목표 · 비목표 · 반목표

**목표**
- 상담 상세에서 촬영하거나 사진을 골라(여러 장) 올린다.
- 올리기 전에 브라우저에서 줄인다.
- 연결이 끊기면 자동으로 다시 시도하고, 연결이 돌아오면 이어 올린다.
- 날짜별로 묶어 보고(날짜마다 메모 하나), 크게 보고, 지운다.
- 권한은 상담을 그대로 따른다.

**비목표**
- 옵션 사진, 도장·로고 이미지, 3D·사진 합성.
- 고객에게 보이기(견적서, 서명본, 승인 링크에 사진을 넣지 않는다).
- 앱이나 탭을 닫은 뒤에도 이어 올리기, 오프라인 촬영 보관(오프라인 계획).
- 자르기·그리기 같은 편집, 동영상.
- 기존 업체 사진 이전(단계 5).

**반목표(이렇게 되면 실패)**
- 다른 업체 사람이나 그 상담을 볼 수 없는 구성원이 사진을 본다(저장소 주소를 직접 부르는 경우 포함).
- 올라간 것처럼 보였는데 실제로는 없다.
- 앱을 거쳐 올린 사진에 위치 정보(EXIF GPS)가 남는다.
- 사진이 많은 상담에서 화면이 원본을 한꺼번에 내려받아 느려진다.

## 3. 제약

- Supabase와 Cloudflare Pages 유지. 서버 키를 화면·CI·Pages에 두지 않는다. 이번에는 Edge Function을 바꾸지 않는다.
- 새 의존성은 `tus-js-client` 하나.
- 화면은 375·768·1024에서 가로 넘침 없이, 누르는 곳은 44px 이상.
- 로컬의 `supabase/config.toml`은 Storage가 꺼져 있다. 켜야 하고 CI도 Storage를 띄워야 DB 시험이 돈다.
- 지금 CSP(`apps/web/public/_headers`)는 `connect-src`·`img-src`에 `https://*.supabase.co`와 `blob:`을 이미 허용한다. 바꾸지 않는다.

## 4. 접근 방식

| 방식 | 내용 | 판단 |
|---|---|---|
| **A. 브라우저 → 저장소 직접** | 권한은 표와 `storage.objects`의 RLS가 검사 | **선택**. 상담 권한을 그대로 쓰고 서버 코드가 없다 |
| B. Edge Function 경유 | 함수가 올리기 허가와 기록을 담당 | 규칙이 한곳에 모이지만 코드·배포·왕복이 는다. 기각 |
| C. DB에 base64 저장 | 서명 이미지와 같은 방식 | DB가 빠르게 커진다. 기각 |

올리기 방법은 사용자 결정으로 **이어 올리기(TUS)** 를 넣는다. 일반 올리기 + 재시도만 쓰는 안은 채택하지 않았다.

## 5. 설계

### 5.1 데이터

새 표 `consult_photos`

| 열 | 내용 |
|---|---|
| `tenant_id`, `id` | 기본 키. `id`는 화면이 만든다(다시 시도해도 같은 사진) |
| `consult_id` | `(tenant_id, consult_id)` → `consults` |
| `created_by`, `created_at` | 올린 사람, 올린 시각 |
| `day` | 묶음 날짜. DB가 넣을 때 업체 시간대의 오늘로 정한다(화면이 정하지 않는다) |
| `width`, `height` | 줄인 사진의 크기(화면 자리 잡기용) |

파일 경로는 행에 저장하지 않고 정해진 규칙으로 만든다: `{tenant_id}/{consult_id}/{id}.jpg`, 작은 그림은 `{id}.thumb.jpg`. 행이 다른 업체의 파일을 가리킬 수 없다.

- 직접 쓰기 권한: 넣기(`id`, `consult_id`, `width`, `height`), 지우기. 고치기는 없다.

날짜 메모는 새 표 `consult_photo_notes`에 둔다: `(tenant_id, consult_id, day)`가 기본 키, `memo` 1~500자, `updated_by`, `updated_at`, `version`.

- 사진이 있는 날짜에만 만들 수 있다. 메모를 비우면 행을 지운다.
- 그 날짜의 마지막 사진을 지우면 DB가 메모도 함께 지운다(화면에서 확인할 때 알려 준다).
- 두 사람이 같은 메모를 고치면 뒤에 저장하는 쪽에 "다른 사람이 먼저 고쳤습니다"를 알리고 덮어쓰지 않는다(상담·견적안과 같은 `version` 비교).
- 보기·쓰기 조건은 아래 사진 표와 같다.
- 보기: 그 상담을 볼 수 있는 구성원. 삭제(소프트)한 상담의 사진은 안 보인다.
- 넣기·고치기·지우기: 그 상담을 쓸 수 있고, 상담이 `closed`가 아니고(`consult_closed`), 업체가 중지 상태가 아닐 때. 서명된 상담(`signed`)은 시공 기록을 위해 허용한다.
- 상담 1건에 100장까지. 동시에 넣어도 넘지 않게 상담 행을 잠그고 센다.
- **삭제 상담 차단은 정책에 직접 적는다.** `private.my_consult_access`에는 `deleted_at` 조건이 없고 `consults_select` 정책에만 있다. 표 정책과 저장소 정책 모두 "상담이 있고 `deleted_at is null`"을 명시한다.
- 새 업무 표이므로 격리 등록부(`supabase/seed/10_isolation_fixtures.sql`)에 `consult_photos`와 `consult_photo_notes` 행을 추가한다(빠지면 격리 검사가 실패한다).

### 5.2 저장소

- 버킷 `consult-photos`: 비공개, 파일당 5MB, `image/jpeg`만. 마이그레이션에서 만든다.
- `storage.objects` 정책: 경로가 위 규칙과 정확히 맞을 때만. 읽기는 상담 보기 권한, 넣기·지우기는 상담 쓰기 조건(5.1과 같음). 고치기 정책은 없다(덮어쓰기 불가).
- 예외: **자기가 올렸고 행이 없는 파일**은 올린 사람이 언제든 지울 수 있다. 올리는 중에 상담이 종료되면 쓰기 조건만으로는 남은 파일을 지울 수 없기 때문이다.
- 파일 정책은 행이 아니라 **경로의 상담**을 본다. 올리기는 행보다 먼저 일어나고, 지우기는 행보다 나중에 일어나기 때문이다.

### 5.3 올리기

1. 고른 파일을 하나씩 읽어 방향을 바로잡고, 긴 변 2000px JPEG와 400px 작은 그림을 만든다. 다시 인코딩하므로 EXIF(위치 정보)가 빠진다. 읽을 수 없는 형식이면 그 파일만 "올릴 수 없는 형식"으로 알린다.
2. 큰 그림은 TUS(`/storage/v1/upload/resumable`, 조각 6MB 고정, 덮어쓰기 없음)로, 작은 그림은 일반 올리기로 보낸다. 긴 재시도 중에 로그인 토큰이 바뀌면 새 토큰을 쓴다.
3. 두 파일이 올라간 뒤 행을 넣는다. 행이 없으면 화면에 사진이 없는 것이다. 행 넣기가 거부되면(권한, 종료된 상담, 100장) 올린 파일을 지운다.
4. 다시 시도는 같은 `id`를 쓴다. 이미 있는 파일이면 성공으로 본다(TUS의 "이미 있음"은 생성 `POST`에서 409로 알린다. 아래 실측 결과 참조).

**이어 올리기의 범위**: 화면이 열려 있는 동안. 줄인 사진은 6MB보다 작아 한 조각이므로, 중간에 끊겼을 때 서버가 받은 바이트부터 이어지는지는 아래 실측으로 정했다. 끝난 조각만 남고 조각 안에서 끊긴 바이트는 버려진다(6MB 조각 기준으로 확인). 어느 쪽이든 사용자에게 보장하는 것은 "자동으로 다시 시도해 연결이 돌아오면 끝난다"이다.

**실측 결과 (작업 1, 로컬 Supabase, storage-api v1.100.1, 1MB 파일, 인증 사용자 기준)**

- 생성 `POST /storage/v1/upload/resumable`: 머리글 `Tus-Resumable: 1.0.0`, `Upload-Length`, `Upload-Metadata`(bucketName·objectName·contentType·cacheControl을 base64로). `Authorization: Bearer <사용자 토큰>`만 있으면 **201**, `Location`은 절대 주소. `apikey`를 더해도 201. `apikey`만 있고 사용자 토큰이 없으면 403(`new row violates row-level security policy`). 인증 머리글이 없으면 HTTP 400 JSON(`Invalid Compact JWS`).
- `HEAD`(Location, `Authorization`만): **200**, `Upload-Offset`, `Upload-Length`. `PATCH`(`Upload-Offset`, `Content-Type: application/offset+octet-stream`, `Authorization`만): **204**, 끝나면 `Upload-Offset`이 전체 길이.
- **이어받기(raw)**: 1MB 중 300KB를 보내는 `PATCH` 도중 연결을 끊으면 `HEAD`의 `Upload-Offset`은 **0**이다. 끊긴 요청의 바이트는 버려진다. 0부터 다시 `PATCH`하면 204로 끝나고 내려받기도 1MB로 확인됐다.
- **이어받기(tus-js-client, 조각 256KB)**: 300KB를 넘긴 뒤 `abort()`하면 `HEAD` 결과 `Upload-Offset`은 **524288**(완료된 조각 2개는 보존). 재시작 뒤 첫 진행값도 524288이라 이어서 올라간다. 조각 단위로 완료된 `PATCH`만 남는다.
- tus-js-client에 `chunkSize`를 6MB로 준 1MB 올리기는 성공. (tus-js-client의 기본 `chunkSize`는 무한대이므로 6MB는 명시해야 한다.)
- **조각 6MB 고정 이어받기(와이어 수준, 1MB와 7MB 파일)**: 6MB 조각 안에서 끊으면(1MB 파일은 300KB, 7MB 파일은 첫 조각 3MB 지점) `HEAD` `Upload-Offset`이 0이고, 0부터 다시 보내면 204로 끝난다. 첫 조각(6MB)을 끝낸 뒤 둘째 조각(1MB) 0.5MB 지점에서 끊으면 `Upload-Offset`이 6291456으로 남고, 거기서 1MB를 이어 보내 204로 끝난다. 내려받은 바이트 수는 모두 원본과 같다.
- tus-js-client의 `abort()`를 조각 중간에 걸어 재는 것은 되지 않았다. 이 클라이언트의 진행 이벤트가 조각 완료 단위로만 와서 PATCH 중간에 `abort()`가 걸리지 않았다. 그래서 브라우저에서 조각 중간에 끊겼을 때의 동작은 와이어 수준 실측으로 추론한 것이다(같은 서버 규칙을 따른다고 본다).
- **"이미 있음"(TUS)**: 완료된 같은 `objectName`이 있으면 **생성 `POST`가 409**(본문 `The resource already exists`, `PATCH` 전에 거부). tus-js-client 오류 문구에 `response code: 409`가 들어가고 `originalResponse` 상태는 409. 미완료 같은 이름이 있으면 새 생성 `POST`는 201(덮어쓰기가 아니라 새 업로드 주소).
- **"이미 있음"(표준 올리기, `upsert` 꺼짐)**: 응답은 HTTP 400, 본문 JSON `{"statusCode":"409","error":"Duplicate","message":"The resource already exists","code":"KeyAlreadyExists"}`. supabase-js는 `StorageApiError`로 `message`가 `The resource already exists`, `status` 400, `statusCode` `"409"`. **판정은 HTTP 상태가 아니라 `statusCode` 문자열 `"409"`로 한다.**
- **권한 없음**(정책 없음): TUS 생성 `POST`는 403, 본문 `new row violates row-level security policy`(tus-js-client 오류는 `response code: 403`, `originalResponse` 상태 403). 생성은 됐는데 삽입 권한이 사라진 뒤의 최종 `PATCH`도 같은 403 본문으로 거부된다. 표준 올리기는 HTTP 400, 본문 JSON `{"statusCode":"403","error":"Unauthorized","message":"new row violates row-level security policy","code":"AccessDenied"}`. supabase-js는 `StorageApiError`, `message` 같은 문구, `status` 400, `statusCode` `"403"`, `code` `"AccessDenied"`.
- supabase-js 표준 올리기가 보내는 머리글 이름: `apikey`, `authorization`, `x-client-info`, `x-supabase-api-version`, `content-type`, `x-upsert`(upsert가 꺼져 있어도 `false`로 보냄). TUS 경로는 `Authorization`만 있으면 된다.
- 로컬 실행 메모: 설정된 Supabase CLI 3.5.0의 PostgREST 이미지 태그 `v17.1`은 레지스트리에 없어 `supabase start`가 실패했다. 이미 받아 둔 `v16.6`을 같은 이름으로 태그해 우회했다(로컬 전용).
- 측정 범위: Node에서 실행한 tus-js-client이므로 브라우저의 XHR·CORS·저장소 이어받기(fingerprint)는 재지 않았다. 권한 없음 시험은 정책을 지워 만들었고 실제 상담 권한 함수는 쓰지 않았다.

올리기 대기열은 상담 화면 밖(store)에 둔다. 앱 안에서 다른 화면으로 가도 계속 올라가고, 탭을 닫거나 새로고침하려 하면 경고한다. 로그아웃하면 대기열을 비운다.

### 5.4 화면 (상담 상세, 견적안 아래 "사진" 영역)

```
사진                         [사진 촬영] [사진 선택]
2026.12.14
메모: 현관 실측, 왼쪽 벽 기울어짐        [고치기]
[썸네일] [썸네일] [올리는 중 40%] [실패 · 다시 시도 / 취소]
2026.12.10
[메모 쓰기]
[썸네일]
```

- `사진 촬영`은 뒷면 카메라를 연다(지원하지 않는 기기에서는 파일 선택과 같다).
- 날짜는 올린 날(업체 시간대), 최신 날짜가 위.
- 날짜 제목 아래에 그날의 메모를 보이고 그 자리에서 쓰고 고친다.
- 썸네일을 누르면 크게 보기: 큰 그림, 지우기, 올린 사람·시각, 이전·다음.
- 지우기는 확인 뒤 **완전 삭제**(행 → 파일 두 개). 파일 지우기가 실패해 남은 파일은 아무에게도 안 보이며 그대로 둔다.
- 종료된 상담이나 쓰기 권한이 없으면 보기만 한다.
- 그림 주소는 1시간짜리 서명 주소를 한 번에 받아 쓰고, 만료되면 다시 받는다. 권한이 회수돼도 이미 받은 주소는 만료까지 열린다(받아들임).

### 5.5 남는 파일 (작성자 판단)

이번에는 정리 작업을 만들지 않는다. 남는 것은 두 가지다. (1) 올리는 중에 탭을 닫거나 지우기가 실패해 행 없이 남은 파일, (2) 삭제(소프트)한 상담의 사진. 둘 다 아무에게도 보이지 않고 저장 용량만 차지한다. (2)는 상담 자료를 지우지 않고 남기는 지금 방식과 같다. 용량이 문제가 되면 정리 도구를 따로 만든다.

## 6. 시험과 완료 기준

- pgTAP: 표와 `storage.objects` 양쪽에서 다른 업체, `view_all` 없는 남의 상담, 종료·삭제 상담, 중지 업체, 경로 위조, 101번째 사진, 덮어쓰기가 거부된다.
- 단위 시험: 줄이기 크기 계산, 대기열 상태 전환(실패·재시도·취소·이미 있는 파일).
- pgTAP에는 날짜 메모도 같은 거부 사례를 두고, 마지막 사진을 지우면 메모가 사라지는 것을 확인한다.
- E2E: 올리기 → 보임 → 날짜 메모 → 지우기, 권한 없는 구성원에게 안 보임, 종료된 상담은 보기만.
- 연결 끊김 뒤 완료되는 것을 브라우저에서 확인. 375·768·1024 확인.
- 코드 검토와 `claude-security` 스캔.

## 7. 배포

마이그레이션(버킷·표·정책) → 화면 병합. 각각 사용자 승인 뒤. 저장 용량과 전송량 한도는 Supabase 요금제를 따르므로 대시보드에서 본다.

## 8. 구현자에게 맡기는 것

JPEG 품질, 동시에 올리는 장수, 컴포넌트 나누기, 오류 문구(사용자가 검토).
