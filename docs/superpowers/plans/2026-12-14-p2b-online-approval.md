# p2b 고객 온라인 승인 링크 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 상담자가 보낸 링크에서 고객이 로그인 없이 견적을 승인하거나 수정을 요청하고, 승인하면 현장 서명과 같은 서명본이 남는다.

**Architecture:** 마이그레이션 `0021`이 `quote_approvals` 표와 상태 전이 함수를 더하고 견적안 잠금을 `draft`가 아닌 상태 전부로 넓힌다. 익명 요청은 기존 Edge Function `sign-quote`에 `action`으로 받는다(계산 경로·배포 대상이 하나, `action` 없는 요청은 지금과 같다). 웹은 `/approve#<토큰>` 고객 화면 하나와 견적·상담 화면의 상태 표시를 더한다.

**Tech Stack:** Supabase Postgres 17 (RLS, pgTAP), Deno Edge Function, Vue 3.5 + Pinia + vue-router, vitest, Playwright. 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-14-p2b-online-approval-design.md`

## Global Constraints

- 작업 브랜치는 `feat/p2b-online-approval`(지금 브랜치 `docs/p2b-online-approval-design`에서 만든다).
- 원격은 건드리지 않는다: 푸시·PR·병합·배포·스테이징/운영 DB는 매번 사용자 승인 뒤에만.
- 서버 키는 파일·CI·Pages에 두지 않는다. 링크 토큰 원문은 저장하지도 로그에 남기지도 않는다(DB에는 SHA-256만).
- `0001`~`0020` 마이그레이션은 고치지 않는다. 바꿀 함수는 `0021`에서 `create or replace`한다.
- `action` 없는 `sign-quote` 요청의 동작과 응답은 바꾸지 않는다(기존 시험이 그대로 통과).
- 로그인 없는 응답에는 `state`·`docHtml`·`expiresAt`·오류 `code` 말고 아무것도 넣지 않는다.
- 유효기간: 1~90일, 기본 30. 수정 요청 메시지: 1~1,000자. 서명자 이름: 1~60자. 서명 PNG: 273,090자 이하.
- 화면 문구는 한국어로 `apps/web/src/messages.ts`에 둔다. `v-html` 금지.
- 확인 명령: `pnpm verify`, `pnpm build`, `pnpm db:reset` 뒤 `pnpm db:test`, `pnpm exec supabase functions serve sign-quote` 띄운 뒤 `pnpm test:edge`·`pnpm test:e2e`(환경 변수는 `docs/environments.md` 8절). `test:edge`·`test:e2e` 뒤에 `db:test`를 돌리려면 `db:reset`을 먼저 한다.
- 커밋 메시지 끝: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review Focus

1. 고객이 "승인하기"를 두 번 누르거나 응답이 끊긴 뒤 다시 보낸다 → 오류가 아니라 승인 완료로 보인다(Task 5).
2. 다른 탭에서 편집 중인 견적이 승인 대기가 된다 → 자동 저장이 거부되어 충돌 안내가 뜨고, 새로 불러오면 "승인 요청 중" 이유가 보이며 고객이 본 내용은 안 바뀐다(Task 1, Task 6).
3. 토큰이 없거나 잘리거나 뒤에 글자가 붙은 주소 → "없는 링크" 안내, 빈 화면·오류 화면이 아니다(Task 4, Task 5).
4. 기한 전에 열고 기한 뒤에 승인한다 → "승인 기간이 지났습니다"가 보이고 서명본이 생기지 않는다(Task 2, Task 5).
5. 링크를 보낸 뒤 상담의 고객 이름·주소를 고친다 → 고객 화면과 서명본은 링크를 만든 때의 내용 그대로다(Task 4).

---

## File Structure

| 파일 | 책임 |
|---|---|
| `supabase/migrations/0021_quote_approvals.sql` (새) | 표, 열 추가, 잠금 확장, 상태 전이·고객 응답 함수 |
| `supabase/tests/database/21_quote_approvals.sql` (새) | 위의 pgTAP |
| `packages/pricing/src/quote-doc.ts` | 서명 칸 하나의 모양, 저장된 문서에 끼워 넣기 |
| `supabase/functions/sign-quote/approval.ts` (새) | 승인 링크 네 동작 |
| `supabase/functions/sign-quote/{sign,request,index}.ts` | 계산 경로 공유, 요청 파싱, DB 연결 |
| `apps/web/src/lib/approval.ts` (새) | 서버 호출과 상태 판정 |
| `apps/web/src/pages/ApprovePage.vue` (새) | 로그인 없는 고객 화면 |
| `apps/web/src/components/quote/ApprovalPanel.vue` (새) | 견적 화면의 승인 상태·링크 보내기 |
| `e2e/approval.e2e.ts` (새) | 승인과 수정 요청 흐름 |

---

### Task 1: 승인 요청 표와 상담자 쪽 상태 전이

**Files:**
- Create: `supabase/migrations/0021_quote_approvals.sql`
- Test: `supabase/tests/database/21_quote_approvals.sql` (시드 방식은 `17_quote_signing.sql`의 0절을 따른다)

**Interfaces:**
- Consumes: `private.invite_token()`, `private.invite_hash(text)`(0004), `private.user_has_perm`, `private.consult_access`, `private.my_consult_access`(0014), `private.audit_as`(0017), `private.audit`.
- Produces:
  - 표 `public.quote_approvals(tenant_id, id, quote_id, token_hash, status, expires_at, created_by, created_at, responded_at, note, doc_html, snapshot, costs, supplier)`. `status in ('pending','approved','revision','void')`. `(tenant_id, quote_id)` → `quotes` `on delete cascade`. 부분 유일 인덱스: 견적안당 `pending` 1개. `snapshot`·`supplier` CHECK는 `quote_signatures`와 같고 `doc_html`은 `octet_length <= 768000`(서명 칸 여유).
  - `authenticated`의 select는 열 단위: `tenant_id, id, quote_id, status, expires_at, created_by, created_at, responded_at, note`. RLS는 견적안이 보일 때. 다른 권한은 어떤 API 역할에도 없다.
  - `public.tenant_profiles.approval_valid_days integer not null default 30`(1~90), `authenticated` insert·update 열 권한 추가.
  - `public.quote_approval_create(p_user uuid, p_quote_id uuid, p_quote_version integer, p_snapshot jsonb, p_costs jsonb, p_doc_html text, p_supplier jsonb) returns jsonb` `{"token","expiresAt"}` — `service_role`만. 확인 순서와 오류 코드는 `quote_sign_commit`의 1~7과 같다. 견적안 `sent`, 감사 `quote.approval_create`.
  - `public.quote_approval_cancel(p_quote_id uuid) returns void` — `authenticated`. `sent`·`revision_requested` → `draft`, `pending` 행은 `void`(`revision` 행은 그대로). 오류: `not_found`, `forbidden`(상담 쓰기 범위 밖·중지), `conflict`(그 밖의 상태).
  - `public.quote_approval_reissue(p_quote_id uuid) returns jsonb` `{"token","expiresAt"}` — `authenticated`, `sign` 권한 필요(토큰을 만들기 전에 확인). 토큰 해시만 바꾼다(문서·기한 유지). 오류: `not_found`, `forbidden`(쓰기 범위 밖·`sign` 없음·중지), `conflict`(`sent` 아님), `expired`.
  - 오류 코드 `quote_locked`: `draft`가 아닌 견적안의 `input`·`price_list_version_id` 변경, `sent` 견적안 삭제. 서명본의 `quote_signed`는 지금 그대로.
  - `private.quote_costs_guard()`도 `create or replace`: `signed`는 `quote_signed`, 그 밖의 `draft` 아님은 `quote_locked`(지금은 전부 `quote_signed`라 승인 대기 중 원가만 고치면 "서명된 견적" 문구가 뜬다).

- [ ] **Step 1: 실패하는 pgTAP 작성** — 확인 항목(문구는 자유):
  - `anon`·`authenticated`는 `quote_approval_create`를 실행 못 하고 `service_role`만 한다. `authenticated`는 `token_hash`·`costs`·`doc_html` 열 select 권한이 없고(`has_column_privilege` false) 표 insert·update·delete 권한이 없다.
  - `sign` 없는 구성원의 create → `throws_ok … 'forbidden'`; 버전 불일치·서명된 견적안 → `conflict`; 종료 상담 → `consult_closed`; 다른 업체 사용자 → `not_found`.
  - create 뒤: 견적안 `sent`, `pending` 1행, 반환 토큰의 SHA-256 = `token_hash`, `expires_at - now()`가 업체 설정값(7로 바꿔 확인)과 일치.
  - `sent`: `input` 변경 → `quote_locked`, 가격표 버전 변경 → `quote_locked`, delete → `quote_locked`, `quote_costs` 변경 → `quote_locked`.
  - cancel 뒤 `draft` + 행 `void`; 같은 견적안 create를 다시 하면 성공(`pending` 1개).
  - reissue: 새 토큰, 옛 해시 없음, `expires_at` 그대로; `expires_at`을 과거로 만든 뒤 reissue → `expired`, cancel은 성공.
  - `draft`·`revision_requested` 견적안 삭제 시 승인 행도 지워진다. `tenant_profiles.approval_valid_days`에 0·91 → CHECK 위반.
- [ ] **Step 2:** `pnpm db:reset; pnpm db:test` → `21_quote_approvals.sql` 실패(표가 없다).
- [ ] **Step 3:** `0021`에 위 Produces를 구현한다. 상태를 바꾸는 함수는 **견적안 행을 먼저 `for update`로** 잠근 뒤 승인 행을 잠근다. `private.quotes_signed_lock()`을 `create or replace`해 잠금을 넓힌다(상태 열만 바뀌는 update는 통과: 상태 열에는 API 쓰기 권한이 없어 함수만 바꾼다).
- [ ] **Step 4:** `pnpm db:reset; pnpm db:test` → 전부 PASS.
- [ ] **Step 5:** 커밋 `feat(db): 온라인 승인 요청 표와 견적 잠금`.

### Task 2: 고객 응답, 서명본 표시, 링크 자동 취소

**Files:**
- Modify: `supabase/migrations/0021_quote_approvals.sql`
- Test: `supabase/tests/database/21_quote_approvals.sql`

**Interfaces:**
- Produces(모두 `service_role`만):
  - `public.quote_approval_view(p_token text) returns jsonb` — `{"state"}` ∈ `pending | expired | approved | revision | void | unavailable | not_found`. `pending`일 때만 `docHtml`, `expiresAt`을 더한다. 업체 중지 → `unavailable`.
  - `public.quote_approval_approve(p_token text, p_signer_name text, p_signature_png text, p_doc_html text) returns void`
  - `public.quote_approval_revise(p_token text, p_note text) returns void`
  - 두 응답 함수의 오류: `not_found`(토큰 없음), `expired`, `conflict`(`pending` 아님, 견적안 `sent` 아님, 상담 종료·삭제), `forbidden`(업체 중지), `invalid_input`.
  - `public.quote_signatures.channel text not null default 'onsite' check (channel in ('onsite','online'))`.
  - `private.void_approvals(p_tenant uuid, p_consult uuid, p_except_quote uuid) returns void` — 그 상담의 `sent` 견적안(제외 1건 빼고)의 `pending` 행을 `void`, 견적안을 `draft`.

- [ ] **Step 1: 실패하는 pgTAP 추가**
  - 승인: 서명본 1행(`channel='online'`, `signed_by` = 링크 만든 사람, `snapshot`·`supplier` = 승인 행의 값), 서명 원가 1행, 견적안·상담 `signed`, `signed_quote_id` 설정, 승인 행 `approved`, 감사 `quote.sign`의 `detail->>'channel' = 'online'`.
  - 같은 토큰 두 번째 승인 → `conflict`. 만료 → `expired`이고 서명본 0행. 취소·교체한 옛 토큰 → `conflict` / `not_found`. 업체 중지 → view `unavailable`, approve `forbidden`.
  - 만든 사람의 멤버십을 지워도 승인 성공.
  - 수정 요청: 견적안 `revision_requested`, 행 `revision`, `note` 저장; 빈 문자열·1,001자 → `invalid_input`; 그 뒤 cancel → `draft`, 행은 `revision` 그대로.
  - 자동 취소: 같은 상담에 A·B 두 링크 → A 승인 뒤 B 행 `void`·B 견적안 `draft`; 현장 서명(`quote_sign_commit`)도 같다. 상담 `consult_close`·`consult_delete` 뒤 `sent` 견적안 없음(`draft`), 행 `void`; `revision_requested`는 그대로.
  - 불변식: 시험 끝에 `select is_empty($$ select 1 from public.quotes q where q.status = 'sent' and not exists (select 1 from public.quote_approvals a where a.quote_id = q.id and a.status = 'pending') $$)`.
  - 서명 확정된 상담의 재견적에 create·approve 성공, `signed_quote_id`가 새 견적안.
  - `channel` 추가 뒤에도 `quote_signatures` update·delete 거부, `anon`은 세 함수 실행 불가.
- [ ] **Step 2:** `pnpm db:reset; pnpm db:test` → 새 항목 실패.
- [ ] **Step 3:** 구현. 자동 취소는 `quote_signatures`의 `after insert` 트리거(현장·온라인 모두 지난다)와 `consult_close`·`consult_delete`의 `create or replace`(**상담 행을 바꾸기 전에** `void_approvals` 호출)로 건다. 승인은 견적안 → 상담 → 승인 행 순서로 잠근다. 교착(40P01)이 날 수 있는 두 경우(다른 견적안의 승인끼리, 그리고 상담 → 견적안 순서로 잠그는 `consult_close`·`consult_delete`와 승인)는 한쪽이 실패하고 불변식은 남는다는 주석을 남긴다.
- [ ] **Step 4:** `pnpm db:reset; pnpm db:test` → 전부 PASS.
- [ ] **Step 5:** 커밋 `feat(db): 고객 승인·수정 요청과 링크 자동 취소`.

### Task 3: 저장된 견적서에 서명 칸 넣기

**Files:**
- Modify: `packages/pricing/src/quote-doc.ts`, `packages/pricing/src/index.ts`(export가 필요하면)
- Test: `packages/pricing/src/quote-doc.test.ts`

**Interfaces:**
- Produces:
  - `export interface DocSignature { signerName: string; signedAt: string; imagePng: string; online?: boolean }` (`QuoteDocData.signature`의 타입)
  - `export function attachSignature(html: string, signature: DocSignature): string`
  - `online`이면 서명 줄이 `이름 · 일시 · 온라인 승인`.

- [ ] **Step 1: 실패하는 시험**
  - `attachSignature(renderQuoteDoc(data), sig)` === `renderQuoteDoc({ ...data, signature: sig })`
  - `online: true`면 `온라인 승인` 포함, 없으면 미포함. 이름 `<b>`는 이스케이프된다.
  - 이미 서명 칸이 있는 문서, `</body></html>`로 끝나지 않는 문자열, `data:image/png` 아닌 그림 → throw.
- [ ] **Step 2:** `pnpm exec vitest run packages/pricing` → FAIL(`attachSignature` 없음).
- [ ] **Step 3:** 서명 섹션을 함수 하나로 빼서 두 곳이 쓴다. 기존 골든 출력은 바뀌지 않는다.
- [ ] **Step 4:** 같은 명령 → PASS.
- [ ] **Step 5:** 커밋 `feat(pricing): 저장된 견적서에 서명 칸 끼워 넣기`.

### Task 4: Edge Function의 승인 링크 동작

**Files:**
- Create: `supabase/functions/sign-quote/approval.ts`, `approval.test.ts`
- Modify: `sign.ts`, `request.ts`, `index.ts`, `request.test.ts`, `sign.integration.test.ts`

**Interfaces:**
- Consumes: Task 1·2의 DB 함수, Task 3의 `attachSignature`.
- Produces (POST 본문 → 200 응답):
  - `{action:'approval_create', quoteId, version, total}` + 사용자 JWT → `{token, expiresAt}`
  - `{action:'approval_view', token}` → `{state, docHtml?, expiresAt?}`
  - `{action:'approval_approve', token, signerName, signaturePng, agreed:true}` → `{ok:true}`
  - `{action:'approval_revise', token, note}` → `{ok:true}`
  - 오류는 지금의 `{code}`(+`serverTotal`). 새 코드 `expired`(409, DB 오류 메시지 `expired`도 이 코드로 옮긴다). 모르는 `action`·`token` 형식(`^[A-Za-z0-9_-]{43}$`) 위반은 `invalid_input`.
  - `sign.ts`: `prepareQuote(deps, token, {quoteId, version, total})` — 지금 `run`의 권한 확인부터 합계 비교·`splitResult`까지를 그대로 옮긴 함수. 현장 서명과 링크 만들기가 함께 쓴다.
  - `SignDeps`에 `approvalCreate(args)`, `approvalView(token)`, `approvalApprove(args)`, `approvalRevise(token, note)`.

- [ ] **Step 1: 실패하는 단위 시험**(`approval.test.ts`, `sign.test.ts`의 가짜 deps 방식)
  - create: JWT 없음 401; `sign` 권한 없음 403; 합계 다름 409 `amount_mismatch`; 성공 시 `approvalCreate`가 받은 `docHtml`에 `class="sign"` 없음, `snapshot`에 `cost` 키 없음.
  - view/approve/revise: **Authorization 머리글 없이** 동작하고 `verifyToken`을 부르지 않는다.
  - approve: 빈 서명 PNG 400이고 DB를 부르지 않는다; `agreed` 없음 400; view가 `expired`면 409 `expired`, `approved`·`revision`·`void`면 409 `conflict`, `not_found`면 404, `unavailable`이면 403; 성공 시 `approvalApprove`의 `docHtml` = `attachSignature(view.docHtml, {…, online:true})`.
  - view 응답의 키는 `state`·`docHtml`·`expiresAt`뿐.
  - revise: 공백뿐인 메시지 400, 1,001자 400.
  - `token`이 없거나 42·44자, 허용 밖 글자면 400이고 DB를 부르지 않는다.
  - 본문 없음 + `Authorization` 없음 → 401, 깨진 JSON + `Authorization` 없음 → 401(지금 동작. CI의 준비 대기와 배포 확인이 이 401을 본다).
  - 40만 자 넘는 본문 400; `action` 없는 요청은 기존 경로(기존 `sign.test.ts` 무수정 통과).
- [ ] **Step 2:** `pnpm exec vitest run supabase/functions` → FAIL.
- [ ] **Step 3:** 구현. `signQuote`가 본문을 **한 번만** 읽어 문자열로 넘긴다. **JSON이 아니거나 `action`이 없으면 기존 경로**(토큰 확인이 본문 검사보다 먼저)다. `index.ts`는 새 deps를 서버 클라이언트 `rpc`로 연결하고 로그에는 코드만 남긴다.
- [ ] **Step 4: 통합 시험 추가**(`sign.integration.test.ts`)
  - create → 로그인 없이 view(`pending`, 고객 이름 포함, `원가` 미포함) → 상담 고객 이름을 바꾼다 → approve → 서명본 `doc_html`에 **옛 이름**과 `온라인 승인`, `channel='online'`, 견적안 `signed`.
  - create → revise → 견적안 `revision_requested`, 같은 토큰 approve 409.
- [ ] **Step 5:** `pnpm verify`; `db:reset` 후 함수 serve를 띄우고 `pnpm test:edge` → PASS.
- [ ] **Step 6:** 커밋 `feat(edge): 승인 링크 만들기·조회·승인·수정 요청`.

### Task 5: 고객 화면 `/approve`

**Files:**
- Create: `apps/web/src/lib/approval.ts`, `approval.test.ts`, `apps/web/src/pages/ApprovePage.vue`
- Modify: `router.ts`, `router.test.ts`, `messages.ts`, `lib/signing.ts`

**Interfaces:**
- Consumes: Task 4의 본문·응답, `SignaturePad`(`toPng()`, `change`), `DocFrame`, `kstStamp`.
- Produces(`lib/approval.ts`):
  - `type ApprovalState = 'pending'|'expired'|'approved'|'revision'|'void'|'unavailable'|'not_found'`
  - `viewApproval(token): Promise<{ state: ApprovalState; docHtml?: string; expiresAt?: string } | { state: 'error' }>`
  - `approveApproval(token, signerName, signaturePng): Promise<{ kind: 'done' } | { kind: 'state'; state: ApprovalState } | { kind: 'error'; code: SignError }>`
  - `reviseApproval(token, note)`: 같은 반환.
  - `createApproval({quoteId, version, total}): Promise<{ kind: 'created'; token: string; expiresAt: string } | { kind: 'amount'; serverTotal: number } | { kind: 'error'; code: SignError }>`
  - `cancelApproval(quoteId): Promise<void>`, `reissueApproval(quoteId): Promise<{ token: string; expiresAt: string }>`(RPC, 실패는 throw)
  - `interface ApprovalInfo { status: 'pending'|'approved'|'revision'|'void'; expiresAt: string; note: string | null }`, `readApproval(quoteId): Promise<ApprovalInfo | null>`(최신 1행)
  - `readToken(hash: string): string | null` — `#`을 뗀 값이 `^[A-Za-z0-9_-]{43}$`일 때만 돌려준다
  - `approvalPhase(quoteStatus: string, latest: ApprovalInfo | null, now: Date): 'sent' | 'expired' | 'revision' | null`
  - `lockReason(quoteStatus: string): string | null` — `sent` → `승인 요청 중이라 고칠 수 없습니다.`, `revision_requested` → `수정 요청이 왔습니다. 수정 시작을 누르면 고칠 수 있습니다.`, 그 밖 `null`; `smsHref(phone: string, text: string): string` → `sms:<숫자만>?&body=<encodeURIComponent>`
- `signing.ts`: `SignError`에 `'expired'`, 오류 해석 함수(`failure`)를 export. `ERROR_MESSAGES`에 `expired: '승인 기간이 지났습니다.'`, `quote_locked: '승인 요청 중인 견적은 고칠 수 없습니다.'`.

- [ ] **Step 1: 실패하는 시험**
  - `approvalPhase`: `sent`+기한 전 `pending` → `sent`; 기한 지남 → `expired`; `revision_requested` → `revision`; `draft` → `null`.
  - `readToken`: `''`, `'#'`, 42자, 44자, 뒤에 `)`가 붙은 값 → `null`; 43자 → 그 값.
  - `approvalLink`, `smsHref('010-1234-5678', '가 나')` = `sms:01012345678?&body=%EA%B0%80%20%EB%82%98`.
  - `approveApproval`: 응답이 `conflict`·네트워크 오류일 때 `approval_view`를 한 번 더 불러 `approved`면 `{kind:'done'}`; `expired`면 `{kind:'state', state:'expired'}`.
  - 라우터: 로그인 없이, 그리고 표시 이름 없는 직원으로도 `/approve#t`가 그대로 열린다.
- [ ] **Step 2:** `pnpm exec vitest run apps/web` → FAIL.
- [ ] **Step 3:** 라우터에 `{ path: '/approve', name: 'approve' }`를 더하고 `beforeEach` 맨 앞에서 `approve`는 `session.init()` 전에 통과시킨다. `ApprovePage.vue`:
  - 토큰은 `readToken(route.hash)`. `null`이면 요청 없이 `not_found`. `route.hash`가 바뀌면 다시 읽는다.
  - `pending`: 제목 `견적 승인`, `{기한}까지 승인할 수 있습니다.`, `DocFrame`, `서명자 이름`, `SignaturePad`, `위 견적 내용에 동의합니다.`, `승인하기`, `수정 요청`(누르면 `수정 요청 내용` 입력과 `수정 요청 보내기`). 보내는 동안 버튼은 꺼진다. 화면 폭 375부터, 터치 대상 44px 이상, 상태 문구는 `role="status"`/`alert`.
  - 상태별 한 문장만:
    - `not_found`: `없는 링크입니다. 담당자에게 새 링크를 요청해 주세요.`
    - `expired`: `이 견적서의 승인 기간이 지났습니다. 담당자에게 새 견적을 요청해 주세요.`
    - `void`: `취소된 링크입니다. 담당자에게 문의해 주세요.`
    - `approved`: `이미 승인이 완료된 견적서입니다. 감사합니다.`
    - `revision`: `수정 요청이 접수되었습니다. 담당자가 확인 후 새 견적서를 보내 드립니다.`
    - `unavailable`: `지금은 승인할 수 없습니다. 담당자에게 문의해 주세요.`
    - 방금 승인: `승인이 접수되었습니다. 감사합니다.`
    - `error`: `ERROR_MESSAGES`/오프라인 문구와 `다시 불러오기`
- [ ] **Step 4:** `pnpm verify; pnpm build` → PASS.
- [ ] **Step 5:** 커밋 `feat(web): 고객 온라인 승인 화면`.

### Task 6: 견적 화면의 승인 요청

**Files:**
- Create: `apps/web/src/components/quote/ApprovalPanel.vue`
- Modify: `pages/QuotePage.vue`, `components/quote/TotalBar.vue`, `messages.ts`
- Test: `apps/web/src/stores/quoteEditor.test.ts`

**Interfaces:**
- Consumes: Task 5의 `createApproval`, `cancelApproval`, `reissueApproval`, `readApproval`, `approvalPhase`, `approvalLink`, `smsHref`; `useQuoteEditor().flush()/load()`, `consult.customerPhone`.
- Produces: `TotalBar`의 새 emit `approve`(버튼 `승인 링크 만들기`, `서명 받기`와 같은 조건으로 켜지고 꺼진다).

- [ ] **Step 1: 시험 작성** — 상태가 바뀌면 `version`도 오르므로 다른 탭의 자동 저장은 0행 → 충돌이 된다. `quoteEditor.test.ts`: 저장이 0행이고 저장된 입력이 다르면 `conflict`, 다시 `load`한 견적이 `sent`면 `readonly`. `approval.test.ts`: `lockReason` 세 경우.
- [ ] **Step 2:** `pnpm exec vitest run apps/web` → PASS(지금 동작과 Task 5의 함수를 고정하는 시험). 실패하면 저장 처리를 고친다.
- [ ] **Step 3:** 구현.
  - 누르면 `flush()` → `createApproval`(합계는 화면 `view.total.total`) → `load()`. `amount`면 서명 화면과 같은 합계 변경 안내.
  - `ApprovalPanel`(고객 보기와 편집 화면 모두): `sent` → `승인 대기 · {기한}까지` + `링크 다시 보내기`(`session.membership.can.sign === true`일 때만 보인다. 확인: `새 링크를 만들면 이전 링크는 열리지 않습니다. 계속할까요?`) · `승인 요청 취소`(확인: `보낸 링크를 막고 견적을 초안으로 되돌립니다. 계속할까요?`). `expired` → `승인 기한이 지났습니다.` + `다시 수정`. `revision` → `고객 수정 요청` + 메시지 + `수정 시작`. 최신 행이 `revision`이면 초안이 된 뒤에도 메시지를 보인다.
  - 링크 상자(만든 직후·다시 보낸 직후만): 링크, `보내기`(`navigator.share`가 있을 때만) · `문자로 보내기`(연락처가 있으면 번호 채움) · `링크 복사`(성공 `복사했습니다.`), `이 링크는 지금만 볼 수 있습니다.` 토큰은 컴포넌트 메모리에만 두고 견적 id가 바뀌면 버린다.
  - 잠긴 이유는 `lockReason(status)`를 먼저 쓰고(`서명된 견적…` 문구는 `signed`에만), `서명 받기` 옆 이유에도 같은 문구를 쓴다.
- [ ] **Step 4:** `pnpm verify; pnpm build` → PASS. 로컬에서 375·768·1024 폭으로 만들기 → 다시 보내기 → 취소를 눌러 본다.
- [ ] **Step 5:** 커밋 `feat(web): 견적 화면 승인 요청`.

### Task 7: 상담 화면·서명본·업체 설정

**Files:**
- Modify: `stores/consults.ts`, `pages/ConsultPage.vue`, `pages/ConsultsPage.vue`, `lib/signing.ts`, `pages/SignedQuotePage.vue`, `stores/company.ts`, `pages/CompanyPage.vue`, `messages.ts`
- Test: `stores/consults.test.ts`, `stores/company.test.ts`, `lib/signing.test.ts`

**Interfaces:**
- Produces:
  - `QuoteRow`에 `phase: 'sent'|'expired'|'revision'|null`, `note: string | null`(최신 행이 `revision`일 때).
  - `quoteStatusLabel`: `sent` → `승인 대기`, 만료 → `만료`, `revision_requested` → `수정 요청`.
  - `useConsults().approvalBadges: Map<consultId, '승인 대기'|'만료'|'수정 요청'>`(우선순위 수정 요청 > 만료 > 승인 대기). `quotes`를 `status in ('sent','revision_requested')`로, `quote_approvals(status, expires_at, created_at)`를 함께 넣어(embed) 한 번 더 읽어 만든다(`// ponytail:` 첫 1,000행).
  - `SignedCopy.channel: 'onsite'|'online'`
  - `CompanyForm.approval_valid_days: number`(기본 30)

- [ ] **Step 1: 실패하는 시험** — 상태 문구 세 가지와 `note`; 배지 우선순위; `readSigned`가 `channel`을 돌려준다; 유효기간 0·91·1.5·빈 값은 저장하지 않고 `유효기간은 1~90일 사이의 숫자로 입력해 주세요.`, 14는 저장한다.
- [ ] **Step 2:** `pnpm exec vitest run apps/web` → FAIL.
- [ ] **Step 3:** 구현. 상담 화면 견적 목록에 상태와 수정 요청 메시지, 삭제 버튼은 `draft`·`revision_requested`에 보인다. 상담 목록은 표·카드 두 모양 모두 상태 옆에 배지. 서명본 화면은 `online`이면 `온라인 승인`. 업체 정보에 `승인 링크 유효기간(일)` 숫자 칸.
- [ ] **Step 4:** `pnpm verify; pnpm build` → PASS.
- [ ] **Step 5:** 커밋 `feat(web): 상담 목록·서명본·유효기간 설정에 온라인 승인 반영`.

### Task 8: E2E와 문서

**Files:**
- Create: `e2e/approval.e2e.ts`
- Modify: `e2e/support/api.ts`(필요한 도우미만), `docs/environments.md`, `docs/superpowers/plans/2026-12-03-saas-roadmap.md`

**Interfaces:**
- Consumes: `prepareOwner()`, 전체 화면.

- [ ] **Step 1: E2E 작성**
  - 승인: 로그인 → 상담 → 문 1개 견적 → `승인 링크 만들기` → 링크 글자를 읽는다 → **새 `browser.newContext()`**에서 열어 이름·서명·동의 → `승인하기` → `승인이 접수되었습니다.` → 직원 화면 서명본에 `온라인 승인`. 같은 링크를 다시 열면 `이미 승인이…`.
  - 수정 요청: 새 견적안 → 링크 → 새 context에서 `수정 요청` 전송 → 직원 상담 화면에 메시지 → `수정 시작` → 다시 링크를 만들 수 있다.
  - 고객 context의 요청은 `Authorization`이 없거나 공개 키 그대로다(supabase-js는 세션이 없으면 공개 키를 bearer로 보낸다. 사용자 JWT가 아니어야 한다). 화면에 `원가`가 없다.
- [ ] **Step 2:** `db:reset`, 함수 serve를 띄우고 `pnpm test:e2e` → PASS(두 파일).
- [ ] **Step 3:** `docs/environments.md`: 8절에 "`sign-quote`가 승인 링크도 처리한다. 반영 순서는 **마이그레이션 0021 → 함수 배포 → 화면 병합**, 각각 사용자 승인" 추가, 3절의 마이그레이션 목록 방식이 있으면 0021 추가. 로드맵의 p2b 상태 갱신.
- [ ] **Step 4:** `pnpm verify`, `pnpm build`, `pnpm db:reset; pnpm db:test` → PASS.
- [ ] **Step 5:** 커밋 `test(e2e): 온라인 승인 흐름, 문서`.

---

## 끝난 뒤

`ecc` 코드 리뷰와 `claude-security` 검사(로그인 없는 첫 경로라 생략하지 않는다) → 브라우저 375·768·1024 확인 → 사용자에게 푸시·PR 여부를 묻는다. 스테이징 반영은 별도 승인.
