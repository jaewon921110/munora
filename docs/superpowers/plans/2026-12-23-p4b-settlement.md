# p4b 월 정산 마감 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 사장·관리자가 달을 골라 시공 매출과 원장을 확인하고 마감하며, 마감한 달의 숫자는 바뀌지 않는다.

**Architecture:** `private.month_closes`에 마감 시점의 집계를 저장한다. 마감 여부 검사는 `private.assert_month_open` 한 곳이고, 원장 함수 둘과 `public.consults` 트리거가 부른다. 화면은 `settlement_*` 함수의 결과를 그대로 보인다.

**Tech Stack:** Vue 3.5 + Pinia, Supabase Postgres(security definer 함수, advisory lock, pgTAP), vitest, Playwright(CI).

**Spec:** `docs/superpowers/specs/2026-12-23-p4b-settlement-design.md`

## Global Constraints

- 새 함수는 `security definer`(트리거·내부 함수 포함), `set search_path = ''`. public 함수는 `authenticated`에게만 `grant execute`, private 함수·표는 `public, anon, authenticated, service_role`에서 모두 revoke.
- 오류는 `P0001` + 영문 코드: `forbidden`, `invalid_input`, `conflict`, `month_closed`.
- 화면 문구는 `apps/web/src/messages.ts`에만 둔다. `month_closed` 문구: `마감한 달이라 바꿀 수 없습니다. 사장이 마감을 취소해야 합니다.`
- 금액은 부가세 포함 원. 손익(추정) = 시공 합계 + 거래처 매출 − 매입.
- 감사 `detail`에는 달만. 금액·메모·이름 금지.
- 터치 크기 44px 이상, 375px에서 가로 넘침 없음(표는 자기 영역 안에서 스크롤).
- 로컬 DB 명령은 출력에 키가 섞이지 않게 로그로 보낸다(`pnpm db:start *> $null`). `supabase status`와 E2E는 로컬에서 실행하지 않는다(E2E는 CI).
- `--include-seed`를 원격에 쓰지 않는다. push·병합·원격 DB 반영은 승인 뒤에만.

## Review Focus

- 저장은 됐는데 응답을 잃고, 그 달을 마감한 뒤 다시 보냄 → 거절이 아니라 성공(Task 1).
- 마감한 달의 시공 완료를 거절할 때 → 거둔 승인 링크와 취소한 다른 일정이 되돌려진다(Task 1).
- 화면을 열어 둔 사이 원장이 바뀌고 마감을 누름 → 마감하지 않고 새 숫자를 보인다(Task 2·4).
- 업체 시간대로 아직 끝나지 않은 달 → 마감 불가(Task 2).
- 고객 이름이 `=`로 시작 → CSV를 엑셀로 열어도 수식이 되지 않는다(Task 3).

---

### Task 1: 마감 표와 쓰기 잠금

**Files:**
- Create: `supabase/migrations/0028_settlement.sql`
- Test: `supabase/tests/database/30_month_lock.sql` (머리·시험 데이터는 `29_ledger.sql`, 상담·서명·일정 데이터는 `26_schedule_done.sql`의 방식을 따른다)

**Interfaces:**
- Consumes: `private.finance_tenant(boolean)`, 0027의 `ledger_add`·`ledger_void`·`ledger_list`, 0025의 `schedule_done`·`schedule_undone`, 0021의 `consult_delete`.
- Produces:
  - `private.month_closes(tenant_id uuid references public.tenants on delete cascade, month date check (extract(day from month) = 1), closed_at timestamptz default now(), closed_by uuid default auth.uid(), closed_by_name text default '', note text default '' check (char_length(note) <= 200), snapshot jsonb not null, primary key (tenant_id, month))`
  - `private.lock_month(p_tenant uuid, p_month date, p_exclusive boolean) returns void` — 키 `hashtextextended(p_tenant::text || ':' || to_char(p_month, 'YYYY-MM'), 0)`, `pg_advisory_xact_lock` 또는 `_shared`
  - `private.assert_month_open(p_tenant uuid, p_day date) returns void` — 공유 잠금 뒤 그 달 행이 있으면 `month_closed`
  - `public.ledger_list` 결과에 `closedMonths: string[]`(`YYYY-MM`)

- [ ] **Step 1: 실패하는 pgTAP을 쓴다**

마감 행은 `postgres`로 직접 넣는다. `M`은 지난달, `D`는 `M`의 마지막 날.

```
-- 원장
throws_ok  마감 뒤 ledger_add(D)                 'month_closed'
lives_ok   마감 전에 저장한 id를 같은 내용으로 ledger_add(재시도)
throws_ok  마감 뒤 D의 기록 ledger_void          'month_closed', 행은 voided_at null 그대로
lives_ok   마감 전에 취소한 기록을 다시 ledger_void
lives_ok   이번 달 날짜의 ledger_add
is         ledger_list -> 'closedMonths'          ["M"]
-- 상담(서명 확정 상담, 시공 일정 on D, 같은 상담의 다른 시공 일정과 대기 승인 링크 하나)
throws_ok  schedule_done                          'month_closed'
is         그 뒤 상담 status 'signed', 다른 일정 cancelled_at null, 승인 링크 status 'pending', 일정 done_at null
throws_ok  완료일이 M인 상담의 schedule_undone    'month_closed'
throws_ok  완료일이 M인 상담의 consult_delete     'month_closed'
lives_ok   완료일이 M인 상담의 consult_close, 이어서 consult_reopen
lives_ok   완료일이 없는 상담의 consult_delete
-- 마감 행을 지운 뒤
lives_ok   위에서 거절된 ledger_void, schedule_done
-- 격리와 권한
lives_ok   다른 업체가 D 날짜로 ledger_add
ok         not has_function_privilege('authenticated', 'private.assert_month_open(uuid,date)', 'execute')
ok         authenticated는 private.month_closes를 select할 수 없다
```

- [ ] **Step 2: 실패를 확인한다** — Run: `pnpm db:start *> $null; pnpm db:test` · Expected: `30_month_lock.sql` FAIL(`month_closes` 없음), 나머지 PASS.

- [ ] **Step 3: 마이그레이션을 쓴다**

- `private.month_closes`: 0027의 표처럼 `enable row level security`와 `revoke all ... from public, anon, authenticated, service_role`.
- `ledger_add`: 0027 본문을 `create or replace`하고 `invalid_input` 검사 **다음**, insert 앞에 `perform private.assert_month_open(v_tenant, p_date);`.
- `ledger_void`: 행을 `for update`로 읽어 없으면 `not_found`, 이미 취소면 `return`, `assert_month_open(v_tenant, e.entry_date)` 뒤에 update와 감사 기록.
- `ledger_list`: 0027 본문에 `'closedMonths'`를 더한다.
- 트리거 `private.consults_month_guard()` (`before update of done_on, deleted_at on public.consults for each row`): `v_old := case when old.deleted_at is null then old.done_on end`, `v_new`도 같은 식. 둘이 다를 때 null이 아닌 쪽마다 `assert_month_open`.
- `assert_month_open`은 **volatile**(기본)이고 잠금과 확인을 **다른 문장**으로 쓴다. stable이면 잠금을 기다린 뒤에도 옛 스냅샷을 봐서 방금 마감한 달을 놓친다.

- [ ] **Step 4: 통과를 확인한다** — Run: `pnpm db:reset *> $null; pnpm db:test` · Expected: PASS(기존 `24`~`29` 포함).
- [ ] **Step 5: Commit** — `feat(db): 마감한 달의 원장·시공 완료 잠금`

---

### Task 2: 정산 조회·마감·취소

**Files:**
- Modify: `supabase/migrations/0028_settlement.sql`
- Test: `supabase/tests/database/31_settlement.sql`

**Interfaces:**
- Consumes: Task 1의 표와 `lock_month`, `private.finance_tenant`, `private.audit`.
- Produces:
  - `public.settlement_get(p_month text) returns jsonb` — `p_month`가 null이면 업체의 지난달. `{month, today, data, closed: null | {at, byName, note}, closedMonths: string[]}`
  - `public.settlement_close(p_month text, p_note text, p_seen jsonb) returns void`
  - `public.settlement_reopen(p_month text) returns void`
  - `public.settlement_due() returns text` — 업체의 지난달에 시공 완료(삭제 안 함)나 취소 안 한 원장 기록이 있고 마감하지 않았으면 그 달 `YYYY-MM`, 아니면 null(권한 없음·중지도 null)
  - `settlement_get`은 이번 달도 연다(마감·취소만 끝난 달). 마감한 달의 `data`는 저장한 `snapshot`
  - `data` = `{month, sales: {count, supply, total}, ledger: {purchase, payment, sale, receipt}, byAssignee: [{name, count, total}], byCrew: [{name, count}], jobs: [{date, customerName, assigneeName, crewNames: string[], total}]}`
  - `p_seen` = `{count, total, purchase, payment, sale, receipt}`(`data`의 그 여섯 값)

- [ ] **Step 1: 실패하는 pgTAP을 쓴다**

```
-- 데이터: M에 서명 상담 2건 완료(담당 있음/없음, 시공 담당 2명/0명), 삭제한 완료 상담 1건(마감 전 삭제),
-- M의 원장 매입 1,000,000 · 지급 400,000 · 매출 200,000 · 취소한 매입 1건, 이번 달 매입 1건
is         data -> 'sales' ->> 'count'            '2'
is         sales.total / supply                    두 서명본 result.total / result.supply의 합
is         data -> 'ledger'                        {"purchase":1000000,"payment":400000,"sale":200000,"receipt":0}
is         byAssignee                              담당 1명 + name ''(담당 없음) 1줄
is         byCrew                                  두 사람 각 count 1, name '' 1
is         jsonb_array_length(data -> 'jobs')      2, date 오름차순
is         settlement_get(null) ->> 'month'        M
is         settlement_due()                        M
is         지난달에 기록이 없는 업체의 settlement_due()   null
is         settlement_get(이번 달) ->> 'month'      이번 달
throws_ok  settlement_get('2026-13'), ('2019-12'), (다음 달)        'invalid_input'
throws_ok  settlement_close(이번 달, '', seen)      'invalid_input'
-- 업체 시간대: timezone을 'Pacific/Pago_Pago'와 'Pacific/Kiritimati'로 바꿔 업체의 이번 달이 거절됨(29_ledger.sql 방식)
throws_ok  p_seen의 purchase를 1 다르게            'conflict', 마감 행 0
throws_ok  note 201자                              'invalid_input'
lives_ok   settlement_close(M, '  메모  ', seen)
is         closed.note '메모', closed.byName = 사장 표시 이름, closedMonths ["M"], settlement_due() null
is         마감 뒤 상담 고객 이름을 바꿔도 data.jobs의 이름은 마감 때 값
throws_ok  settlement_close(M) 다시                'conflict'
-- 권한
throws_ok  counselor: get·close·reopen             'forbidden'; settlement_due() null
throws_ok  finance가 있는 admin의 reopen           'forbidden'
lives_ok   admin의 close(다른 끝난 달)
throws_ok  중지 업체의 close·reopen                'forbidden'; get은 성공
is         다른 업체 사장의 settlement_get(M)      sales.count 0, closed null
lives_ok   owner의 reopen(M); 다시 reopen도 성공
is         감사 detail                              {"month":"M"}만. settlement.close 2건, settlement.reopen 1건
ok         anon은 네 함수 모두 execute 불가
```

- [ ] **Step 2: 실패를 확인한다** — Run: `pnpm db:test` · Expected: `31_settlement.sql` FAIL(함수 없음).

- [ ] **Step 3: 함수를 쓴다**

- `private.settlement_data(p_tenant uuid, p_month date) returns jsonb`(stable): 상담은 `tenant_id`, `deleted_at is null`, `done_on >= p_month and done_on < p_month + interval '1 month'`, `quote_signatures`를 `signed_quote_id`로 조인. 시공 담당은 `done_schedule_id`의 `private.schedule_crew`. 이름은 `profiles.display_name`. 담당자 집계는 이름이 아니라 user id로 묶는다. 시공 담당이 없는 작업은 byCrew의 `name ''`에 센다.
- `close`: `finance_tenant(true)` → 달 해석(이번 달 이상이면 `invalid_input`) → 메모 검사 → `lock_month(…, true)` → 이미 있으면 `conflict` → **잠금 다음 문장에서** `settlement_data` → `p_seen`과 다르면(`is distinct from`) `conflict` → insert → `private.audit(…, 'settlement.close', 'settlement', 'YYYY-MM', {month})`.
- `reopen`: `finance_tenant(true)` → `memberships.role = 'owner'`가 아니면 `forbidden` → 배타 잠금 → delete, 지워졌으면 감사 `settlement.reopen`.

- [ ] **Step 4: 통과를 확인한다** — Run: `pnpm db:reset *> $null; pnpm db:test` · Expected: PASS.
- [ ] **Step 5: Commit** — `feat(db): 월 정산 조회·마감·취소`

---

### Task 3: 정산 계산·문구·CSV

**Files:**
- Create: `apps/web/src/lib/settlement.ts`
- Modify: `apps/web/src/messages.ts`(`UI.settlement`, `UI.home.settlement: '정산'`, `UI.titles.settlement: '정산 | MUNORA'`, `UI.dashboard.settlementDue: '정산 마감'`, `UI.ledger.closedMonth: '마감'`, `ERROR_MESSAGES.month_closed`)
  - `UI.settlement.changed`: `그사이 숫자가 바뀌어 마감하지 않았습니다. 새 숫자를 확인하고 다시 마감해 주세요.`
- Test: `apps/web/src/lib/settlement.test.ts`

**Interfaces:**
- Consumes: `formatWon`(`lib/pricing`), `shiftMonth`·`monthDay`(`lib/schedule`).
- Produces: 타입 `SettlementData`, `Settlement`, `Seen`(Task 2의 모양 그대로)과
  - `profit(d: SettlementData): number`
  - `prevMonth(month: string): string`
  - `monthName(month: string): string` — `11월`(달 선택 항목은 `UI.schedule.monthTitle`로 `2026년 11월`)
  - `monthOptions(today: string, closedMonths: string[]): string[]`
  - `banner(s: Settlement): string`
  - `seenOf(d: SettlementData): Seen`
  - `toCsv(d: SettlementData): string`

- [ ] **Step 1: 실패하는 시험을 쓴다**

```ts
expect(profit(d)).toBe(d.sales.total + 200_000 - 1_000_000) // 지급·입금은 넣지 않는다
expect(prevMonth('2027-01')).toBe('2026-12')
const months = monthOptions('2026-12-03', ['2020-03', '2026-11'])
expect(months.slice(0, 2)).toEqual(['2026-12', '2026-11'])
expect(months).toHaveLength(26) // 이번 달 + 지난 24개월 + 더 오래된 마감 달 1
expect(months.at(-1)).toBe('2020-03')
expect(banner(open('2026-12', '2026-12-03'))).toBe('아직 끝나지 않았습니다. 다음 달 1일부터 마감할 수 있습니다.')
expect(banner(open('2026-11', '2026-12-07'))).toBe('지금은 11월 정산 기간입니다(매월 1~7일). 확인하고 마감하세요.')
expect(banner(open('2026-11', '2026-12-08'))).toBe('마감되지 않았습니다.')
expect(banner(closed('2026-11', { byName: '김사장', at: '2026-12-02T01:00:00Z', note: '확인' }))).toBe('마감했습니다 · 김사장 · 2026-12-02 · 확인')
expect(seenOf(d)).toEqual({ count: 2, total: 6_600_000, purchase: 1_000_000, payment: 400_000, sale: 200_000, receipt: 0 })
const csv = toCsv({ ...d, jobs: [{ ...d.jobs[0], customerName: '=HYPERLINK("x")' }] })
expect(csv.startsWith('\uFEFF')).toBe(true)
expect(csv).toContain(`"'=HYPERLINK(""x"")"`)
expect(csv).toContain('정산 월,2026-11')
expect(toCsv(loss)).toContain('손익(추정),-800000') // 음수 금액에는 따옴표를 붙이지 않는다
```

`closed.at`의 날짜는 화면 기기의 날짜로 보인다(`today(new Date(at))`).

- [ ] **Step 2: 실패를 확인한다** — Run: `pnpm vitest run apps/web/src/lib/settlement.test.ts` · Expected: FAIL(모듈 없음).
- [ ] **Step 3: 구현한다.** 맨 앞에 `'\uFEFF'`(이스케이프로 적는다). CSV 줄 순서: 정산 월, 시공 완료 건수, 시공 매출, 공급가, 거래처 매출, 매입, 지급, 입금, 손익(추정), 빈 줄, `상담 담당,건수,매출`과 담당 줄, 빈 줄, `시공 담당,건수`와 담당 줄, 빈 줄, `완료일,고객,상담 담당,시공 담당,금액`과 작업 줄. 이름이 `''`인 담당은 `담당 없음`. 글자 칸은 `=+-@`·탭·CR로 시작하면 `'`를 붙이고, `",\n`이 있으면 따옴표로 감싼다. 숫자 칸은 그대로. 시공 담당 여러 명은 `·`로 잇는다.
- [ ] **Step 4: 통과를 확인한다** — Run: 같은 명령 · Expected: PASS.
- [ ] **Step 5: Commit** — `feat(web): 정산 계산·문구·CSV`

---

### Task 4: 정산 스토어

**Files:**
- Create: `apps/web/src/stores/settlement.ts`
- Test: `apps/web/src/stores/settlement.test.ts` (`stores/ledger.test.ts`의 목 방식)

**Interfaces:**
- Consumes: `settlement_get`·`settlement_close`·`settlement_reopen`, Task 3의 타입과 `seenOf`.
- Produces: `useSettlement()` = `{ data: Settlement | null, today: string, closedMonths: string[], loading, saving, error, loadError, load(month: string | null): Promise<void>, close(note: string): Promise<boolean>, reopen(): Promise<boolean> }`

- [ ] **Step 1: 실패하는 시험을 쓴다**

```ts
// load: rpc('settlement_get', { p_month: null }) 결과가 data에 담긴다
// 달을 바꿔 load하면 새 응답 전까지 data가 null, 늦게 온 앞 달의 응답은 버린다
// today·closedMonths는 data와 따로 둔다: 다른 달 읽기가 실패해도 남는다(달 선택이 비지 않게)
// close('메모'): rpc('settlement_close', { p_month: data.month, p_note: '메모', p_seen: seenOf(data.data) }) 뒤 같은 달을 다시 읽고 true
// close가 실패하면 항상 다시 읽는다. closed가 있으면(응답을 잃었거나 남이 먼저 마감) true, error ''
// closed가 없고 conflict: false, error === UI.settlement.changed, data는 새로 읽은 값
// closed가 없고 다른 오류: false, error === messageFor(그 오류)
// saving 중 close를 또 부르면 rpc를 다시 보내지 않는다
// reopen: rpc('settlement_reopen', { p_month }) 뒤 다시 읽는다
// 사용자·업체가 바뀌면 data null, today '', closedMonths [], 그 전에 보낸 응답은 버린다
// 읽기 실패: loadError만 채우고 같은 달의 data는 남긴다
```

- [ ] **Step 2: 실패를 확인한다** — Run: `pnpm vitest run apps/web/src/stores/settlement.test.ts` · Expected: FAIL.
- [ ] **Step 3: 구현한다.** `stores/ledger.ts`의 `seq`·`epoch`·계정 감시를 따른다. `p_note`는 앞뒤 공백을 빼지 않고 보낸다(서버가 뺀다).
- [ ] **Step 4: 통과를 확인한다** — Run: 같은 명령 · Expected: PASS.
- [ ] **Step 5: Commit** — `feat(web): 정산 스토어`

---

### Task 5: 정산 화면

**Files:**
- Create: `apps/web/src/pages/SettlementPage.vue`
- Modify: `apps/web/src/router.ts`(`/settlement`, name `settlement`, vendors와 같은 guard, `NAME_GATED`), `apps/web/src/pages/HomePage.vue`(거래처 다음에 "정산"), `apps/web/src/router.test.ts`

**Interfaces:**
- Consumes: `useSettlement()`, Task 3의 함수.
- Produces: `/settlement?month=YYYY-MM`

- [ ] **Step 1: 실패하는 router 시험을 쓴다** — vendors의 `it.each` guard 시험에 `/settlement`를 더한다(로그아웃 → `/login`, `finance` 없음 → `/`, 있음 → 그대로). Run: `pnpm vitest run apps/web/src/router.test.ts` · Expected: FAIL.
- [ ] **Step 2: 화면을 구현한다**(설계 §4)
  - 달 `<select>`는 `monthOptions(store.today, store.closedMonths)`, `?month=`가 `YYYY-MM`이 아니면 null(지난달)로 읽는다. 마감한 달은 `· 마감`, 이번 달은 `· 진행 중`. 고르면 `router.replace({ query: { month } })`, 읽기는 route 감시 한 곳.
  - `banner`는 `role="status"`. 숫자, 손익과 중복 안내 문구, 표 셋(`<table>`, 넘치면 감싼 영역이 가로 스크롤), 빈 표는 "없습니다", 이름이 `''`인 담당은 "담당 없음".
  - 마감: 끝난 달이고 마감 전일 때만, 버튼 글자는 `11월 정산 마감`. `window.confirm`에 달·건수·시공 합계·매입을 적는다. 메모 `maxlength=200`.
  - 마감 취소: 마감한 달이고 `session.membership.role === 'owner'`일 때만, 확인받는다.
  - CSV: `Blob([toCsv(data)], { type: 'text/csv;charset=utf-8' })`, 파일 이름 `정산-YYYY-MM.csv`, 마감 여부와 상관없이.
  - 불러오기 실패는 `VendorPage.vue`의 alert-box와 다시 시도.
- [ ] **Step 3: 통과를 확인한다** — Run: `pnpm verify` · Expected: exit 0.
- [ ] **Step 4: 브라우저에서 확인한다** — 임시 페이지(`apps/web/tmp-p4b.html`, 가짜 rpc)로 375px·768px: 가로 넘침 없음, 44px 미만 조작 없음, 마감·취소 흐름. 확인 뒤 임시 파일을 지운다.
- [ ] **Step 5: Commit** — `feat(web): 정산 화면`

---

### Task 6: 원장의 마감 표시와 홈 알림

**Files:**
- Modify: `apps/web/src/lib/ledger.ts`(`VendorLedger.closedMonths: string[]`), `apps/web/src/pages/VendorPage.vue`, `apps/web/src/stores/dashboard.ts`, `apps/web/src/components/dashboard/TodoList.vue`, `apps/web/src/pages/HomePage.vue`
- Test: `apps/web/src/stores/dashboard.test.ts`, `apps/web/src/stores/ledger.test.ts`(시험 데이터에 `closedMonths: []`), `e2e/dashboard.e2e.ts`

**Interfaces:**
- Consumes: `ledger_list.closedMonths`, `settlement_due()`, `monthName`.
- Produces: `useDashboard().due: string | null`(`loadTodo`가 함께 읽는다), `TodoList` prop `due?: string | null`

- [ ] **Step 1: 실패하는 시험을 쓴다** — `dashboard.test.ts`: `loadTodo` 뒤 `settlement_due`를 한 번 부르고 `due`에 담는다, 실패해도 `todoError`는 비어 있다, 계정이 바뀌면 `due` null. Run: `pnpm vitest run apps/web/src/stores/dashboard.test.ts` · Expected: FAIL.
- [ ] **Step 2: 구현한다**
  - 원장 줄: `closedMonths.includes(e.date.slice(0, 7))`이고 취소 전이면 버튼 대신 `UI.ledger.closedMonth`.
  - `TodoList`: `due`가 있으면 맨 위 묶음 "정산 마감"에 `11월 정산을 마감해 주세요` → `/settlement?month=…`.
  - `e2e/dashboard.e2e.ts:56`(사장, 5단계)의 "확인할 것이 없습니다"는 매월 1일에 어제 완료가 지난달이 되어 정산 알림이 뜨면 깨진다. `await expect(todo).not.toContainText('완료 처리 안 한 시공')`으로 바꾼다. 77줄(시공팀)은 `finance`가 없어 그대로 둔다.
- [ ] **Step 3: 통과를 확인한다** — Run: `pnpm verify` · Expected: exit 0.
- [ ] **Step 4: Commit** — `feat(web): 원장의 마감 표시와 홈의 정산 알림`

---

### Task 7: E2E와 문서

**Files:**
- Create: `e2e/settlement.e2e.ts`
- Modify: `docs/environments.md`(3절에 `0028` "(반영 전)" 줄은 **표 안 0027 줄 다음**, 새 "## 15. 월 정산 마감 (마이그레이션 0028)"), `docs/superpowers/plans/2026-12-03-saas-roadmap.md`(4단계)

**Interfaces:**
- Consumes: `prepareOwner`·`addMember`·`owner.rpc`·`owner.get`, `newConsult`·`newQuoteWithDoor`·`signIn`, `drawSignature`.

- [ ] **Step 1: E2E를 쓴다** — `P` = 서울 달력으로 지난달 마지막 날.
  1. 사장이 상담 → 견적 → 서명(`dashboard.e2e.ts`와 같은 단계).
  2. rpc: `vendor_save`, `ledger_add`(P, 매입 1,000,000), `schedule_save`(install, P — 일정 id를 돌려준다), `schedule_done`(그 id, version 1).
  3. 홈의 "확인할 것"에서 "정산을 마감해 주세요"를 눌러 `/settlement?month=…`. "시공 완료 1건"과 "1,000,000원", 고객 이름이 보인다.
  4. "11월 정산 마감"(지난달 이름) 버튼 → 확인 → "마감했습니다".
  5. 거래처 원장: 그 줄에 "마감"이 있고 취소 버튼이 없다. 상담 화면에서 "완료 취소" → "마감한 달이라 바꿀 수 없습니다".
  6. CSV 받기 → `suggestedFilename()`이 `정산-YYYY-MM.csv`.
  7. 마감 취소 → 원장의 취소 버튼이 돌아온다.
  8. 상담 역할(390×844): "정산" 메뉴가 없고 `/settlement`는 홈.
- [ ] **Step 2: 문서를 고친다** — 15절: 만드는 것, 권한, **반영 순서: 0028 → 웹 병합**, 마감한 달에 막히는 작업 세 가지, Edge Function 배포 없음.
- [ ] **Step 3: 전체 확인** — Run: `pnpm verify` · `pnpm db:test` · `pnpm -F @munora/web build` · Expected: 모두 성공(E2E는 lint·typecheck만, 실행은 CI).
- [ ] **Step 4: Commit** — `test(e2e): 월 정산 마감 흐름과 반영 문서`
