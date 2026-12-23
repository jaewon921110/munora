# p3a 일정 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 상담에 실측·시공 일정을 잡고, 시공팀은 금액 없이 자기 일정을 보며, 시공 완료가 상담의 `done`·`done_on`으로 남는다.

**Architecture:** 일정 표는 직접 접근을 모두 닫고(RLS 정책 없음) security definer 함수로만 읽고 쓴다. 완료된 상담의 견적 잠금은 기존 트리거 함수 두 개에 `done`을 더해 서명·승인·재견적까지 한 곳에서 막는다. 화면은 순수 함수(`lib/schedule.ts`) + 스토어 + `/schedule` 페이지다.

**Tech Stack:** Supabase(Postgres 함수·pgTAP), Vue 3.5 + Pinia, vitest, Playwright. 새 의존성 없음(달력은 CSS grid).

**Spec:** `docs/superpowers/specs/2026-12-21-p3a-schedule-design.md`

## Global Constraints

- 시작 전에 PR 16이 `main`에 병합돼 있어야 한다. 그다음 `git merge origin/main`으로 이 브랜치에 가져온다. 병합이 안 됐으면 시작하지 않는다.
- 병합·푸시·스테이징 DB 반영·Edge Function 배포·원격 조회는 매번 승인받은 뒤에만. `--include-seed`를 원격에 쓰지 않는다.
- 로컬 DB: `docker desktop start` → `pnpm db:start *> $null`(키가 출력되므로 버린다) → `pnpm db:reset` → `pnpm db:test`. 끝나면 `pnpm exec supabase stop` 하고 Docker도 끈다. `supabase status`는 실행하지 않는다.
- 배정은 `consult_access`를 넓히지 않는다. 일정 함수는 금액·원가·상담 메모를 어떤 역할에도 돌려주지 않는다.
- 날짜는 `date`, 시간은 `time`(없을 수 있음). timestamp로 저장하지 않는다. "오늘"은 서버에서는 업체 `timezone` 기준이다.
- DB 오류는 `raise exception '<코드>'`(P0001). 새 코드: `consult_done`, `schedule_locked`, `not_signed`, `future_date`.
- 화면 문구는 `apps/web/src/messages.ts`에만 둔다. lint는 `!`와 `run<void>`를 금지한다.
- 커밋 메시지 끝: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`

## Review Focus

1. 완료된 상담의 오프라인 초안이 뒤늦게 올라온다 → 조용히 재시도하지 않고 "막힘"으로 남아 버릴 수 있다. (Task 4)
2. 완료할 때 고객 승인 링크가 대기 중이다 → 링크가 무효가 되고, 고객이 눌러도 금액이 바뀌지 않는다. (Task 3)
3. 두 사람이 같은 일정을 동시에 고치거나 완료한다 → 뒤 사람은 `conflict`, 완료는 한 번. (Task 3)
4. 배정된 구성원을 업체에서 지운다 → 배정만 사라지고 일정과 목록은 그대로다. (Task 2)
5. 같은 날 시간 있는 일정과 없는 일정, 달력의 앞뒤 달 칸 → 시간순, "시간 미정"은 뒤. (Task 5)

## File Structure

| 파일 | 책임 |
|---|---|
| `supabase/migrations/0024_consult_done.sql` | `done` 상태, `done_on`, 견적 잠금, 재개 |
| `supabase/migrations/0025_schedules.sql` | 일정 표와 함수 전부 |
| `supabase/tests/database/24_consult_done.sql`, `25_schedules.sql`, `26_schedule_done.sql` | pgTAP |
| `supabase/functions/sign-quote/sign.ts` | `consult_done` 코드 |
| `apps/web/src/lib/schedule.ts` (+test) | 날짜 묶기·달력·표시 문구(순수) |
| `apps/web/src/stores/schedules.ts` (+test) | RPC 호출과 상태 |
| `apps/web/src/pages/SchedulePage.vue` | 목록·달력·필터 |
| `apps/web/src/components/schedule/ScheduleCard.vue`, `ScheduleForm.vue` | 일정 한 건, 만들기·고치기 |
| `ConsultPage.vue`, `ConsultsPage.vue`, `HomePage.vue`, `router.ts`, `consults.ts`, `consultAbility.ts` | 연결 |
| `e2e/schedule.e2e.ts`, `e2e/support/api.ts` | 흐름 시험, 구성원 추가 도우미 |

---

### Task 1: 완료 상태와 견적 잠금

**Files:** Create `0024_consult_done.sql`, `24_consult_done.sql` · Modify `sign-quote/sign.ts`, `sign.test.ts`

**Interfaces:**
- Consumes: `private.quotes_consult_open()`(0020 본문), `private.quote_costs_guard()`(0021 본문), `public.consult_reopen`(0018), `public.consult_close`(0021)
- Produces: `consults.status in ('open','signed','done','closed')`, `consults.done_on date`, `consults.done_schedule_id uuid`(외래키 없음), 오류 `consult_done`

- [ ] **Step 1: 실패하는 pgTAP** — `18_consult_state.sql`의 시험 데이터 방식을 따른다. 서명 완료 상담 Z를 postgres 역할로 `update public.consults set status='done', done_on=current_date`로 만든 뒤(Z에는 그 전에 초안 견적안 하나를 더 만들어 둔다):

```sql
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok(/* Z에 새 견적안 insert */, 'P0001', 'consult_done', '완료 상담에는 새 견적안이 없다');
select throws_ok(/* Z의 초안 update set input */, 'P0001', 'consult_done', '초안도 못 고친다');
select throws_ok(/* Z 초안의 quote_costs insert */, 'P0001', 'consult_done', '원가도 못 쓴다');
select throws_ok(format('select public.quote_requote(%L)', current_setting('t.qz')), 'P0001', 'consult_done', '재견적 불가');
select tests.as_service();
select throws_ok(/* pg_temp.sign(c1, Z의 초안) */, 'P0001', 'consult_done', '현장 서명 불가');
select throws_ok(/* service: quote_approval_create(c1, Z의 초안, …) */, 'P0001', 'consult_done', '온라인 승인 요청 불가');
-- 종료 → 재개
select lives_ok(/* c1: consult_close(Z, v) */, '완료 상담은 종료할 수 있다');
select is((select done_on from public.consults where id = current_setting('t.z')::uuid), current_date, '종료해도 완료일이 남는다');
select lives_ok(/* c1: consult_reopen(Z, v) */, '재개');
select is((select status from public.consults where id = current_setting('t.z')::uuid), 'done', '완료일이 있으면 done으로');
select throws_ok(/* postgres: done_on이 있는데 status='open' */, '23514', null, 'done_on은 done·closed에만');
```

- [ ] **Step 2:** `pnpm db:reset; pnpm db:test` → `24_consult_done.sql` FAIL(컬럼 `done_on` 없음).
- [ ] **Step 3: 마이그레이션** — `consults_status_check`를 `('open','signed','done','closed')`로 다시 만들고, `done_on date`, `done_schedule_id uuid`를 더한다. `check (done_on is null or status in ('done','closed'))`, `check (status <> 'done' or done_on is not null)`. 새 열에는 `grant update`를 주지 않는다. 두 트리거 함수를 `create or replace`로 다시 쓰되 `closed` 검사 옆에 `done` → `raise exception 'consult_done'`만 더한다(나머지 본문은 최신 것 그대로). `consult_reopen`의 새 상태는 `case when done_on is not null then 'done' when signed_quote_id is not null then 'signed' else 'open' end`.
- [ ] **Step 4:** `pnpm db:reset; pnpm db:test` → 전부 PASS(기존 15~23 포함).
- [ ] **Step 5: Edge** — `sign.test.ts`에 "DB가 `consult_done`을 던지면 409 `consult_done`" 시험(기존 `consult_closed` 시험과 같은 모양), FAIL 확인 뒤 `SignErrorCode`, 상태표(409), `DB_MESSAGE_CODES`에 더한다. `pnpm test` PASS.
- [ ] **Step 6: Commit** `feat(db): 시공 완료 상태와 견적 잠금`

### Task 2: 일정 표, 조회·저장·취소

**Files:** Create `0025_schedules.sql`, `25_schedules.sql`

**Interfaces:**
- Consumes: `private.consult_access`, `private.has_perm`, `private.current_tenant`, `private.user_has_perm`
- Produces (모두 `security definer set search_path = ''`, `authenticated`에만 execute):
  - `public.schedule_list(p_from date, p_to date, p_consult uuid, p_overdue_before date) returns jsonb` — 배열. 원소: `{id, consultId, kind, onDate, atTime("HH:MM"|null), memo, doneAt, cancelledAt, version, customerName, customerPhone, siteAddress, consultStatus, crew:[{userId,name}], doors:[{label,product,widthMm,heightMm}], canEdit, canAssign, canDone, canUndo, otherInstalls}`. `otherInstalls`는 같은 상담의 다른 살아 있는 시공 일정 수(화면의 날짜 범위와 무관). 정렬 `on_date, at_time nulls last, created_at`. `p_from`/`p_to`가 null이면 그쪽 끝 없음. `p_overdue_before`가 있으면 그 전 날짜의 미완료·미취소 일정도 넣는다.
  - `public.schedule_save(p_id uuid, p_version integer, p_consult uuid, p_kind text, p_on date, p_at time, p_memo text, p_crew uuid[]) returns uuid` — `p_id` null이면 새로. `p_crew` null이면 담당자 유지.
  - `public.schedule_cancel(p_id uuid, p_version integer) returns void`
  - `public.schedule_busy(p_user uuid, p_on date, p_except uuid) returns jsonb` — `[{atTime, kind}]`만. `crew` 권한 필요.
- 표: `schedules`(spec §3 열, pk `(tenant_id,id)`, fk consults, `check (done_at is null or cancelled_at is null)`, `bump_version` 트리거), `schedule_crew`(pk `(tenant_id,schedule_id,user_id)`, fk schedules·memberships 모두 `on delete cascade`). 둘 다 `revoke all` + RLS 켜고 정책 없음.

보기 조건: 현재 업체, 상담이 삭제·`closed`가 아님, `consult_access(읽기)` **또는** 그 일정의 crew. 문 목록: `signed_quote_id`의 `quotes.input->'doors'`에서 `label`, `context.widthMm`, `context.heightMm`, 상품 이름은 그 견적의 `price_list_versions.doc->'products'`에서 `id`로 찾는다. 그 밖의 키는 만들지 않는다.

- [ ] **Step 1: 실패하는 pgTAP** — 사용자: owner, c1(영업, 상담 작성자), c2(영업, 무관), st(시공팀, 배정), other(타사). 상담 Z(서명 완료, 메모 `'비밀메모'`).

```sql
-- 저장
select lives_ok(/* c1: schedule_save(null, null, Z, 'install', '2026-12-28', '14:00', '열쇠는 관리실', array[st]) */);
select throws_ok(/* c2: 같은 호출 */, 'P0001', 'not_found', '못 보는 상담에는 못 만든다');
select throws_ok(/* c1에서 crew 권한을 끈 뒤 p_crew 지정 */, 'P0001', 'forbidden', 'crew 없이 배정 불가');
select throws_ok(/* kind 'as' */, 'P0001', 'invalid_input');
select throws_ok(/* p_crew에 타사 사용자 */, 'P0001', 'invalid_input');
select throws_ok(/* 종료 상담에 생성 */, 'P0001', 'consult_closed');
select throws_ok(/* 낡은 p_version으로 수정 */, 'P0001', 'conflict');
select throws_ok(/* 중지 업체 */, 'P0001', 'forbidden');
-- 시공팀의 좁은 보기 (st)
select is(jsonb_array_length(public.schedule_list(null, null, null, null)), 1, '배정된 일정만');
select ok(public.schedule_list(null,null,null,null)::text !~ '비밀메모', '상담 메모가 없다');
select is(/* array(select k from jsonb_object_keys(원소 0) k order by k collate "C") */, array['atTime','canAssign','canDone','canEdit','canUndo','cancelledAt','consultId','consultStatus','crew','customerName','customerPhone','doneAt','doors','id','kind','memo','onDate','otherInstalls','siteAddress','version'], '원소의 키는 정해진 것뿐');
select is(/* array(select jsonb_object_keys(원소 0의 doors->0) order by 1) */, array['heightMm','label','product','widthMm'], '문은 네 키뿐');
select is(public.schedule_list(null,null,null,null)->0->'doors'->0->>'product', /* 시험 가격표의 상품 이름 */, '문 목록');
select is((select count(*) from public.consults), 0::bigint);
select is((select count(*) from public.quotes), 0::bigint);
select is((select count(*) from public.quote_signatures), 0::bigint);
select is((select count(*) from public.quote_costs), 0::bigint);
select throws_ok('select * from public.schedules', '42501', null, '표는 직접 못 읽는다');
-- 그 밖
select is(/* other: schedule_list 길이 */, 0, '타사 0');
select is(/* c2 */, 0, '무관한 영업 0');
select is(/* 구성원 st 삭제 뒤 owner: 첫 원소 crew */, '[]'::jsonb, '배정만 사라진다');
select throws_ok(/* c2에 crew 없이 schedule_busy */, 'P0001', 'forbidden');
select is(/* owner: schedule_busy(st, '2026-12-28', null) */, '[{"atTime":"14:00","kind":"install"}]'::jsonb, '시간과 종류만');
select is(/* 취소 뒤 busy */, '[]'::jsonb);
```

- [ ] **Step 2:** `pnpm db:reset; pnpm db:test` → FAIL(함수 없음).
- [ ] **Step 3: 구현.** 저장·취소는 상담 행을 `for update`로 잠그고 순서를 지킨다: 안 보이면 `not_found` → 쓰기 권한 없음·중지 `forbidden` → 종료 `consult_closed` → 완료·취소된 일정 `schedule_locked` → 버전 `conflict` → 입력 `invalid_input` → 담당자 집합이 바뀌는데 `crew` 없음 `forbidden`. 취소는 감사 `schedule.cancel`.
- [ ] **Step 4:** `pnpm db:test` → PASS.
- [ ] **Step 5: Commit** `feat(db): 일정 표와 조회·저장·취소`

### Task 3: 완료와 완료 취소

**Files:** Modify `0025_schedules.sql`(아직 어디에도 적용 전이므로 같은 파일) · Create `26_schedule_done.sql`

**Interfaces:**
- Consumes: `private.void_approvals(tenant, consult, except_quote)`, `private.audit`
- Produces: `public.schedule_done(p_id uuid, p_version integer) returns void`, `public.schedule_undone(p_id uuid, p_version integer) returns void`

규칙(spec §4·§5): 업체가 중지면 배정된 사람도 `forbidden`. 버전이 맞아야 하고(`conflict`), 취소된 일정은 `schedule_locked`. 완료와 완료 취소는 실측·재방문을 포함해 모두 감사(`schedule.done`·`schedule.undone`, 상담 상태가 바뀌면 `consult.done`·`consult.undone`). 실측 = 상담 쓰기 권한 또는 배정. 시공 = `end_done` 그리고 (쓰기 또는 배정). `not_signed`와 `future_date`는 **시공 일정에만** 적용한다(실측은 서명 전·후 모두 완료된다). 오늘은 `(now() at time zone tenants.timezone)::date`이고 `current_date`를 쓰지 않는다(UTC라서 한국 0~9시에 당일 완료가 막힌다). 시공 + 상담 `signed`: `on_date`가 오늘보다 뒤면 `future_date`; `void_approvals` → 다른 살아 있는 시공 일정 취소 → 상담 `done`, `done_on = on_date`, `done_schedule_id`, 감사 `consult.done`. **`void_approvals`는 상태를 `done`으로 바꾸기 전에** 부른다(트리거가 견적 수정을 막는다). 상담 `open`: `not_signed`. 상담 `done`: 그 일정만 완료. 완료 취소: 그 일정이 `done_schedule_id`면 상담을 `signed`로 되돌리고 감사 `consult.undone`(상담이 `closed`면 `consult_closed`), 아니면 `done_at`만 비운다.

- [ ] **Step 1: 실패하는 pgTAP**

```sql
select throws_ok(/* st 배정·end_done 없음 */, 'P0001', 'forbidden');
select throws_ok(/* owner: 내일 날짜 */, 'P0001', 'future_date');
select throws_ok(/* owner: 서명 전 상담의 시공 */, 'P0001', 'not_signed');
select lives_ok(/* st 배정: 실측 완료 */, '실측은 배정만으로');
select throws_ok(/* 중지 업체의 st 배정: 실측 완료 */, 'P0001', 'forbidden', '배정만으로도 중지 업체는 못 쓴다');
select throws_ok(/* owner: 완료한 일정을 schedule_save·schedule_cancel */, 'P0001', 'schedule_locked');
select lives_ok(/* st 배정: 서명 전 상담 X의 실측 완료 */, '서명 전에도 실측은 완료');
select lives_ok(/* owner: 업체 오늘 날짜의 시공 완료(별도 서명 상담) */, '당일 완료');
-- 시험 날짜는 모두 (now() at time zone 'Asia/Seoul')::date 기준으로 만든다(current_date 금지: CI 시각에 따라 깨진다)
-- Z에 시공 일정 2건(A: 어제, B: 다음 주)과 대기 승인 링크
select lives_ok(/* owner: schedule_done(A) */);
select is(/* consults Z */ status, 'done'); select is(done_on, /* A의 on_date */, '누른 날이 아니라 일정 날짜');
select isnt(/* B의 cancelled_at */, null, '남은 시공 일정은 취소');
select is(/* 승인 행 status */, 'void', '대기 링크 무효');
select throws_ok(/* service: quote_approval_approve(토큰, …) */, 'P0001', 'conflict', '고객이 눌러도 서명 안 됨');
select throws_ok(/* owner: schedule_done(A) 낡은 버전 */, 'P0001', 'conflict', '완료는 한 번');
select lives_ok(/* 재방문 일정 C 생성·완료 */); select is(/* done_on */, /* A의 날짜 */, '재방문은 완료일을 안 바꾼다');
select lives_ok(/* owner: schedule_undone(A) */);
select is(/* status */, 'signed'); select is(/* done_on */, null);
select isnt(/* B cancelled_at */, null, '취소했던 일정은 되살리지 않는다');
select is(/* 감사 consult.done, consult.undone 각 1 */);
```

- [ ] **Step 2:** `pnpm db:reset; pnpm db:test` → `26` FAIL.
- [ ] **Step 3: 구현**(위 규칙).
- [ ] **Step 4:** `pnpm db:test` → 전부 PASS.
- [ ] **Step 5: Commit** `feat(db): 시공 완료와 완료 취소`

### Task 4: 화면이 `done`을 알게 하기

**Files:** Modify `ConsultsPage.vue`, `consults.ts`, `consultAbility.ts`(+test), `messages.ts`, `QuotePage.vue`, `ConsultPage.vue`, `quoteEditor.ts`(+test), `lib/approval.ts`(+test)

**Interfaces:**
- Produces: `Consult.status: 'open'|'signed'|'done'|'closed'`, `Consult.doneOn: string | null`(`CONSULT_COLS`에 `done_on`), `ERROR_MESSAGES.consult_done = '시공 완료된 상담입니다. 완료를 취소한 뒤 다시 시도해 주세요.'`, `ERROR_MESSAGES.schedule_locked`, `not_signed`, `future_date`

- [ ] **Step 1: 실패하는 테스트**
  - `consultAbility.test.ts` "완료 상담": `newQuote === false`, `close === true`(end_consult 있으면), `reopen === false`.
  - `consults.test.ts`: `consultStatusLabel('done') === '시공 완료'`.
  - `quoteEditor.test.ts` `describe('올리기')` "완료된 상담의 초안은 막힘으로 남는다": `quotes` update가 `{message:'consult_done'}`를 돌려줌 → `syncDrafts()` 뒤 `(await drafts())[0].blocked === 'locked'`, 두 번째 `syncDrafts()`에서 `quotes` update 0번. `consult_closed`도 같은 시험.
  - `quoteEditor.test.ts`: 상담 `done`이면 `readonly === true`.
  - `approval.test.ts`: `approvalErrorText('consult_done') === ERROR_MESSAGES.consult_done`.
- [ ] **Step 2:** `pnpm test` → FAIL.
- [ ] **Step 3: 구현.** `pushDraft`의 catch에서 `message`가 `consult_done`·`consult_closed`면 `drafts.put({ ...d, blocked: 'locked' })`(저장은 `saveRec`이 오류를 삼키므로 `saveRec`이 그 코드를 알려 줄 방법을 둔다). `QuotePage`의 읽기 전용 이유에 완료 문구, `ConsultPage`의 상태 문구·새 견적안·재견적·견적 삭제 단추, `ConsultsPage`의 상태 필터(`시공 완료`)에 `done`을 반영한다.
- [ ] **Step 4:** `pnpm verify` → PASS.
- [ ] **Step 5: Commit** `feat(web): 시공 완료 상태 반영`

### Task 5: 일정 순수 함수와 스토어

**Files:** Create `lib/schedule.ts`(+test), `stores/schedules.ts`(+test)

**Interfaces:**
- Produces (`lib/schedule.ts`):
  - `interface Schedule`(Task 2의 원소 모양 그대로), `interface ScheduleInput { consultId: string; kind: 'measure'|'install'; onDate: string; atTime: string | null; memo: string; crew: string[] | null }`
  - `today(now?: Date): string`(기기 날짜 `YYYY-MM-DD`)
  - `byDate(list: Schedule[]): { date: string; items: Schedule[] }[]` — 취소 제외
  - `overdue(list: Schedule[], today: string): Schedule[]`
  - `monthGrid(year: number, month: number): string[][]` — 일요일 시작 7칸 주, 앞뒤 달 날짜 포함
  - `withMember(list: Schedule[], userId: string | null): Schedule[]`
  - `installBadge(list: Schedule[], consultId: string, today: string): string | null` — `'시공 예정 M/D'`(`consultStatus === 'signed'`인 상담의 가장 이른 살아 있는 시공 일정)
- Produces (`useSchedules`): `items`, `loading`, `error`, `load(q: { from: string|null; to: string|null; consultId?: string; overdueBefore?: string }): Promise<void>`, `save(id: string|null, version: number|null, v: ScheduleInput): Promise<boolean>`, `cancel(s)`, `done(s)`, `undone(s): Promise<boolean>`, `busy(userId, date, exceptId): Promise<{atTime: string|null; kind: string}[]>`. 사용자·업체가 바뀌면 비운다(`consults.ts`의 방식). 쓰기 뒤에는 마지막 조건으로 다시 읽는다.

- [ ] **Step 1: 실패하는 테스트**
  - `byDate`: 같은 날 `['14:00', null, '09:00']` → `['09:00','14:00',null]`, 취소 제외, 날짜 오름차순.
  - `monthGrid(2026, 12)`: `[0][0] === '2026-11-29'`, 마지막 주 끝 `'2027-01-02'`, 모든 주 길이 7.
  - `overdue`: 어제 미완료만(완료·취소·오늘 제외).
  - `installBadge`: 실측·취소·완료는 무시, 둘이면 이른 것, 없으면 null. `consultStatus`가 `open`(서명 전에 잡은 시공)이거나 `done`(재방문)이면 null.
  - 스토어: `save`가 `schedule_save`를 `p_id/p_version/p_consult/p_kind/p_on/p_at/p_memo/p_crew`로 부름 / `conflict` 오류면 false와 `ERROR_MESSAGES.conflict`, 다시 읽음 / 늦게 온 이전 `load` 응답은 버림 / 사용자 전환 뒤 `items`는 `[]`.
- [ ] **Step 2:** `pnpm test` → FAIL. **Step 3: 구현.** **Step 4:** PASS.
- [ ] **Step 5: Commit** `feat(web): 일정 계산과 스토어`

### Task 6: 일정 화면

**Files:** Create `pages/SchedulePage.vue`, `components/schedule/ScheduleCard.vue`, `ScheduleForm.vue` · Modify `router.ts`, `HomePage.vue`, `messages.ts`

**Interfaces:** Consumes Task 5 전부, `useMedia('(min-width: 768px)')`, `offline`(`lib/connection.ts`). Produces 라우트 `{ path: '/schedule', name: 'schedule' }`, `<ScheduleCard :schedule>`, `<ScheduleForm :consult-id :schedule?>` (`saved`, `cancel` 이벤트).

디자인은 사용자 CLAUDE.md의 UI 스킬(`frontend-design`, `ecc:make-interfaces-feel-better`, `emil-design-eng`, `web-design-guidelines`, `ui-ux-pro-max`, `ecc:accessibility`)을 쓰되 기존 화면의 스타일을 따른다. 구현 전에 `modern-web-guidance`로 "date time input", "calendar grid accessibility"를 찾고 따른다. 화면(spec §6): 휴대폰은 "지난 일정" + 날짜별 목록(오늘부터 8주, "더 보기"), 태블릿은 월 달력(칸마다 건수, 고른 날 목록). 담당자 `<select>` 기본 "전체", `view_all`이 없는 시공팀(staff)에게는 숨긴다. 카드: 시간·종류·고객·주소·`tel:` 링크·담당자·메모·문 목록, 단추는 `canEdit/canDone/canUndo`가 참일 때만. 시공 완료는 `otherInstalls > 0`이면 "남은 n건도 함께 취소됩니다" 확인. 폼: `<input type="date">`, `<input type="time">`, 담당자 체크박스(`canAssign`일 때), 저장 전에 `busy`로 겹침을 보이고 저장은 허용. 끊기면 "연결이 필요합니다"와 단추 비활성. 색만으로 종류를 나누지 않고, 결과는 `role="status"`로 알린다.

- [ ] **Step 1:** 화면에 새 로직이 생기면 `lib/schedule.ts`로 옮기고 시험을 먼저 쓴다.
- [ ] **Step 2: 구현.**
- [ ] **Step 3:** `pnpm verify; pnpm -F @munora/web build` → exit 0.
- [ ] **Step 4:** 로컬 DB와 `preview_start {name:"web"}`로 375·768px에서 확인(시험 계정은 시드·E2E 도우미 값만). 콘솔 오류 없음.
- [ ] **Step 5: Commit** `feat(web): 일정 화면`

### Task 7: 상담 화면에 잇기

**Files:** Modify `ConsultPage.vue`, `ConsultsPage.vue`

**Interfaces:** Consumes `ScheduleForm`, `ScheduleCard`, `useSchedules.load({consultId})`, `installBadge`

- [ ] **Step 1:** 상담 상세에 "일정" 칸(취소된 것 포함, 흐리게 + "취소됨" 글자)과 "일정 추가"(상담 쓰기 가능하고 `closed`가 아닐 때). 실측 담당자 기본값은 상담 담당자(`crew` 권한 있을 때).
- [ ] **Step 2:** 상담 상세의 상태 옆과 상담 목록에 `installBadge`를 보인다(`load({from: today(), to: null})`). 일정 읽기가 실패해도 목록은 뜬다.
- [ ] **Step 3:** `pnpm verify; pnpm -F @munora/web build` → exit 0.
- [ ] **Step 4: Commit** `feat(web): 상담에서 일정 잡기`

### Task 8: E2E와 문서

**Files:** Create `e2e/schedule.e2e.ts` · Modify `e2e/support/api.ts`, `ui.ts`, 로드맵

**Interfaces:** Produces `addMember(owner: Owner, role: 'staff'|'counselor'): Promise<{ email: string; password: string; userId: string; token: string }>` — `invite_create` → 관리 API로 사용자 생성 → 로그인 → `invite_accept` → 표시 이름.

- [ ] **Step 1:** 시험 "일정을 잡아 시공팀에 배정하면 시공팀은 금액 없이 보고, 사장이 완료한다": 사장이 상담·견적·서명 → 상담에서 시공 일정(오늘) 추가·시공팀 배정 → 시공팀 컨텍스트에서 `/schedule`에 고객 이름·문 크기 `900×2100`이 보이고 `/[\d,]+원/`이 화면에 없고 시공팀 토큰의 `/rest/v1/quotes`는 `[]` → 사장이 "시공 완료" → 상담에 "시공 완료", "새 견적안" 비활성.
- [ ] **Step 2:** 로드맵 3단계 줄을 "p3a 구현 완료, p3b 대시보드 미작성"으로 고친다.
- [ ] **Step 3:** `pnpm verify`; `pnpm exec playwright test -c e2e/playwright.config.ts --list`(실행은 CI) → 목록에 새 시험.
- [ ] **Step 4: Commit** `test(e2e): 일정`

---

## 마무리

전체 브랜치 리뷰(`ecc:code-review`, `ecc:vue-review`, `ecc:database-reviewer`)와 `claude-security` 변경 스캔(초점: 시공팀 보기의 열·행 노출, 새 함수의 권한, `done` 잠금 우회). 푸시·PR·스테이징 0024·0025 반영·`sign-quote` 배포·병합은 각각 승인받는다. **순서:** 웹이 `done_on`을 읽으므로 0024·0025를 스테이징에 먼저 반영하고 그다음 `sign-quote` 배포, 마지막에 병합한다(`main`은 자동 배포되고, 브랜치 미리보기는 반영 전까지 상담 목록이 실패한다).
