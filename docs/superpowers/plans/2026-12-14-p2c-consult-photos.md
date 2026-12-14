# p2c 현장 사진 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 상담에 현장 사진을 올려(이어 올리기) 날짜별로 메모 하나와 함께 보고, 완전 삭제할 수 있게 한다.

**Architecture:** 브라우저가 사진을 줄여 비공개 Storage 버킷에 직접 올리고, 표 2개(`consult_photos`, `consult_photo_notes`)와 `storage.objects`의 RLS가 상담 권한을 검사한다. 올리기 대기열은 Pinia store에 두어 화면을 옮겨도 이어진다. Edge Function은 바꾸지 않는다.

**Tech Stack:** Supabase(Postgres 17 RLS, Storage, pgTAP, CLI 3.5.0), Vue 3.5 + Pinia + TypeScript, `tus-js-client`, vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-14-p2c-consult-photos-design.md`

## Global Constraints

- 새 의존성은 `tus-js-client` 하나(`apps/web`).
- 버킷 `consult-photos`: 비공개, 파일당 5242880바이트, `image/jpeg`만, 덮어쓰기(update 정책) 없음.
- 파일 경로: `{tenant_id}/{consult_id}/{id}.jpg`, 작은 그림 `{id}.thumb.jpg`. 행에 경로를 저장하지 않는다.
- 사진: 긴 변 2000px JPEG + 400px 작은 그림. 상담 1건에 100장. 날짜 메모 1~500자.
- TUS: 조각 6MB(`6 * 1024 * 1024`) 고정. 서명 주소 3600초.
- 삭제한 상담의 사진은 표·저장소 어디서도 읽히지 않는다(정책에 `deleted_at is null`을 직접 적는다).
- 서버 키는 화면·파일·CI·Pages에 두지 않는다. 고객 문서·승인 링크에는 사진을 넣지 않는다.
- 화면은 375·768·1024에서 가로 넘침 없음, 누르는 곳 44px 이상. `v-html` 금지.
- 원격(푸시·PR·병합·배포·스테이징 DB)은 매번 사용자 승인 뒤에만. 원격에 `--include-seed`를 쓰지 않는다.

## Review Focus

- 사진 30장을 한꺼번에 고른다 → 화면이 멈추거나 죽지 않고 하나씩 줄여 올린다(작업 5).
- HEIC·PDF·깨진 파일을 고른다 → 그 파일만 "올릴 수 없는 형식"이고 나머지는 올라간다(작업 3·5).
- 올리는 중에 다른 사람이 상담을 종료한다 → 사진이 안 생기고, 올린 파일을 지우고, 다시 시도를 권하지 않는다(작업 4).
- 화면을 1시간 넘게 열어 둔다 → 깨진 그림 대신 주소를 다시 받아 보인다(작업 6·7).
- 메모를 적다가 다른 화면으로 가거나 새로고침한다 → 확인을 받는다(작업 6·7).

---

### Task 1: Storage 켜기와 이어 올리기 실측

**Files:**
- Modify: `supabase/config.toml`(`[storage] enabled = true`, 첫 줄 설명 주석), `apps/web/package.json`(`tus-js-client`), `docs/superpowers/specs/2026-12-14-p2c-consult-photos-design.md` §5.3

**Interfaces:**
- Produces: 설계 §5.3에 적힌 실측 결과(이어받기, "이미 있음" 응답, 필요한 머리글). 작업 4는 "이미 있는 파일" 판정에 여기 적힌 상태 코드를 쓴다.

- [ ] **Step 1:** `[storage] enabled = true`로 바꾸고 `pnpm exec supabase stop`, `pnpm db:start`, `pnpm db:reset`. `pnpm db:test`가 PASS인지 확인한다(기존 시험이 Storage 켜기에 영향받지 않아야 한다).
- [ ] **Step 2:** `pnpm -F @munora/web add tus-js-client`.
- [ ] **Step 3:** 저장소 밖 scratch 폴더의 일회용 Node 스크립트로 로컬 스택에 임시 비공개 버킷을 만들어 잰다(로컬 서버 키는 셸 변수로만 넘긴다).
  - 1MB 파일을 TUS로 올리다 300KB쯤 보낸 뒤 끊고 `HEAD <upload url>`의 `Upload-Offset`을 읽는다. 0보다 큰가?
  - 요청은 앱이 쓸 주소(`<API_URL>/storage/v1/upload/resumable`)로 로그인 사용자 토큰을 써서 보내고, 꼭 필요한 머리글(`authorization`만인지 `apikey`도인지)을 적는다. 작업 4의 TUS 설정 시험은 정확히 그 머리글을 단언한다.
  - 같은 `objectName`을 덮어쓰기 없이 다시 올린다. 어느 요청(생성 `POST` / 마지막 `PATCH`)이 어떤 상태 코드로 거부되는가?
- [ ] **Step 4:** 두 결과를 설계 §5.3에 사실대로 적고 임시 버킷과 스크립트를 지운다.
- [ ] **Step 5:** Commit: `chore: 로컬 Storage 켜기, tus-js-client 추가, 이어 올리기 실측 기록`

---

### Task 2: DB — 표, 정책, 버킷

**Files:**
- Create: `supabase/migrations/0022_consult_photos.sql`, `supabase/tests/database/22_consult_photos.sql`
- Modify: `supabase/seed/10_isolation_fixtures.sql`(`consult_photos`, `consult_photo_notes` 행. `consult_photos`의 `prepare_sql`은 `select tests.make_consult(%1$L)`, 메모는 `select tests.make_photo_consult(%1$L)`), `supabase/seed/00_test_helpers.sql`(`tests.make_photo_consult(p_tenant uuid) returns uuid`: 상담과 사진 한 장을 만들고 상담 id를 돌려준다)

**Interfaces:**
- Consumes: `private.consult_access(p_user, p_tenant, p_created_by, p_assignee, p_write)`, `private.current_tenant()`, `tests.make_user / as_user / as_service / make_consult`
- Produces:
  - `public.consult_photos(tenant_id, id uuid, consult_id uuid, day date, width int, height int, created_by uuid, created_at timestamptz)` PK `(tenant_id, id)`. authenticated: `select`, `insert(id, consult_id, width, height)`, `delete`.
  - `public.consult_photo_notes(tenant_id, consult_id, day date, memo text, updated_by uuid, updated_at timestamptz, version int not null default 1)` PK `(tenant_id, consult_id, day)`. authenticated: `select`, `insert(consult_id, day, memo)`, `update(memo)`, `delete`.
  - 오류 메시지: `consult_closed`, `photo_limit`, 사진 없는 날짜의 메모는 `conflict`.
  - 버킷 `consult-photos`와 `storage.objects`의 select·insert·delete 정책. 정책이 부르는 `private.photo_object_access(p_name text, p_write boolean) returns boolean`와 `private.photo_object_deletable(p_name text, p_owner text) returns boolean`(둘 다 security definer, authenticated에 execute).

- [ ] **Step 1: 실패하는 pgTAP을 쓴다.** 시험 데이터는 `21_quote_approvals.sql` 0절과 같은 방식(업체 2곳, owner·c1·c2·viewer(`view_all`)). 상담 X는 c1의 열린 상담.

```sql
-- 넣기: 작성자는 되고, day는 업체 시간대의 오늘, 값 위조 불가
select tests.as_user(current_setting('t.c1')::uuid);
select lives_ok($$insert into public.consult_photos (id, consult_id, width, height) values (current_setting('t.p1')::uuid, current_setting('t.x')::uuid, 2000, 1500)$$);
select is((select day from public.consult_photos where id = current_setting('t.p1')::uuid), (now() at time zone 'Asia/Seoul')::date);
select throws_ok($$insert into public.consult_photos (consult_id, width, height, day) values (current_setting('t.x')::uuid, 1, 1, '2000-01-01')$$, '42501');
-- 볼 수 없는 사람: c2(남의 상담), 타사 사장은 0행이고 넣기는 거부
select tests.as_user(current_setting('t.c2')::uuid);
select is((select count(*) from public.consult_photos), 0::bigint);
select throws_ok($$insert into public.consult_photos (consult_id, width, height) values (current_setting('t.x')::uuid, 1, 1)$$, '42501');
-- viewer는 읽기만
select tests.as_user(current_setting('t.viewer')::uuid);
select is((select count(*) from public.consult_photos), 1::bigint);
select ok(private.photo_object_access(current_setting('t.path'), false));
select ok(not private.photo_object_access(current_setting('t.path'), true));
```

같은 파일에서 다음을 각각 한 단언 이상으로 확인한다.
  - 100장까지 되고 101번째는 `throws_ok(..., 'P0001', 'photo_limit')`.
  - 종료 상담: 사진 넣기·지우기와 메모 쓰기가 `consult_closed`, 읽기는 된다. `photo_object_access(path, true)`는 거짓, `false`는 참.
  - 삭제(`deleted_at`) 상담: 사진·메모 0행, `photo_object_access`가 읽기·쓰기 모두 거짓.
  - 중지 업체: 쓰기 거부, 읽기는 된다. 서명(`signed`) 상담: 넣기가 된다.
  - `photo_object_access`가 거짓인 경로: 다른 업체 tenant 접두사, 다른 상담 id, `.png`, `../` 포함, 접두사가 모자란 이름(오류 없이 거짓).
  - `storage.objects`: c1이 규칙에 맞는 이름을 `insert`할 수 있고, c2·타사는 `42501`. c2는 그 객체가 0행. `consult-photos`에 update 정책이 없다(`pg_policies`).
  - `photo_object_deletable`: 쓰기 가능한 사람은 참. 종료 상담에서 **올린 본인 + 그 사진의 행이 없음**이면 참, 행이 있으면 거짓, 남이 올린 파일이면 거짓. 올린 사람이 상담을 못 보게 된 뒤에도 행이 있으면 거짓.
  - 버킷이 `public = false`, `file_size_limit = 5242880`, `allowed_mime_types = {image/jpeg}`.
  - 메모: 사진 있는 날짜에 넣기 성공, 없는 날짜는 `conflict`, 501자는 `23514`, 고치면 `version`이 1 오르고 `updated_at`·`updated_by`가 DB 값으로 바뀐다. 그 날짜의 마지막 사진을 지우면 메모 0행, 한 장이 남으면 메모가 남는다.

- [ ] **Step 2:** `pnpm db:reset; pnpm db:test` → `22_consult_photos.sql`이 "relation does not exist"로 FAIL.
- [ ] **Step 3: `0022_consult_photos.sql`을 구현한다.**
  - 읽기·쓰기 정책은 "같은 업체, 상담이 있고 `deleted_at is null`, `consult_access`"를 본다(`consults_select`를 거치지 않으므로 직접 적는다). 상태(`closed`)는 표 정책에 넣지 않는다(넣으면 지우기가 조용히 0행이 된다). `insert`는 `created_by = auth.uid()`.
  - `tenant_id` 기본값 `private.current_tenant()`, `id` 기본값 `gen_random_uuid()`, `created_by` 기본값 `auth.uid()`.
  - 트리거 함수는 `security definer`, `set search_path = ''`. 쓰기 권한이 없는 호출에는 상태·장수를 알리지 않고 RLS가 `42501`을 내게 둔다. `day`는 호출자와 상관없이 정한다(시험 데이터는 `auth.uid()`가 없다).
  - `consult_closed`·100장·`day` 결정은 `before insert` 트리거, 종료 상담의 지우기·메모 변경도 트리거로 `consult_closed`(0020 `quotes_consult_open`처럼 쓰기 권한이 있는 호출에만 상태를 알려 준다). 100장 세기와 마지막 사진의 메모 삭제(`after delete`)는 상담 행을 `for no key update`로 잠근 뒤 한다.
  - 저장소 정책은 트리거를 거치지 않으므로 `photo_object_access(name, true)`가 `status <> 'closed'`까지 본다. 저장소 지우기 정책은 `photo_object_deletable(name, owner_id)`를 쓴다(직접 SQL 삭제는 Storage가 막으므로 함수로 시험한다). 이름은 정규식으로 먼저 확인한 뒤에만 `uuid`로 바꾼다.
  - 메모의 `version`·`updated_at`은 0014의 `private.bump_version()`을 그대로 쓴다.
  - 파일 첫머리에 0021처럼 목적 주석.
- [ ] **Step 4:** `pnpm db:reset; pnpm db:test` → 전체 PASS(격리 시험 포함).
- [ ] **Step 5:** Commit: `feat(db): 현장 사진 표·저장소 정책 (0022)`

---

### Task 3: 사진 줄이기

**Files:**
- Create: `apps/web/src/lib/photoImage.ts`, `apps/web/src/lib/photoImage.test.ts`

**Interfaces:**
- Produces:
  - `fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number }`
  - `class UnsupportedImageError extends Error`
  - `prepareImage(file: Blob): Promise<{ full: Blob; thumb: Blob; width: number; height: number }>`

- [ ] **Step 1: 실패하는 시험**

```ts
it('긴 변을 맞추고 비율을 지킨다', () => {
  expect(fitWithin(4000, 3000, 2000)).toEqual({ width: 2000, height: 1500 })
  expect(fitWithin(3000, 4000, 400)).toEqual({ width: 300, height: 400 })
})
it('작은 그림은 키우지 않는다', () => expect(fitWithin(800, 600, 2000)).toEqual({ width: 800, height: 600 }))
it('아주 긴 그림도 짧은 변이 1 이상', () => expect(fitWithin(10000, 1, 2000)).toEqual({ width: 2000, height: 1 }))
it('읽을 수 없는 파일은 UnsupportedImageError', async () => {
  vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('decode')))
  await expect(prepareImage(new Blob(['x']))).rejects.toBeInstanceOf(UnsupportedImageError)
})
```

- [ ] **Step 2:** `pnpm exec vitest run apps/web/src/lib/photoImage.test.ts` → FAIL(모듈 없음).
- [ ] **Step 3:** 구현. `createImageBitmap(file, { imageOrientation: 'from-image' })`, 캔버스에 그려 `image/jpeg` 0.8로 두 번 내보낸다(EXIF가 빠진다). 끝나면 `bitmap.close()`.
- [ ] **Step 4:** 같은 명령 → PASS.
- [ ] **Step 5:** Commit: `feat(web): 현장 사진 줄이기`

---

### Task 4: 저장소·DB 호출

**Files:**
- Create: `apps/web/src/lib/photos.ts`, `apps/web/src/lib/photos.test.ts`
- Modify: `apps/web/src/messages.ts`(`ERROR_MESSAGES.photo_limit = '상담 1건에 사진은 100장까지입니다.'`, `ERROR_MESSAGES.unsupported_image = '올릴 수 없는 형식입니다.'`)

**Interfaces:**
- Consumes: `supabase`(`lib/supabase`), Task 2의 표·버킷(올린 본인은 행 없는 파일을 지울 수 있다), Task 1의 "이미 있는 파일" 상태 코드
- Produces:

```ts
export const BUCKET = 'consult-photos'
export interface Photo { id: string; day: string; width: number; height: number; createdBy: string; createdAt: string }
export interface DayNote { day: string; memo: string; version: number }
export interface DayGroup { day: string; note: DayNote | null; photos: Photo[] }
export class PhotoError extends Error { code: string; retryable: boolean }
export interface UploadArgs { tenantId: string; consultId: string; id: string; full: Blob; thumb: Blob; width: number; height: number; onProgress: (percent: number) => void }
export interface UploadHandle { start(): Promise<void>; abort(): Promise<void> }  // start를 다시 부르면 이어 올린다
export function photoPath(tenantId: string, consultId: string, id: string, thumb?: boolean): string
export function createPhotoUpload(args: UploadArgs): UploadHandle
export function groupByDay(photos: Photo[], notes: DayNote[]): DayGroup[]   // 날짜는 최신 먼저, 날짜 안은 올린 순
export function listPhotos(consultId: string): Promise<{ photos: Photo[]; notes: DayNote[] }>
export function deletePhoto(tenantId: string, consultId: string, id: string): Promise<void>  // 행 → 파일 2개
export function saveDayNote(consultId: string, day: string, memo: string, prev: DayNote | null): Promise<'ok' | 'conflict'>
export function signedUrls(paths: string[]): Promise<Map<string, string>>    // 3600초
```

- [ ] **Step 1: 실패하는 시험.** `lib/approval.test.ts`처럼 `supabase`를, 그리고 `tus-js-client`를 `vi.mock`한다.

| 시험 | 단언 |
|---|---|
| 경로 | `photoPath('t','c','p') === 't/c/p.jpg'`, 작은 그림 `'t/c/p.thumb.jpg'` |
| 올리기 순서 | 큰 그림(TUS) → 작은 그림 → 행 `insert({ id, consult_id, width, height })` |
| TUS 설정 | `chunkSize 6291456`, `uploadDataDuringCreation true`, `storeFingerprintForResuming false`, metadata `bucketName`·`objectName`·`contentType 'image/jpeg'`, 요청 직전에 현재 세션 토큰을 `authorization`에 넣는다, Task 1에서 적은 머리글을 보낸다, `x-upsert`를 보내지 않는다 |
| 다시 시작 | 큰 그림이 실패한 뒤 `start()`를 다시 부르면 **같은** TUS 객체의 `start`를 부른다 |
| 이미 있음 | 파일이 이미 있다는 응답과 행의 `23505`는 성공 |
| 종료된 상담 | 행 넣기가 `consult_closed` → `storage.remove([두 경로])`, `PhotoError` code `consult_closed`, `retryable false` |
| 장수 초과·권한 | `photo_limit`, `42501` → 파일 제거, `retryable false` |
| 저장소 거부 | 파일 올리기가 403(정책 거부) → code `forbidden`, `retryable false`, 먼저 올라간 파일은 제거 |
| 연결 끊김 | 코드 없는 오류 → code `network`, `retryable true`, 파일을 지우지 않는다 |
| 지우기 | 행 `delete`가 먼저, 0행이면 `PhotoError('forbidden')`이고 파일을 지우지 않는다. 파일 제거 실패는 무시 |
| 메모 | `prev null` + 글 → insert, `prev` 있음 → `.eq('version', prev.version)` update, 빈 글 → 같은 조건의 delete. 0행, `23505`, 메시지 `conflict` → `'conflict'` |
| 묶기 | 날짜 내림차순, 날짜 안 `createdAt` 오름차순, 메모가 맞는 날짜에 붙는다 |

- [ ] **Step 2:** `pnpm exec vitest run apps/web/src/lib/photos.test.ts` → FAIL.
- [ ] **Step 3:** 구현. TUS endpoint `${VITE_SUPABASE_URL}/storage/v1/upload/resumable`, `retryDelays [0, 3000, 5000, 10000, 20000]`.
- [ ] **Step 4:** 같은 명령 → PASS. `pnpm typecheck` PASS.
- [ ] **Step 5:** Commit: `feat(web): 현장 사진 올리기·읽기·지우기`

---

### Task 5: 올리기 대기열

**Files:**
- Create: `apps/web/src/stores/photoUploads.ts`, `apps/web/src/stores/photoUploads.test.ts`

**Interfaces:**
- Consumes: `prepareImage`, `createPhotoUpload`, `PhotoError`, `useSession`
- Produces: `usePhotoUploads()` —

```ts
interface UploadItem { id: string; consultId: string; status: 'waiting' | 'preparing' | 'uploading' | 'failed'; progress: number; error: string; retryable: boolean }
items: UploadItem[]
add(consultId: string, files: File[]): void     // id는 crypto.randomUUID()
retry(id: string): void
cancel(id: string): Promise<void>
done: Record<string /*consultId*/, number>      // 한 장 끝날 때마다 +1 (화면이 다시 읽는 신호)
```

- [ ] **Step 1: 실패하는 시험**(`lib/photoImage`와 `lib/photos`를 mock)
  - 30개를 넣어도 `prepareImage`는 동시에 1개, 올리기는 동시에 2개를 넘지 않는다.
  - 성공하면 항목이 빠지고 `done[consultId]`가 1 는다.
  - `UnsupportedImageError`인 항목만 `failed`·`retryable false`이고 다음 항목은 계속된다.
  - `retryable` 실패는 `retry`와 `window`의 `online` 이벤트에서 **같은 handle**의 `start()`를 다시 부른다. `retryable false`는 `online`에 다시 시작하지 않는다.
  - `cancel`은 `abort()`를 부르고 항목을 지운다.
  - 로그인 사용자나 업체가 바뀌면(로그아웃 포함) 전부 `abort`하고 비운다. 그 뒤 끝난 이전 작업은 목록을 되살리지 않는다.
  - 항목이 있으면 `beforeunload`에서 `preventDefault`, 없으면 안 한다.
- [ ] **Step 2:** `pnpm exec vitest run apps/web/src/stores/photoUploads.test.ts` → FAIL.
- [ ] **Step 3:** 구현. 업체 id는 `session.membership`의 것을 `add` 때 붙잡는다.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit: `feat(web): 현장 사진 올리기 대기열`

---

### Task 6: 상담 상세의 사진 영역

**Files:**
- Create: `apps/web/src/components/consult/PhotoSection.vue`, `apps/web/src/components/consult/PhotoViewer.vue`
- Modify: `apps/web/src/pages/ConsultPage.vue`(견적안 section 아래), `apps/web/src/messages.ts`(`UI.photos`)

**스킬(먼저 불러온다):** `frontend-design`, `ecc:make-interfaces-feel-better`, `emil-design-eng`, `web-design-guidelines`, `ui-ux-pro-max:ui-ux-pro-max`, `ecc:accessibility`(`web-accessibility` 대체), `vue-best-practices`. 기존 화면의 모양을 따르고 새 디자인 체계를 만들지 않는다.

**Interfaces:**
- Consumes: Task 4·5 전부, `consultAbility`
- Produces: `<PhotoSection :key="current.id" :consult-id="current.id" :can-write="ability.write && current.status !== 'closed'" />`, `defineExpose({ dirty })`

- [ ] **Step 1:** `PhotoSection`: 제목 "사진", `사진 촬영`(`<input type="file" accept="image/*" capture="environment">`)과 `사진 선택`(`multiple`). 버튼은 `canWrite`일 때만. 날짜 묶음마다 `2026.12.14` 제목, 메모(보기 / `메모 쓰기`·`고치기` → textarea `maxlength="500"` + 저장·취소), 썸네일 격자. 올리는 중 항목은 오늘 묶음에 진행률, 실패는 `다시 시도`(`retryable`)·`취소`. `done[consultId]`가 바뀌면 다시 읽는다. 사진이 없으면 "아직 사진이 없습니다.".
- [ ] **Step 2:** 메모 저장이 `'conflict'`면 "다른 사람이 먼저 고쳤습니다. 최신 메모를 확인해 주세요."를 보이고 다시 읽되 **적던 글은 남긴다**. `dirty`는 적던 글이 저장본과 다를 때 참이고, `ConsultPage`의 `confirmLeave`와 `beforeunload`가 함께 본다.
- [ ] **Step 3:** `PhotoViewer`: 네이티브 `<dialog>`(`showModal`), 큰 그림, 올린 사람(`useConsults().members`의 이름, 없으면 `UI.consults.unknownMember`)·시각, 이전·다음, 닫기, `canWrite`면 지우기. 확인 문구 "이 사진을 완전히 지울까요? 되돌릴 수 없습니다.", 그날의 마지막 사진이고 메모가 있으면 " 이 날짜의 메모도 함께 지워집니다."를 덧붙인다. 닫으면 연 썸네일로 포커스가 돌아간다.
- [ ] **Step 4:** 서명 주소는 목록을 읽을 때 `signedUrls`로 한 번에 받는다. `<img>`의 `error`가 나면 주소를 다시 받는다(사진마다 한 번, 반복하지 않는다). 썸네일은 `.thumb.jpg`, 큰 그림은 크게 볼 때만 받는다. `img`에는 `width`·`height`와 "2026.12.14 현장 사진 1" 꼴의 `alt`.
- [ ] **Step 5:** `pnpm verify` → PASS, `pnpm build` → PASS.
- [ ] **Step 6:** Commit: `feat(web): 상담 상세에 현장 사진`

---

### Task 7: E2E, 화면 확인, 문서

**Files:**
- Create: `e2e/photos.e2e.ts`
- Modify: `docs/environments.md`(로컬 Storage, 배포 순서 "0022 반영 → 화면 병합, 각각 승인", 호스티드 프로젝트의 Storage 사용 확인), `docs/superpowers/plans/2026-12-03-saas-roadmap.md`

**스킬(먼저 불러온다):** `webapp-testing`.

**Interfaces:**
- Consumes: `prepareOwner()`(`e2e/support/api.ts`), Task 6 화면의 접근 가능한 이름

- [ ] **Step 1: E2E를 쓴다.** 그림은 시험 안에서 만든 작은 PNG `Buffer`를 `setInputFiles`로 넣는다.
  1. 로그인 → 상담 만들기 → 2장 선택 → 썸네일 2개, 오늘 날짜 제목.
  2. 메모 저장 → 새로고침 뒤에도 보인다. 적다가 다른 화면 링크를 누르면 확인 창이 뜬다(취소하면 남는다).
  3. 그림 주소를 한 번 `route`로 400 응답시키면 주소를 다시 받아 보인다.
  4. `context.setOffline(true)`에서 1장 선택 → 실패 또는 올리는 중 → `setOffline(false)` → 누르지 않고 완료된다.
  5. 다른 업체 사장(`prepareOwner()` 한 번 더)의 토큰: `consult_photos` 조회가 `[]`, `GET /storage/v1/object/consult-photos/{경로}`가 400대.
  6. 1장 지우기 → 목록에서 사라짐, 같은 경로 조회가 400대. 마지막 장을 지우면 메모도 사라진다.
  7. 상담 종료 → 올리기·메모·지우기 버튼이 없고 사진은 보인다.
  8. 실제 Storage로 남은 파일 정리: 사장 토큰으로 행 없이 파일 2개를 올리고 → RPC로 상담을 종료 → Storage API `remove`(`select`·`delete` 정책이 모두 필요) → 두 파일 조회가 400대. 행이 있는 사진의 `remove`는 파일이 남는다. 이어 올리기 주소로도 한 장 올려 같은 방식으로 지워 `owner_id`가 채워지는지 확인한다.
- [ ] **Step 2:** 로컬 `E2E_*` 셸 변수로 `pnpm test:e2e` → 4개 파일 모두 PASS. 실패하면 원인을 고친다. 끝나면 `pnpm db:reset; pnpm db:test` PASS.
- [ ] **Step 3:** 375·768·1024에서 사진 영역과 크게 보기를 확인한다: 가로 넘침 0, 44px 미만 누름 영역 0, 스크린샷 확인.
- [ ] **Step 4:** 문서 갱신.
- [ ] **Step 5:** Commit: `test(e2e): 현장 사진 흐름, 문서`

---

## 끝난 뒤

전체 브랜치 코드 검토(ecc) → `claude-security` 변경분 스캔(Bash가 안 되면 새 세션에서) → 지적 수정 → `pnpm verify`·`pnpm build`·`pnpm db:test`·`pnpm test:edge`·`pnpm test:e2e` → 푸시·PR은 사용자 승인 뒤. 배포는 0022 반영 → 병합 순서이고 각각 승인받는다.
