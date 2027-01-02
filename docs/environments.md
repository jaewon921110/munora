# 환경과 배포

## 1. 환경 3개

| 환경 | Supabase 프로젝트 이름 | 반영 방법 | 승인 규칙 |
|---|---|---|---|
| 로컬 | `munora` (`supabase/config.toml`의 `project_id`) | `pnpm db:start` 후 `pnpm db:reset`으로 마이그레이션·시드 적용 | 승인 없이 자유롭게 반영 |
| 스테이징 | `munora` (ref `umlmcipmxacnjrxnlgvo`), 웹 `https://munora-eei.pages.dev` (Pages 프로젝트 `munora`) | `supabase link` 후 `supabase db push --remote` (아래 3절) | DB 변경 때마다 사용자의 새 승인 필요 |
| 운영 | 아직 없음. 스테이징 프로젝트 `munora`를 나중에 운영으로 전환한다(2026-12-07 결정) | 스테이징 검증 후 같은 절차 | DB 변경·배포 때마다 사용자의 새 승인 필요 |

- `munora`를 운영으로 전환할 때 지금의 업체는 첫 업체로 그대로 쓴다. 시험 상담·원장·거래처·구성원은 앱에서 삭제·취소·사용 중지·제거하고(서명본과 감사 기록은 남는다), 실제 데이터를 넣기 전에 백업 방법을 정한 뒤 이 표를 고친다(`superpowers/specs/2026-12-23-p5-data-migration-design.md`). 전환 뒤에는 별도의 스테이징이 없으므로 스키마 변경은 로컬과 CI에서 검증한다.

- 스키마는 마이그레이션 파일(`supabase/migrations/`)로만 바꾼다. SQL 에디터에 직접 붙여넣지 않는다.
- 병합, 배포, 스테이징 DB 반영, 운영 DB 반영은 각각 사용자의 매번 새 승인이 필요하다. 이전 승인은 다음 작업에 이어지지 않는다.

## 2. 환경 변수

| 이름 | 어디서 쓰나 | 비고 |
|---|---|---|
| `VITE_SUPABASE_URL` | 웹(빌드 시점 주입) | 공개 값. 로컬은 루트 `.env.local`, 스테이징·운영은 Cloudflare Pages 환경 변수 |
| `VITE_SUPABASE_ANON_KEY` | 웹(빌드 시점 주입) | 공개 anon 키. 로컬·스테이징·운영마다 다르다 |
| `VITE_KAKAO_MAP_KEY` | 웹·앱(빌드 시점 주입) | 공개 값. 카카오 개발자 콘솔의 JavaScript 키. 콘솔에서 웹 도메인(앱은 `https://localhost`)을 등록해야 지도가 뜬다. 없으면 시공 사례는 목록만 보인다 |
| `VITE_PUBLIC_WEB_URL` | 앱 빌드(`build:android`) | 초대 링크에 쓰는 웹 주소. 루트 `.env.android` |
| `SUPABASE_SERVICE_ROLE_KEY` | `pnpm tenant:create`만 | 운영자의 셸에만 임시로 넣는다. 파일·저장소·Pages 환경 변수에 넣지 않는다. 출력하지 않는다 |
| `SUPABASE_URL` | Edge Function(`sign-quote`) | 함수 실행 환경이 자동으로 넣는다. 저장소에 쓰지 않는다 |
| `SUPABASE_PUBLISHABLE_KEYS` | Edge Function | JSON, `default` 키를 읽는다. 없으면 예전 이름 `SUPABASE_ANON_KEY`를 읽는다 |
| `SUPABASE_SECRET_KEYS` | Edge Function | JSON, `default` 키를 읽는다. 없으면 예전 이름 `SUPABASE_SERVICE_ROLE_KEY`를 읽는다. 서버 키라 저장소·CI·Pages에 두지 않는다 |

- `VITE_` 접두사가 없는 값은 번들에 들어가지 않는다.
- 서비스 키는 브라우저 번들, CI, 저장소 어디에도 두지 않는다. CI 워크플로는 비밀값을 요구하지 않는다.

## 3. 스테이징·운영 마이그레이션 반영 절차

1. 대상 프로젝트를 연결한다: `pnpm exec supabase link --project-ref <프로젝트 ref>`. DB 비밀번호는 CLI 프롬프트에 직접 입력하거나, 운영자의 셸에서만 `SUPABASE_DB_PASSWORD` 환경 변수로 넘긴다. 어떤 파일(`.env` 포함)에도 쓰지 않는다.
2. 드라이런으로 변경 내용을 확인한다: `pnpm exec supabase db push --remote --dry-run`. Supabase CLI 3.x는 `--remote`가 없으면 연결된 프로젝트가 아니라 로컬 DB를 대상으로 한다. 출력 첫 줄 `Target:`에 연결한 프로젝트가 나오는지 확인한다.
3. 드라이런 출력을 사용자에게 보여 주고 이번 반영에 대한 승인을 받는다.
4. 승인 후에만 반영한다: `pnpm exec supabase db push --remote`
5. 반영 뒤 사용자 확인 결과를 기록한다.

반영 기록:

| 날짜 | 대상 | 마이그레이션 | 확인 |
|---|---|---|---|
| 2026-12-07 | 스테이징 `munora` | `0001`~`0009` (처음 반영, 시드 없음) | `supabase migration list --remote`에서 로컬과 원격 9개 일치 |
| 2026-12-07 | 스테이징 `munora` | `0010` (초대 미리 확인 `invite_check`, 시드 없음) | `supabase migration list --remote`에서 로컬과 원격 10개 일치 |
| 2026-12-07 | 스테이징 `munora` | `0011`·`0012` (카탈로그·가격표, 시드 없음) | 작업 지시서 기준 날짜·범위. `migration list --remote` 대조 기록은 이 저장소에 없음 |
| 2026-12-08 | 스테이징 `munora` | `0013` | 작업 지시서 기준 날짜·범위. 원격 대조 기록 없음 |
| 2026-12-08 | 스테이징 `munora` | `0014`~`0020` (상담·견적·서명 DB, 시드 없음) | 작업 지시서 기준 날짜·범위. 원격 대조 기록 없음 |
| 2026-12-14 | 스테이징 `munora` | `0021` (온라인 승인, 시드 없음) | 드라이런에서 `0021` 하나 확인. 반영 뒤 `supabase migration list --remote`에서 `0001`~`0021` 일치. 함수 배포와 화면 병합은 8절 순서를 따른다 |
| 2026-12-15 | 스테이징 `munora` | `0022` (현장 사진 표·저장소 버킷·정책, 시드 없음) | 드라이런에서 `0022` 하나 확인. 반영 뒤 읽기 전용 조회로 마이그레이션 22개, 비공개 버킷 `consult-photos`(5MB, `image/jpeg`), 저장소 정책 3개(읽기·넣기·지우기), 표 정책 7개 확인 |
| 2026-12-18 | 스테이징 `munora` | `0023` (문 합성 표 `consult_composites`·조회 함수 `composite_catalog`, 시드 없음) | 드라이런에서 `0023` 하나 확인. 반영 뒤 같은 드라이런이 "Remote database is up to date"를 돌려줌. 병합은 반영 뒤 |
| 2026-12-23 | 스테이징 `munora` | `0024`·`0025` (시공 완료 상태·견적 잠금, 일정 표·함수, 시드 없음) | 드라이런에서 두 개만 확인. 반영 뒤 `supabase migration list`에서 `0001`~`0025` 일치. 병합은 반영 뒤 |
| 2026-12-23 | 스테이징 `munora` | `0026` (대시보드 함수 `dashboard_todo`·`dashboard_sales`, 시드 없음) | 드라이런에서 `0026` 하나 확인. 반영 명령 출력에서 `0026` 하나 적용·시드 없음 확인. 병합은 반영 뒤 |
| 2026-12-23 | 스테이징 `munora` | `0027` (거래처 원장 표 `vendors`·`ledger_entries`와 함수, 시드 없음) | 드라이런에서 `0027` 하나 확인. 반영 뒤 `supabase migration list`에서 `0001`~`0027` 일치. 병합은 반영 뒤 |
| 2026-12-23 | 스테이징 `munora` | `0028` (월 정산 마감 표 `month_closes`, 함수 `settlement_*`, 원장·상담 잠금, 시드 없음) | 드라이런에서 `0028` 하나 확인. 반영 뒤 `supabase migration list`에서 `0001`~`0028` 일치. 병합은 반영 뒤 |
| 2026-12-24 | 스테이징 `munora` | `0029` (견적안의 가격표 버전을 서버가 정하는 트리거, 시드 없음) | 드라이런에서 `0029` 하나 확인. 반영 뒤 `supabase migration list`에서 `0001`~`0029` 일치. 병합은 반영 뒤 |
| 2026-12-24 | 스테이징 `munora` | `0030`·`0031` (업체 잠금 뒤 소속 확인, 상담·견적안·사진 저장 상한, 시드 없음) | 드라이런에서 두 개만 확인. 반영 뒤 읽기 전용 조회로 마이그레이션 31개와 새 트리거 3개 확인. 병합은 반영 뒤 |
| 2026-12-27 | 스테이징 `munora` | `0032` (구성원 삭제 시 대기 승인 링크 취소, 시드 없음) | 드라이런에서 `0032` 하나 확인. 반영 뒤 `supabase migration list`에서 `0001`~`0032` 일치. 병합 뒤 반영 |
| 2026-12-29 | 스테이징 `munora` | `0033` (승인한 고객이 30일 동안 서명본 다시 보기, 시드 없음) | 드라이런에서 `0033` 하나 확인. 반영 뒤 `supabase migration list --remote`에서 `0001`~`0033` 일치. 병합(PR #40) 뒤 반영. 화면에서의 확인은 아직 하지 않음 |
| 2026-12-29 | 스테이징 `munora` | `0034` (온라인 승인의 접속 IP·브라우저 정보 기록, 시드 없음) | 드라이런에서 `0034` 하나 확인. 반영 뒤 `supabase migration list --remote`에서 `0034` 확인. 함수 배포와 병합(PR #42) 전에 반영 |
| 2026-12-29 | 스테이징 `munora` | `0035` (보존 기간이 지난 상담 파기 함수, 시드 없음) | 드라이런에서 `0035` 하나 확인. 병합(PR #46) 뒤 반영, `supabase migration list --remote`에서 `0001`~`0035` 일치. `pnpm purge`로 대상 0건 확인, `--apply`는 실행하지 않음 |
| 2026-12-29 | 스테이징 `munora` | `0036`·`0037` (화면 오류 기록, 전수 검사 수정, 시드 없음) | 병합(PR #48·#49) 뒤 반영. `supabase migration list`에서 `0001`~`0037` 일치 |
| 2026-12-29 | 스테이징 `munora` | `0038` (AS 이력 `consult_services`, 사진의 `service_id`, `download` 권한, 시드 없음) | 드라이런에서 `0038` 하나 확인. 병합(PR #50) 전에 반영, `supabase migration list --linked`에서 `0038` 확인. 로그인한 화면은 확인하지 않음 |
| 2026-12-31 | 스테이징 `munora` | `0040`·`0041` (보존 기간 뒤 새 AS 차단, 다운로드 권한 RPC, 시드 없음) | 드라이런에서 두 개만 확인. 병합(PR #52) 전에 반영, `supabase migration list --linked`에서 `0040`·`0041` 확인. 전수 검토 브랜치의 `0042`(전에는 `0039`)는 아직 반영 전이다 |
| 2027-01-01 | 스테이징 `munora` | `0042`~`0046` (전수 검토 수정, 옵션 개수·3D 문 모양, 실측 치수 추가금, 승인 링크 재발급 중단, 시드 없음) | 드라이런에서 다섯 개만 확인, 읽기 전용 조회로 `0044` 제약 위반 0건 확인 뒤 병합(PR #54) 전에 반영. 반영 뒤 같은 드라이런이 "Remote database is up to date", 대기 중 승인 견적 0건. 로그인 뒤 화면 확인은 아직 하지 않음 |
| 2027-01-01 | 스테이징 `munora` | `0047` (`sign-quote`가 읽는 가격표의 `id`·`doc` SELECT를 `service_role`에 부여, 시드 없음) | 반영 전에는 현장 서명이 500(`internal`)이었다(권한이 없어 staging에서 서명이 될 수 없었다). 드라이런에서 이 하나만 확인, 병합(PR #56) 전에 반영. 반영 뒤 열 권한 확인, 실기기에서 서명 완료와 서명본 저장 확인 |
| 2027-01-01 | 스테이징 `munora` | `0048`·`0049` (거래처 사업자 정보, 이미 구성원인 사람 초대 차단, 시드 없음) | 드라이런에서 두 개만 확인, 병합(PR #58) 전에 반영. 반영 뒤 `supabase migration list --linked`에서 `0048`·`0049` 확인. 실기기에서 거래처 목록 열기 확인, 거래처 저장과 초대는 staging에서 확인하지 않음 |

`pnpm db:reset`과 `pnpm db:test`는 로컬 전용이다. 원격에 대해 실행하지 않는다.

- `supabase db push --include-seed`는 스테이징·운영에 절대 쓰지 않는다. 시드(`supabase/seed/`)에는 시험 도우미와 시험 데이터가 있어 원격에 들어가면 안 된다. 원격에는 `--include-seed` 없이 마이그레이션만 반영한다.

## 4. 스테이징을 열기 전에 정할 인증 설정

로컬 `supabase/config.toml`은 개발 편의를 위해 이메일 확인을 끈 상태다. 스테이징을 열기 전에 다음을 정한다.

- 이메일 확인(Auth 설정 "Confirm email"): 스테이징과 운영에서 켜기로 결정했다(2026-12-04). 가입 화면은 새 이메일과 이미 가입된 이메일에 같은 안내를 보여 주며, 이는 이 설정이 켜져 있어야 성립한다(끄면 서버가 "이미 가입됨" 오류를 준다). 인증 API를 직접 호출한 응답은 Supabase가 정하며 앱에서 바꿀 수 없다. 실제 초대를 하나라도 수락받기 전에 켜져 있어야 한다. `invite_accept`는 `auth.users.email_confirmed_at`을 믿으므로, 이 설정이 꺼져 있으면 확인되지 않은 이메일로도 초대가 수락된다. 켜면 가입 후 확인 메일 경로가 필요하다.
- 확인 메일을 누른 뒤에는 자동으로 로그인하지 않는다. 앱은 주소에 실린 로그인 토큰을 받지 않는다. 초대받은 사람은 초대 링크를 다시 열어 '기존 계정'으로 로그인한다.
- 확인 메일을 누른 뒤 원래 초대 링크로 돌아가는 리다이렉트는 아직 설계되지 않았다.
- 초대 링크 리다이렉트: 초대 링크로 가입한 뒤 돌아오는 경로는 아직 설계되지 않았다. 설계 전에는 스테이징에서 초대 가입 흐름을 완전하게 보장하지 않는다.
- Site URL과 추가 리다이렉트 URL: 로컬은 `http://localhost:5173`이다. 스테이징은 Pages의 실제 주소로 바꾼다.

## 5. 보안 헤더와 Referrer 정책

- `apps/web/public/_headers`는 빌드 결과물 `dist/_headers`로 복사되어 Cloudflare Pages 배포에서만 적용된다. `vite dev`와 `vite preview`에는 적용되지 않는다.
- CSP는 외부 스크립트만 허용한다. 빌드된 `index.html`에는 인라인 스크립트가 없다.
- Supabase 주소는 `*.supabase.co`만 허용한다. 커스텀 도메인이나 다른 주소를 쓰면 `connect-src`(API·realtime 주소)와 `img-src`를 함께 고친다.
- `index.html`의 `<meta name="referrer" content="no-referrer">`는 그대로 둔다. 이 메타 태그는 모든 경로를 서빙하는 앱 문서 전체에 적용된다. 초대 링크 URL에는 토큰이 들어 있으므로, 문서에서 나가는 요청에 주소가 Referer로 실리지 않게 하려는 것이다. `_headers`의 `Referrer-Policy`는 이 HTML 문서 이외의 응답(스크립트, 스타일, 이미지, API 요청 등)에 대한 정책이다.

## 6. CI (`.github/workflows/ci.yml`)

- 트리거: `pull_request`, `main`에 대한 `push`. 권한은 `contents: read`만 쓴다.
- `web` 작업: 설치 → `pnpm verify`(lint, typecheck, test, check:keys) → `pnpm -F @munora/web build`.
- `db` 작업: 설치 → `pnpm exec supabase start` → `pnpm db:reset` → `pnpm db:test`. Supabase CLI는 devDependency(3.5.0)를 그대로 쓴다.
- `edge (sign-quote + e2e)` 작업: 설치 → `supabase start` → `pnpm db:reset` → `supabase functions serve sign-quote`를 백그라운드로 띄우고 401이 돌아올 때까지 최대 60초 기다린 뒤 `pnpm test:edge` → 같은 step에서 Playwright 브라우저 설치 → `pnpm test:e2e`. 서버 키는 로컬 스택의 `supabase status -o env`에서 같은 step의 셸 변수로만 넘기며, GitHub 비밀값은 요구하지 않는다. 실패하면 `playwright-report/`와 `test-results/`를 3일 보존으로 올린다.
- Node는 CI에서 `22`(현재 22 라인의 최신)를 쓴다. 로컬은 Node 22가 필요하고(`package.json` engines `>=22`), 22.22 이상을 권장한다. 22.17에서도 설치는 되지만 일부 babel 패키지가 엔진 경고를 낸다.
- 의존성 설치 스크립트는 `pnpm-workspace.yaml`의 `allowBuilds`에서 `esbuild: false`로 막았다. 그래서 `pnpm install --frozen-lockfile`이 `ERR_PNPM_IGNORED_BUILDS` 없이 끝난다.
- 병합 조건: `web`, `db`, `edge` 세 작업이 모두 통과해야 한다.

## 7. Cloudflare Pages 배포 설정

- 프로젝트 루트: 저장소 루트(pnpm 워크스페이스이므로 루트에서 설치한다)
- 빌드 명령: `pnpm -F @munora/web build`
- 빌드 출력 디렉터리: `apps/web/dist`
- 환경 변수: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (2절), 빌드 도구 버전 `NODE_VERSION=22`, `PNPM_VERSION=12.25.1`. Pages 기본값은 Node 18·pnpm 10이라 반드시 넣는다. `PNPM_VERSION`은 `package.json`의 `packageManager`와 맞춘다.
- Supabase Auth URL 설정: Site URL은 Pages 주소, Redirect URLs에 `<Pages 주소>/**`.
- 스테이징 배포 뒤 확인: 주소창에 `/invite/<토큰>`, `/login`, `/no-membership`을 직접 열고 새로고침했을 때 모두 `index.html`(앱 화면)이 돌아오는지 본다. 404가 나오면 배포를 운영으로 넘기지 말고 SPA 대체 경로 설정을 추가한 뒤 다시 확인한다.

## 8. Edge Function 배포

- 대상: `supabase/functions/sign-quote`(견적안 현장 서명). 배포 명령은 사용자 승인 뒤에만 실행한다: `pnpm exec supabase functions deploy sign-quote --project-ref <ref>`.
- `supabase/config.toml`의 `[functions.sign-quote] verify_jwt = false`는 의도된 설정이다. 게이트웨이의 JWT 검사 대신 함수가 `auth.getClaims`로 직접 확인한다. 실패 응답은 `{ code }` 하나이며 내부 내용을 싣지 않는다.
- 로컬 확인: `pnpm exec supabase functions serve sign-quote` 뒤 `pnpm test:edge`(환경 변수는 `supabase status -o env`에서 셸로만 넘긴다).
- 시험 데이터 정리: `pnpm test:edge`는 업체·사장·상담·견적안·서명본을 로컬 DB에 남긴다. 서명본과 감사 기록은 삭제 금지 트리거(`before update or delete`)가 있고 업체 행은 감사 기록이 참조하므로 시험이 지울 수 없다. 그래서 `pnpm test:edge` 뒤에는 `pnpm db:reset`을 한 뒤에 `pnpm db:test`를 돌린다. CI는 별도 DB를 쓰므로 이 순서가 필요 없다.
- `EDGE_REQUIRED=1`을 주면 환경 변수가 없을 때 건너뛰지 않고 실패한다(CI가 이 값을 쓴다).
- 번들: `../../../packages/` 상대 import도 Docker 번들에 함께 들어간다(2026-12-09 배포에서 확인, script size 1.5 MB).
- 일정 알림 `push-schedule`도 같은 방식으로 배포한다. 비밀 값은 함수에만 둔다: `FCM_SERVICE_ACCOUNT`(Firebase 서비스 계정 JSON)와 `PUSH_CRON_SECRET`(아래). `FCM_SERVICE_ACCOUNT`가 없으면 아무것도 보내지 않고 대기열에 남긴다.
- 남은 알림은 DB의 예약 작업(pg_cron `push-schedule`, 5분마다)이 함수를 불러 보낸다. 아래 둘을 모두 정하기 전에는 앱이 부를 때만 보낸다. 값은 저장소·로그에 쓰지 않는다.
  1. 긴 무작위 값을 하나 만들어 함수 비밀 값 `PUSH_CRON_SECRET`으로 넣는다(대시보드 Edge Functions → Secrets).
  2. 대시보드 Vault에 두 비밀을 넣는다: `push_schedule_url` = `https://<ref>.supabase.co/functions/v1/push-schedule`, `push_cron_secret` = 1과 같은 값.
  3. 확인: `select status, return_message, start_time from cron.job_run_details order by start_time desc limit 5`, 함수 응답은 `select status_code, error_msg from net._http_response order by created desc limit 5`.
- `0054`는 예전 앱·함수와 호환되지 않는다. DB → `push-schedule`·`sign-quote` → 웹·앱을 이어서 배포하고, 기기는 새 앱을 설치한다. 예전 앱은 원가 권한이 있는 계정에서 견적을 열지 못한다(`quote_costs.custom` 열이 없다). DB만 바꾼 사이에는 알림이 나가지 않는다.
- 알림 받는 기기: `0054`가 예전 등록을 지우므로 새 앱을 켜야 다시 등록된다. 로그아웃하거나 세션이 끝난 기기에는 보내지 않는다. 알림 문구에는 일정 내용(종류·날짜·시각)을 싣지 않는다.
- 서명은 직원 기기에서만 받는다. `sign-quote`는 `approval_*` 요청을 거절한다(400). 예전에 보낸 승인 링크는 열리지 않고, 승인 대기로 남은 견적은 견적 화면에서 초안으로 되돌린다. 함수와 웹을 함께 배포한다.

배포 기록:

| 날짜 | 대상 | 함수 | 확인 |
|---|---|---|---|
| 2026-12-09 | 스테이징 `munora` | `sign-quote` (`main` b34df9a) | 인증 없는 POST → 401 `{"code":"unauthorized"}`, 가짜 토큰 → 401, OPTIONS → 204와 CORS 머리글. 로그인한 사용자의 서명(200)은 p2a-4 화면에서 확인 예정 |
| 2026-12-11 | 스테이징 `munora` | `sign-quote` (`feat/p2a4b-sign` 8396c54, PR #9로 `main` 832b97a에 병합) | 인증 없는 POST → 401 `{"code":"unauthorized"}`, 가짜 토큰 → 401, OPTIONS → 204와 CORS 머리글. 2026-12-14 Pages 미리보기에서 로그인한 사용자의 실기기 서명 성공(사용자 확인) |
| 2026-12-14 | 스테이징 `munora` | `sign-quote` (`feat/p2b-online-approval` f09c108, PR #11 병합 전. 0021 반영 뒤) | 인증 없는 POST → 401 `{"code":"unauthorized"}`, 가짜 토큰 → 401, OPTIONS → 204와 CORS 머리글, 가짜 링크 토큰 `approval_view` → 200 `{"state":"not_found"}`. 링크 만들기·승인 흐름은 미리보기 화면에서 확인 예정 |
| 2026-12-23 | 스테이징 `munora` | `sign-quote` (`feat/p3a-schedule` eeaa293, PR #17 병합 전. 0024 반영 뒤) | 버전 4. 인증 없는 POST → 401 `{"code":"unauthorized"}`. 로그인한 사용자의 서명은 확인하지 않음 |
| 2026-12-29 | 스테이징 `munora` | `sign-quote` (`feat/approval-evidence`, PR #42 병합 전. 0034 반영 뒤) | 인증 없는 POST → 401 `{"code":"unauthorized"}`, 가짜 링크 토큰 `approval_view` → 200 `{"state":"not_found"}`, OPTIONS → 204. 실제 승인에서 IP가 남는지는 확인하지 않음 |
| 2026-12-29 | 스테이징 `munora` | `sign-quote` (PR #49 병합 `2b5a6cc`, 0036·0037 반영 뒤) | 버전 6. 인증 없는 POST → 401, OPTIONS → 204. 로그인한 사용자의 서명·승인은 확인하지 않음 |
| 2027-01-01 | 스테이징 `munora` | `sign-quote` (PR #54 병합 전 `0b02bea`, 0042~0046 반영 뒤. 온라인 승인 제거) | 버전 7. 인증 없는 POST → 401. 로그인한 사용자의 서명은 staging에서 아직 확인하지 않음 |
| 2027-01-01 | 스테이징 `munora` | `sign-quote` (PR #58 병합 전 `17ff44a`, 0048·0049 반영 뒤. 견적서 새 배치, 이전 배치도 받음) | 버전 8. 인증 없는 POST → 401 `{"code":"unauthorized"}`, OPTIONS → 204. 로그인한 사용자의 서명은 이 버전에서 확인하지 않음 |

## 9. E2E 시험 (로컬 실행 절차)

시험 파일은 `e2e/quote-sign.e2e.ts`(로그인부터 서명본까지), `e2e/photos.e2e.ts`(현장 사진: 올리기·메모·지우기·상담 종료·다른 업체 접근, 10절), `e2e/preview.e2e.ts`(3D 문 미리보기: 문 모양 → 열기/닫기 → 열림 방향 저장 → 고객 보기 → 서명본, 여닫이 작은문·90°/180° 방식, 11절), `e2e/settlement.e2e.ts`(월 정산: 알림 → 마감 → 원장·완료 취소 잠금 → CSV → 마감 취소, 상담 역할 차단, 15절) 등이다. 웹은 시험이 돌 때마다 `vite build` 후 `vite preview`로 `127.0.0.1:5173`에 띄운다. 기존 서버는 재사용하지 않는다. 5173이 쓰이면 실패한다.

1. 로컬 스택을 띄운다(이미 떠 있으면 생략): `pnpm db:start`, `pnpm db:reset`
2. Edge 함수를 별도 터미널에서 띄워 둔다: `pnpm exec supabase functions serve sign-quote`
3. 같은 셸에서 `supabase status -o env`의 값을 아래 이름의 환경 변수로 넘긴다(값은 출력하지 않는다)
   - `E2E_SUPABASE_URL` ← `API_URL`
   - `E2E_PUBLISHABLE_KEY` ← `PUBLISHABLE_KEY`
   - `E2E_SECRET_KEY` ← `SECRET_KEY`
4. `pnpm test:e2e`

- 세 변수 중 하나라도 비었거나 `E2E_SUPABASE_URL`의 호스트가 `127.0.0.1`·`localhost`가 아니면 건너뛰지 않고 실패한다.
- 서버 키는 시험 준비(사용자·업체 생성)에서만 쓴다. 브라우저, 파일, 로그, trace에 넘기지 않는다.
- 로컬에는 설치된 Google Chrome을 쓴다(`channel: 'chrome'`). Playwright 브라우저를 따로 내려받지 않는다. CI만 `playwright install chromium`을 한다.
- 실행 뒤 시험 데이터(업체·상담·견적·서명본)가 로컬 DB에 남는다. 서명본은 삭제할 수 없으므로 `pnpm test:e2e`나 `pnpm test:edge`를 돌린 뒤에는 `pnpm db:reset`을 하고 나서 `pnpm db:test`를 돌린다.
- 실패 산출물은 `playwright-report/`, `test-results/`에 생기며 git 무시 대상이다.

## 10. 현장 사진 저장소 (Storage)

- 마이그레이션 `0022_consult_photos.sql`이 저장소 버킷 `consult-photos`(비공개, 파일당 5MB, `image/jpeg`만)와 저장소 정책(읽기·넣기·지우기)을 만든다. 고치기 정책은 없다.
- 경로는 `{업체}/{상담}/{사진}.jpg`(큰 그림)와 `{사진}.thumb.jpg`(작은 그림)다. 상담 폴더에는 파일 400개 미만일 때만 넣는다(사진 100장 상한의 여유).
- 넣기는 상담이 종료되지 않았을 때만 된다. 행 없는 파일은 상담 쓰기 권한자나 올린 본인이 지운다. 행이 있는 사진의 파일은 누구도 지울 수 없고, 행을 먼저 지운 뒤 파일을 지운다.
- 로컬 확인: `pnpm db:reset` 뒤 `pnpm db:test`(`supabase/tests/database/22_consult_photos.sql`), `pnpm test:e2e`의 `photos.e2e.ts`.
- 반영 순서: **마이그레이션 0022 → 화면 병합**. 각각 사용자 승인을 받은 뒤에 한다. 0022 없이 화면이 나가면 사진 올리기가 실패한다.
- 스테이징 반영 뒤 확인(대시보드에서 읽기만): 저장소에 `consult-photos` 버킷이 있고 비공개인지, 정책이 읽기·넣기·지우기 세 개인지 본다. 파일 내용이나 사진 주소는 기록하지 않는다.
- 2026-12-15: 사용자가 PR 미리보기에서 확인한 뒤 PR #12를 병합(`e5d730e`). 운영 웹(`munora-eei.pages.dev`)이 사진 화면 코드를 제공하는 것을 확인.

## 11. 3D 문 미리보기 (문 합성은 2026-12-31에 없앰)

- 견적 화면 위와 '고객 보기' 위에 3D 문을 three.js(WebGL)로 그린다(`apps/web/src/components/quote/Door3D.vue`, 그리기는 `lib/doorScene.ts`, 2027-01-01부터). 모양은 상품의 문 모양(`products.template_key`)과 옵션의 `look`이 정한다. 문 모양이 없는 상품은 그리지 않으므로 업체가 가격 설정에서 골라야 한다. three.js는 미리보기가 처음 보일 때 따로 받고, WebGL을 못 쓰는 기기에는 안내만 보인다.
- 문 모양은 3연동·원슬라이딩·여닫이·정대칭 양개·비대칭 양개다. `look`의 `design`은 업체 도면 번호(`lib/doorDesign.ts`의 82종)이고, 간살·부품 옵션은 그 도면 위에 겹쳐 그린다. 색·유리 무늬는 견본 사진을 흉내 낸 값이라 실물과 다를 수 있다.
- 열림 방향은 견적 입력의 문마다 `openSide`(`left`·`right`, 보는 쪽 기준)로 저장하고 견적서에 적는다. 시공 일정 카드에는 나오지 않는다.
- **개수 입력과 새 모양(2027-01-01):** 옵션 그룹 단위 `per_count`(개수 입력)는 견적 입력의 문마다 `counts`(옵션 id → 1~999, 없으면 1)를 판매가와 원가에 곱한다. `0044`가 이 단위와 3D 새 모양 값(유리, 부분 간살, 부품)을 허용하고, `0043`의 보호를 `counts`가 있는 견적에도 넓힌다. 그래서 아래 순서의 `0043`은 `0043`·`0044`를 함께 뜻하고, `0044`가 없으면 가격표 화면에서 개수 입력을 고를 수 없다. 업체의 실제 판매가·원가는 저장소에 넣지 않는다(공개 저장소).
- **`per_count` 가격표를 게시한 뒤에는 되돌리지 않고 고쳐서 다시 배포한다.** 예전 웹과 예전 `sign-quote`는 `per_count`가 있는 가격표를 읽지 못하고, `0044`의 단위 제약을 예전 것으로 되돌리면 이미 만든 그룹이 제약을 어긴다. 게시한 가격표 버전은 견적에 고정되므로 그 견적은 새 코드로만 열린다.
- **반영 순서는 17절만 따른다**(`0043`은 `0042`~`0046`과 함께 반영한다). 예전 `sign-quote`는 `openSide`가 있는 견적을 `invalid_input`으로 거절해 서명이 실패한다.
- **예전 화면은 `openSide`를 모른다.** `0043`이 그 화면의 저장을 막는다: 새 화면은 견적 입력을 쓸 때 `x-munora-quote: 2` 헤더를 보내고, 헤더 없는 API 요청이 열림 방향이 있는 견적의 입력을 바꾸면 `conflict`로 거절한다. 예전 화면에는 '다른 사람이 먼저 고쳤습니다'로 보이고 서명도 거절된다. **배포 뒤에는 웹 화면을 새로고침하고 설치한 앱을 새 APK로 바꾼다.** 방향이 없는 견적은 예전 화면에서도 저장된다. 권한 장치가 아니라 호환 장치다.
- **배포 직후 확인:** 배포한 웹에서 견적 하나를 고쳐 저장되는지 본다(새 헤더가 CORS를 통과하는지. 로컬에서만 확인했다).
- **웹을 예전 버전으로 되돌려도 `0043` 트리거는 지우지 않는다.** 되돌린 동안 열림 방향이 있는 견적은 고칠 수 없다(지우면 예전 화면이 방향을 지운다). 고쳐야 하면 새 웹을 다시 배포한다.
- **기기에 남은 예전 초안:** 새 화면은 초안에 `writer: 2`를 적는다. 표시 없는 초안은 `x-munora-quote: 1`로 올려, 서버 견적에 열림 방향이 있으면 거절되고 충돌로 보인다. '내 것으로 덮어쓰기'를 고르면 초안 값으로 저장되며 방향이 빠진다.
- 방향이 없는 견적(고르지 않았거나 덮어써서 빠진 것)은 방향 문구 없이 서명된다.
- `0043`은 표 모양을 바꾸지 않고, `0044`는 `option_groups`의 단위 제약만 넓힌다. 아래 0023의 `composite_catalog`는 3D 미리보기가 계속 쓴다. `consult_composites` 표와 저장된 합성 값은 지우지 않았고 화면만 없앴다.

- **실측 치수 추가금(2027-01-01, `0045`):** 상품의 가로·세로 기본 치수를 넘은 만큼 100mm 단위로 올려 추가금을 붙인다. 기본 치수는 가격 설정 → 상품에서 넣고 `적용`해야 견적에 반영되며, 비어 있으면 붙지 않는다. `0045`는 `products` 열 6개와 가격 문서 함수를 더한다. 반영 순서는 17절을 따른다. 기본 치수를 넣은 가격표를 적용하면 옛 웹·앱의 현장 서명은 문서 지문이 달라 거절된다.

### 0023 기록

- 마이그레이션 `0023_consult_composites.sql`이 합성 표 `consult_composites`, 조회 함수 `composite_catalog`(이름과 모양만 돌려준다)를 만든다. 표 정책과 트리거는 0022 사진 표와 같은 방식이다.
- **반영 순서: 마이그레이션 0023을 대상 DB에 먼저 반영한 뒤 웹 변경을 병합한다.** 웹이 먼저 나가면 편집 화면이 `composite_catalog`를 부를 때 함수가 없어 화면이 실패한다.
- Edge Function 배포는 없다. `sign-quote`는 이 변경에서 바뀌지 않는다.
- 반영 명령과 확인은 3절과 같다(드라이런 → 사용자 승인 → `supabase db push --remote`). 반영 뒤 기록은 3절 표에 추가한다.
- 2026-12-18: 0023을 스테이징에 반영한 뒤(3절 표) PR #14를 병합(`78faac5`). 웹은 Cloudflare Pages가 `main`에서 자동 배포한다.
- 알려진 결정 대기: `composite_catalog()`는 보안 정의자 함수라 숨김 상품·옵션의 이름과 모양을 가격 권한 없는 활성 구성원에게도 돌려준다(가격·원가는 없음). 설계(스펙 5.2절)대로 두었다. 숨김 항목을 가격 권한자에게만 주려면 함수를 고치는 새 마이그레이션이 필요하고, 숨김 상품이 든 기존 견적의 문은 권한 없는 사람에게 그려지지 않게 된다.

## 12. 일정과 시공 완료 (마이그레이션 0024·0025)

- `0024_consult_done.sql`은 상담 상태 `done`과 시공 완료일 `done_on`을 더하고, 완료된 상담의 견적안·원가를 잠근다. `0025_schedules.sql`은 일정 표(`private` 스키마)와 보안 정의자 함수(`schedule_*`)를 만든다.
- **반영 순서: 0024·0025를 대상 DB에 반영 → `sign-quote` 배포 → 웹 변경 병합.** 웹이 `done_on` 열을 읽으므로, 0024 없이 나가면 상담 목록이 실패한다. Pages 브랜치 미리보기도 같은 DB를 쓴다.
- 2026-12-23: 위 순서로 반영하고(3절·8절 표) PR #17을 병합(`ae31d8a`). 병합 후 CI `web`·`db`·`edge`(E2E 19건, `schedule.e2e.ts` 포함)와 Cloudflare Pages가 성공했고 `/schedule`이 200. 운영 주소의 로그인 뒤 화면은 확인하지 않았다.

## 13. 대시보드 (마이그레이션 0026)

- `0026_dashboard.sql`은 보안 정의자 함수 `dashboard_todo`·`dashboard_sales`를 만든다. 표와 데이터는 바꾸지 않는다.
- **반영 순서: 0026을 대상 DB에 반영 → 웹 변경 병합.** 웹이 먼저 나가면 홈의 할 일과 매출을 불러오지 못한다. Pages 브랜치 미리보기도 같은 DB를 쓴다. Edge Function 배포는 없다.
- 2026-12-23: 0026을 반영하고(3절 표), 사용자가 PR 미리보기에서 확인한 뒤 PR #19를 병합(`ba2cb1b`). Cloudflare Pages 배포가 성공했고 운영 주소가 200이며 배포된 홈 화면 코드에 대시보드가 들어 있다. 이어서 로그인한 운영 홈 화면을 열어 대시보드가 오류 없이 뜨는 것을 확인했다(상담이 없는 업체라 빈 상태와 일·월·연 전환만, 휴대폰 폭은 제외). 병합 후 CI `web`·`db`·`edge`(E2E 20건, `dashboard.e2e.ts` 포함)가 성공했다. `edge`는 첫 실행이 "sign-quote 통합 시험" 단계에서 멈춰 취소 후 다시 실행했고, 재실행에서 `quote-sign`·`schedule` E2E 2건이 "서명 받기" 버튼 대기 시간을 넘겨 재시도 뒤 통과했다.

## 14. 거래처 원장 (마이그레이션 0027)

- `0027_ledger.sql`은 `private.vendors`·`private.ledger_entries` 표와 함수 `vendor_list`·`vendor_save`·`ledger_list`·`ledger_add`·`ledger_void`를 만든다. 기존 표와 데이터는 바꾸지 않는다.
- 모두 `finance` 권한이 필요하다(사장·관리자는 기본, 그 밖의 사람은 개별 권한). 중지 업체는 읽기만 된다.
- **반영 순서: 0027을 대상 DB에 반영 → 웹 변경 병합.** 웹이 먼저 나가면 거래처 화면을 불러오지 못한다. Pages 브랜치 미리보기도 같은 DB를 쓴다. Edge Function 배포는 없다.
- 거래처 원장의 금액은 부가세를 포함해 실제로 주고받는 원이다. 대시보드 매출(공급가)과 더하지 않는다.
- 2026-12-23: 0027을 반영하고(3절 표) PR #21을 병합(`f80808d`). 병합 후 CI `web`·`db`·`edge`(E2E 21건, `ledger.e2e.ts` 포함)와 Cloudflare Pages가 성공했다. E2E 2건(`offline`·`quote-sign`)은 "서명 받기" 버튼 대기 시간을 넘겨 재시도 뒤 통과했다. 운영 주소에 로그인한 상태로 홈의 "거래처" 메뉴와 빈 거래처 목록을 읽기만으로 확인했고, 원장 화면은 거래처가 없어 운영에서 확인하지 않았다. 배포 직후 첫 접속에서 `ConsultPage` 코드 미리 받기가 한 번 실패했다(콘솔 오류). 이후 그 파일은 200이고 새 오류는 없었으며 원인은 확인하지 않았다.

## 15. 월 정산 마감 (마이그레이션 0028)

- `0028_settlement.sql`은 `private.month_closes` 표, 함수 `settlement_get`·`settlement_close`·`settlement_reopen`·`settlement_due`, `public.consults`의 트리거 `consults_month_guard`를 만들고 `ledger_add`·`ledger_void`·`ledger_list`를 바꾼다. 기존 데이터는 바꾸지 않는다.
- 조회·마감은 `finance` 권한, 마감 취소는 사장만. 중지 업체는 읽기만 된다.
- 마감한 달에는 그 달 날짜의 원장 추가·취소, 시공 완료·완료 취소, 완료 상담 삭제를 서버가 거절한다(`month_closed`). 고치려면 사장이 마감을 취소한다.
- **반영 순서: 0028을 대상 DB에 반영 → 웹 변경 병합.** 웹이 먼저 나가면 정산 화면과 원장 화면의 마감 표시가 동작하지 않는다. 반영 직후에는 마감한 달이 없어 기존 동작은 그대로다. Pages 브랜치 미리보기도 같은 DB를 쓴다. Edge Function 배포는 없다.
- 알려진 한계: 마감하기 전에 직원을 구성원에서 삭제하면 상담 담당 지정과 시공 일정의 담당 기록이 지워져, 그 사람의 건은 그 달 정산에 "담당 없음"으로 남는다(합계와 건수는 맞다). 달을 마감한 뒤에 삭제하면 마감에 저장된 이름이 그대로 보인다. 이름을 남기려면 완료 시점에 담당을 따로 저장하는 새 마이그레이션이 필요하다.
- 2026-12-23: 0028을 반영하고(3절 표) PR #24를 병합(`a1be9a1`). 병합 후 CI `web`·`db`·`edge`(E2E 22건, `settlement.e2e.ts` 포함)와 Cloudflare Pages가 성공했다. 운영 주소에 로그인한 상태로 홈의 "정산" 메뉴와 `/settlement`(2026년 11월, 마감 안 됨, 콘솔 오류 없음)를 읽기만으로 확인했다. 운영에는 그 달 기록이 없어 모두 0원이라, 금액 집계·마감·원장의 "마감" 표시는 운영에서 확인하지 않았다.

## 16. 안드로이드 앱 (Capacitor)

- 프로젝트는 `apps/web/android`다. 웹과 같은 코드를 앱 안에 담으며 Pages 배포에는 영향이 없다.
- 필요한 것: Node 24 이상(Capacitor CLI), JDK 21, Android SDK 37. SDK 위치는 git에 넣지 않는 `apps/web/android/local.properties`의 `sdk.dir`이나 `ANDROID_HOME`으로 준다.
- 빌드: 원격 `VITE_SUPABASE_URL`·`VITE_SUPABASE_ANON_KEY`를 셸이나 루트 `.env.android`로 넘긴 뒤(`.env.local`의 로컬 주소면 빌드가 실패한다) `pnpm -F @munora/web build:android`, 이어서 `apps/web/android`에서 `./gradlew assembleDebug`. 결과는 `app/build/outputs/apk/debug/app-debug.apk`.
- 초대 링크의 주소는 루트 `.env.android`의 `VITE_PUBLIC_WEB_URL`이다.
- 앱은 웹 화면을 안에 담으므로 웹을 배포해도 갱신되지 않는다. 앱을 다시 빌드해 설치해야 한다. **DB·Edge Function을 바꿀 때는 이미 설치된 옛 앱이 계속 동작하는지 확인한다.**
- CSP는 `public/_headers`의 값을 앱 빌드의 `index.html`에 넣는다. 인쇄는 `PrintPlugin.java`, 공유·CSV 내보내기는 `src/lib/platform.ts`가 맡는다.
- 지금 만드는 것은 시험용(debug) APK다. Play 스토어 등록은 하지 않았다.
- 배포 빌드: `apps/web/android/keystore.properties`에 `storeFile`(`apps/web/android` 기준 경로)·`storePassword`·`keyAlias`·`keyPassword`를 적고 `./gradlew bundleRelease`. 키 파일과 이 파일은 git에 넣지 않고 따로 보관한다(잃으면 업데이트를 못 올린다). 올릴 때마다 `app/build.gradle`의 `versionCode`를 1 올린다.

## 17. 전수 검토 수정 (마이그레이션 0042)

- `0042_cold_review.sql`은 서명·승인 함수와 구성원 제거(링크 취소)의 잠금 순서, 스냅샷 크기 상한, 승인 대기 견적안의 직접 쓰기 거절, 함수 `option_group_set_unit`·`quote_input_update`·`quote_costs_save`, 옵션 금액 저장의 단위 확인(`option_is_percent`), 파일이 없거나 오래된 사진 행 거절, 파기 중에 들어온 AS 저장의 대기, ZIP 저장 직전 확인 함수 `case_download_allowed`를 더한다. 기존 데이터는 바꾸지 않는다.
- **반영 순서(2027-01-01, 이 순서만 따른다):** (1) 드라이런에 `0042`~`0046`만 있는지 확인 (2) DB 반영 (3) `sign-quote` 배포 (4) 웹 병합(Pages 자동 배포) (5) 설치한 앱을 새 APK로 교체. `0001`~`0038`·`0040`·`0041`은 스테이징에 이미 반영돼 있다(`0039`는 반영한 적이 없다). `0043`~`0045`는 11절, `0046`은 승인 링크 재발급 중단이다.
  - (2)부터 옛 앱은 승인 링크를 다시 만들 수 없다. (3)부터 보낸 승인 링크는 열리지 않고, 승인 대기로 남은 견적은 새 화면에서 초안으로 되돌린다.
  - (3)부터 (5) 전까지 옛 웹 탭·옛 앱의 현장 서명은 실패한다.
  - 배포 뒤 확인: 예전 승인 링크가 열리지 않는지, 승인 대기 견적이 초안으로 되돌아가는지 본다.
  - 문 모양·실측 추가금은 반영 뒤 가격 설정에서 `적용`해야 견적에 쓰인다. 그 전에 게시한 가격표의 견적은 미리보기만 지금 카탈로그를 따른다. 서명본에는 문 그림을 넣지 않고(서명 화면에 안내) 여닫이 방식은 고를 수 없다.
- **호환이 깨진다:** `sign-quote`의 현장 서명은 고객이 본 미리보기 문서의 지문(`docHash`)과 견적 날짜(`quoteDate`)를 반드시 받는다. 새로고침하지 않은 웹 탭과 다시 빌드하지 않은 앱은 현장 서명이 `invalid_input`으로 실패한다.
- **배포 전에 정한다:** 설치된 앱을 업데이트시킬 방법, 사용자에게 새로고침·업데이트를 알릴 방법, 반영 시각. 스토어에 올린 앱이면 `versionCode`를 올려 낸다. 앱을 바로 바꿀 수 없으면 반영을 미룬다.
- `packages/pricing`의 `renderQuoteDoc`을 바꾸면 화면과 `sign-quote`를 함께 반영한다. 문서가 한 글자라도 다르면 현장 서명이 `conflict`가 된다.
- 새 웹은 옛 `sign-quote`와도 맞지 않는다. 위 순서를 지키고, 현장 서명이 없는 시간에 바꾼다.
- 옛 앱의 다른 영향: 올리다가 23시간 넘게 멈춰 있던 사진은 `photo_file_stale`로 계속 실패한다(지우고 다시 고른다).
- **옛 앱·옛 웹 탭과 새 화면을 함께 쓰는 동안의 원가:** 옛 화면은 원가를 견적안 버전 확인 없이 직접 쓴다(0042 전에도 같다). 옛 화면의 원가 저장이 늦게 도착하면, 그 사이 새 화면에서 바꾼 직접 입력 줄(개수가 같을 때)에 옛 원가가 오류 없이 붙을 수 있다. 두 저장이 겹치면 DB가 교착을 감지해 한쪽이 실패할 수도 있다.
- **옛 화면의 옵션 금액:** 옛 화면은 단위를 확인하지 않고 저장한다(0042 전에도 같다). 다른 화면에서 옵션 그룹을 비율로 바꾼 뒤 옛 화면에서 원 단위로 입력한 값이 저장되면 %로 해석된다.
- **전환 절차:** (1) 현장 서명, 원가·옵션 금액 수정과 옵션 그룹 단위 변경을 멈추라고 알리고, 이미 보낸 저장이 서버에서 끝나도록 몇 분 기다린다(새로고침은 보낸 요청을 취소하지 않는다). (2) 위 순서로 반영한다. (3) 열려 있는 웹 탭을 모두 새로고침하고 앱을 업데이트한다. (4) 업데이트를 마친 기기에서만 현장 서명, 원가·옵션 금액 수정, 옵션 그룹 단위 변경을 다시 시작한다. 이 절차는 옛 앱·탭이 남지 않았음을 보장하지 않는다. 보장하려면 옛 원가 직접 쓰기를 서버에서 막아야 한다(막으면 옛 앱의 원가 저장이 실패한다). 2026-12-30 결정: 서버에서 막지 않고 이 절차로 전환하며, 쓰는 기기를 모두 업데이트한 것을 확인한 뒤 재개한다. 운영 전환 전이라 대상은 스테이징을 쓰는 기기다.
- 사진 파일 파기(`pnpm purge --apply`)와 백업 복원은 동시에 실행하지 않는다. 파기는 관리자 키로 지워 사진 잠금을 거치지 않는다.
- `VITE_PUBLIC_WEB_URL`은 고객망에서 열리는 공개 오리진(https, 경로 없음)으로 둔다. 빌드는 사내 DNS 이름을 가려내지 못하므로, 배포 뒤 휴대전화 통신망에서 초대 링크를 열어 확인한다.
