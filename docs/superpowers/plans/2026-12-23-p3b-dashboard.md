# p3b 대시보드 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 홈 화면에 확인할 것·오늘/내일 일정·새 상담·매출 차트를 권한에 맞게 보여준다.

**Architecture:** 마이그레이션 `0026`의 보안 정의자 함수 두 개(`dashboard_todo`, `dashboard_sales`)가 권한·업체·시간대를 정한다. 웹은 순수 계산(`lib/dashboard.ts`) → 스토어 → 컴포넌트 두 개 → `HomePage.vue` 순서로 쌓는다. 새 표와 새 의존성은 없다.

**Tech Stack:** Supabase(Postgres, pgTAP), Vue 3.5, Pinia, vitest, Playwright

**Spec:** `docs/superpowers/specs/2026-12-23-p3b-dashboard-design.md`

## Global Constraints

- 매출은 **공급가**(`quote_signatures.snapshot.result.supply`), 기준일은 `consults.done_on`. 삭제된 상담(`deleted_at`)은 모든 항목에서 뺀다.
- "오늘"은 업체 시간대 날짜이고 서버가 정한다. 시험 날짜도 `(now() at time zone 'Asia/Seoul')::date` 기준이다(`current_date` 금지).
- 매출은 `stats`, 이익은 `stats`와 `cost`. 업체는 인자로 받지 않는다.
- 새 npm 의존성 없음. 화면 문구는 `apps/web/src/messages.ts`에만 둔다. `!`(non-null) 금지.
- `supabase status`를 실행하지 않는다. 로컬 스택의 키를 출력·기록하지 않는다. E2E는 CI에서 돈다.
- 원격 push, PR, 병합, 스테이징 DB 반영은 매번 사용자 승인 뒤. `--include-seed`는 원격에 쓰지 않는다.
- 커밋 끝에 `Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>`.
- 모든 작업 뒤에 코드 리뷰(`ecc:code-review`)와 `claude-security` 변경 스캔. `CLAUDE-SECURITY-*` 폴더는 커밋하지 않는다.

## Review Focus

- 매출 합이 int 범위(약 21억)를 넘음 → 그대로 더해진다(Task 1).
- 한 상담에 지난 시공 일정이 두 건 → 두 줄이 겹침 없이 보인다(Task 1: `scheduleId`).
- 1월 초에 지난해 말 완료를 찾음 → ◀로 지난해가 보인다(Task 2).
- 로그아웃·업체 변경 뒤 늦게 온 응답 → 이전 업체의 매출이 남지 않는다(Task 3).
- 직접 입력 원가를 못 읽고 서명한 계약 → 이익 옆에 건수가 보인다(Task 1·2).

---

### Task 1: 서버 함수

**Files:**
- Create: `supabase/migrations/0026_dashboard.sql`
- Test: `supabase/tests/database/27_dashboard.sql`

**Interfaces:**
- Consumes: `public.schedule_list(date, date, uuid, date)`, `private.current_tenant()`, `private.has_perm(text)`, `private.consult_access(uid, tenant, created_by, assignee_id, false)`
- Produces:
  - `public.dashboard_todo() returns jsonb` → `{ today, overdue: [{scheduleId, consultId, customerName, onDate}], unscheduled: [{consultId, customerName}], revisions: [{quoteId, customerName}], expiring: [{quoteId, customerName, expiresAt}], fresh: [{consultId, customerName, createdOn}], schedules: <schedule_list 원소[]> }`. 소속이 없으면 `today`는 null, 목록은 모두 `[]`.
  - `public.dashboard_sales() returns jsonb` → `{ today, days: [{date, count, supply, cost, costMissing}] }`, 날짜 오름차순. `cost` 권한이 없으면 `cost`·`costMissing`은 null.

- [ ] **Step 1: 실패하는 pgTAP 작성** (`27_dashboard.sql`)

머리말과 도우미는 `26_schedule_done.sql`의 방식(`begin; select no_plan(); …; select * from finish(); rollback;`, `tests.make_user`·`as_user`·`as_service`·`make_consult`·`ensure_price_version`)을 따른다. 사용자: `owner`, `c1`·`c2`(counselor), `st`(staff), 다른 업체 `bo`. 도우미:

```sql
create function pg_temp.draft(p_consult uuid) returns uuid language sql as $$
  insert into public.quotes (tenant_id, consult_id, price_list_version_id, input, created_by)
  select c.tenant_id, c.id, tests.ensure_price_version(c.tenant_id),
         '{"doors":[{"w":900}],"areaId":null,"custom":[],"discountPct":0}', c.created_by
  from public.consults c where c.id = p_consult
  returning id
$$;
-- 서명은 그 상담의 작성자 이름으로 한다(다른 업체 상담도 된다)
create function pg_temp.sign(p_quote uuid, p_supply bigint, p_cost bigint default 0, p_custom text default 'none') returns void
language sql as $$
  select public.quote_sign_commit((select q.created_by from public.quotes q where q.id = p_quote), p_quote, 1, '김고객',
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==',
    jsonb_build_object('input', '{}'::jsonb, 'result', jsonb_build_object('supply', p_supply, 'total', p_supply)),
    jsonb_build_object('total', p_cost, 'customCosts', p_custom), '<html></html>', '{"name":"업체"}')
$$;
-- dashboard_todo의 한 목록에서 한 필드만 순서대로
create function pg_temp.pick(p_list text, p_field text) returns text[] language sql as $$
  select coalesce(array_agg(t.e ->> p_field order by t.n), '{}')
  from jsonb_array_elements(public.dashboard_todo() -> p_list) with ordinality t(e, n)
$$;
grant execute on function pg_temp.pick(text, text) to authenticated;
```

시험 상담(`c1` 작성, 따로 적은 것만 예외):

| 이름 | 상태 | 있어야 하는 곳 |
|---|---|---|
| `ov` | 서명, 시공 일정 2일 전·1일 전 | `overdue` 두 줄(2일 전 먼저), `scheduleId` 서로 다름 |
| `td` | 서명, 시공 일정 오늘(`st` 배정) | `overdue`·`unscheduled`에 없음, `schedules`에 있음 |
| `un` | 서명, 시공 일정 하나를 만들었다 취소 | `unscheduled` |
| `c2un` | `c2` 작성, 서명, 일정 없음 | `unscheduled` |
| `rv` | 서명 전, 승인 요청 뒤 `quote_approval_revise` | `revisions` |
| `rs` | 초안 A를 승인 요청→수정 요청, 초안 B를 서명, 일정 없음 | `unscheduled`에 있음. `revisions`에는 없음. `quote_approvals.responded_at = now() + interval '1 hour'`로 바꾸면 A가 있음 |
| `e71`·`e73`·`ePast` | 서명 전, 승인 대기, `expires_at`을 +71h·+73h·−1h로 | `expiring`은 `ePast`, `e71` 순서. `e73` 없음 |
| `f6`·`f7` | 견적안 없음, `created_at`을 업체 날짜 오늘−6·오늘−7 0시로 | `fresh`에 `f6`만 |
| `del`·`cl` | 서명, 시공 일정 1일 전, 각각 `deleted_at`·`status='closed'` | 어디에도 없음 |

(한 트랜잭션 안에서는 `now()`가 같아 `responded_at`과 `signed_at`이 같다. 서명본은 추가 전용이라 `responded_at`을 바꿔서 시험한다.)

역할별 단언:
- `owner`: 위 표 그대로. `unscheduled = {un, rs, c2un}`. 한 트랜잭션이라 `signed_at`이 모두 같으므로 `unscheduled`는 `consultId`를 정렬해 집합으로 비교한다.
- `c1`: `unscheduled = {un, rs}`(집합). `c2`: `unscheduled = {c2un}`, 나머지 알림 `{}`.
- `st`: `overdue`·`unscheduled`·`revisions`·`expiring`·`fresh`가 모두 `{}`, `schedules`의 `consultId`는 `{td}`.
- `ok(not has_function_privilege('anon', 'public.dashboard_todo()', 'execute'))`, `dashboard_sales()`도 같다.

매출 단언. 아래 상담과 `u`는 **알림 단언이 모두 끝난 뒤에** 만든다(알림 목록이 바뀌지 않게). 상담 상태·`done_on`은 postgres 역할에서 직접 바꾼다:

```sql
-- s1: 2026-03-10 1,000,000/600,000 · s2: 2026-03-10 2,000,000/1,500,000 'missing' · s3: 2025-12-31 500,000/100,000 (완료 뒤 closed)
-- big1·big2: 2024-01-01 각 2,000,000,000/0 · sdel: 2026-03-10, 삭제 · 업체 B: 2026-03-10 완료 1건
select tests.as_user(current_setting('t.owner')::uuid);
select is(public.dashboard_sales() -> 'days', $j$[
  {"date":"2024-01-01","count":2,"supply":4000000000,"cost":0,"costMissing":0},
  {"date":"2025-12-31","count":1,"supply":500000,"cost":100000,"costMissing":0},
  {"date":"2026-03-10","count":2,"supply":3000000,"cost":2100000,"costMissing":1}]$j$::jsonb, '사장은 업체 전체');
select tests.as_user(current_setting('t.c1')::uuid);
select throws_ok('select public.dashboard_sales()', 'P0001', 'forbidden', 'stats 없으면 거절');
```
- `c1`에 `perms = '{"stats":true}'` → `days`가 사장과 같다(`c2`·사장이 만든 상담 포함).
- `perms = '{"stats":true,"cost":false}'` → 모든 원소의 `cost`·`costMissing`이 JSON null.
- 완료 흐름: 서명 상담 `u`에 1일 전 시공 일정 → `schedule_done(id, 1)` 뒤 `days`에 그 날짜가 있고 → `schedule_undone(id, 2)` 뒤 없다.

- [ ] **Step 2: 실패 확인**

Docker Desktop을 켠 뒤:
```powershell
pnpm db:start *> $null; $LASTEXITCODE
```
Expected: `0` (출력에는 로컬 키가 있어 버린다)
```powershell
pnpm db:reset
```
```powershell
pnpm db:test
```
Expected: `27_dashboard.sql`만 FAIL (`function public.dashboard_todo() does not exist`)

- [ ] **Step 3: `0026_dashboard.sql` 작성**

`language plpgsql stable security definer set search_path = ''`. 첫머리에 `v_tenant := private.current_tenant()`, `v_today := (now() at time zone t.timezone)::date`. 목록별 조건과 정렬은 설계 §3 표와 그 아래 "정렬" 줄을 그대로 옮긴다. 세부:
- 상담 거름: `c.tenant_id = v_tenant and c.deleted_at is null and private.consult_access(v_uid, c.tenant_id, c.created_by, c.assignee_id, false)`.
- `revisions`: `q.status = 'revision_requested'`, `c.status in ('open','signed')`, 그 견적안의 `status = 'revision'` 승인 행 중 `responded_at`이 가장 늦은 것. `signed`면 그 값이 `signed_quote_id` 서명본의 `signed_at`보다 커야 한다.
- `unscheduled`의 "최근 것"은 서명본 `signed_at`, `revisions`는 `responded_at`, `fresh`는 `created_at` 내림차순.
- `schedules`: `public.schedule_list(v_today, v_today + 1, null, null)`.
- `dashboard_sales`: `if private.has_perm('stats') is not true then raise exception 'forbidden'; end if;`. `done_on is not null`인 상담 → `quote_signatures`(`quote_id = signed_quote_id`) → `quote_signature_costs`를 `done_on`으로 묶는다. 합은 `bigint`: `sum(coalesce((s.snapshot #>> '{result,supply}')::bigint, 0))`, `costMissing`은 `costs ->> 'customCosts' = 'missing'`인 건수.
- 함수 권한은 `0025_schedules.sql` 끝과 같은 방식: `revoke all … from public, anon, authenticated, service_role; grant execute … to authenticated;`

- [ ] **Step 4: 통과 확인**

```powershell
pnpm db:reset
```
```powershell
pnpm db:test
```
Expected: 전부 PASS

- [ ] **Step 5: 커밋**

```powershell
git add supabase/migrations/0026_dashboard.sql supabase/tests/database/27_dashboard.sql; git commit -m "feat(db): 대시보드 함수" -m "Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>"
```

---

### Task 2: 화면 계산과 문구

**Files:**
- Create: `apps/web/src/lib/dashboard.ts`
- Test: `apps/web/src/lib/dashboard.test.ts`
- Modify: `apps/web/src/messages.ts` (`UI.dashboard` 추가, `UI.home.menu: '메뉴'`)

**Interfaces:**
- Consumes: `Schedule`, `byDate`, `monthDay`, `today` (`lib/schedule.ts`)
- Produces:

```ts
export interface DashboardTodo {
  today: string | null
  overdue: { scheduleId: string; consultId: string; customerName: string; onDate: string }[]
  unscheduled: { consultId: string; customerName: string }[]
  revisions: { quoteId: string; customerName: string }[]
  expiring: { quoteId: string; customerName: string; expiresAt: string }[]
  fresh: { consultId: string; customerName: string; createdOn: string }[]
  schedules: Schedule[]
}
export interface SalesDay { date: string; count: number; supply: number; cost: number | null; costMissing: number | null }
export interface Sales { today: string; days: SalesDay[] }
export type SalesView = 'day' | 'month' | 'year'
export interface Period { year: number; month: number }
export interface Totals { count: number; supply: number; profit: number | null; costMissing: number }
export interface Bucket extends Totals { key: string; label: string }

export function periodOf(date: string): Period
export function shiftPeriod(p: Period, view: SalesView, by: number): Period   // day: 달, month: 해, year: 그대로
export function periodTitle(view: SalesView, p: Period): string                // '2026년 3월' | '2026년' | '전체 기간'
export function buckets(days: SalesDay[], view: SalesView, p: Period, today: string): Bucket[]
export function total(list: Bucket[]): Totals
export function shortWon(n: number): string
export function upcoming(list: Schedule[]): Schedule[]                         // 취소 제외, 날짜→시간(미정은 뒤)
export function expiryText(expiresAt: string, now: Date): string
```

- [ ] **Step 1: 실패하는 시험 작성** (`dashboard.test.ts`)

```ts
const TODAY = '2026-12-23'
const DAYS: SalesDay[] = [
  { date: '2025-12-31', count: 1, supply: 500_000, cost: 100_000, costMissing: 0 },
  { date: '2026-03-10', count: 2, supply: 3_000_000, cost: 2_100_000, costMissing: 1 },
]

it('월 보기는 고른 해의 12칸이고 빈 달은 0이다', () => {
  const list = buckets(DAYS, 'month', periodOf(TODAY), TODAY)
  expect(list).toHaveLength(12)
  expect(list[2]).toEqual({ key: '2026-03', label: '3월', count: 2, supply: 3_000_000, profit: 900_000, costMissing: 1 })
  expect(list[0]).toMatchObject({ count: 0, supply: 0, profit: 0 })
  expect(total(list)).toEqual({ count: 2, supply: 3_000_000, profit: 900_000, costMissing: 1 })
})
it('지난해로 옮기면 12월 31일 완료가 보인다', () => {
  const p = shiftPeriod({ year: 2026, month: 1 }, 'month', -1)
  expect(p).toEqual({ year: 2025, month: 1 })
  expect(buckets(DAYS, 'month', p, TODAY)[11]?.supply).toBe(500_000)
})
it('일 보기는 그 달의 날수만큼이고 해를 넘겨 옮긴다', () => {
  expect(buckets(DAYS, 'day', { year: 2026, month: 2 }, TODAY)).toHaveLength(28)
  expect(shiftPeriod({ year: 2026, month: 1 }, 'day', -1)).toEqual({ year: 2025, month: 12 })
})
it('연 보기는 첫 기록의 해부터 올해까지다', () => {
  expect(buckets(DAYS, 'year', periodOf(TODAY), TODAY).map((b) => b.key)).toEqual(['2025', '2026'])
  expect(buckets([], 'year', periodOf(TODAY), TODAY).map((b) => b.key)).toEqual(['2026'])
})
it('원가를 못 보면 이익은 null이다', () => {
  const hidden = DAYS.map((d) => ({ ...d, cost: null, costMissing: null }))
  expect(total(buckets(hidden, 'year', periodOf(TODAY), TODAY))).toEqual({ count: 3, supply: 3_500_000, profit: null, costMissing: 0 })
})
it('큰 금액은 만원으로 줄인다', () => {
  expect([12_400_000, 9_999, -1_234_000, 0].map(shortWon)).toEqual(['1,240만원', '9,999원', '-123만원', '0원'])
})
it('취소한 일정은 빼고 시간 미정은 뒤에 둔다', () => {
  const row = (id: string, atTime: string | null, cancelledAt: string | null = null) =>
    ({ id, onDate: TODAY, atTime, cancelledAt }) as Schedule
  const list = [row('a', null), row('b', '14:00'), row('c', '10:00', '2026-12-23T00:00:00Z')]
  expect(upcoming(list).map((s) => s.id)).toEqual(['b', 'a'])
})
it('지난 승인 링크는 만료됨', () => {
  const now = new Date('2026-12-23T09:00:00+09:00')
  expect(expiryText('2026-12-23T08:00:00+09:00', now)).toBe('만료됨')
  expect(expiryText('2026-12-25T12:00:00+09:00', now)).toBe('12/25 만료')
})
```

- [ ] **Step 2: 실패 확인** — `pnpm vitest run apps/web/src/lib/dashboard.test.ts` → FAIL (`./dashboard` 없음)

- [ ] **Step 3: 문구 추가** (`messages.ts`의 `UI.dashboard`)

```ts
dashboard: {
  todo: '확인할 것',
  overdue: '완료 처리 안 한 시공',
  unscheduled: '시공 일정 없는 계약',
  revisions: '수정 요청',
  expiring: '만료·만료 임박 링크',
  emptyTodo: '확인할 것이 없습니다.',
  schedules: '오늘·내일 일정',
  emptySchedules: '오늘·내일 일정이 없습니다.',
  fresh: '새 상담',
  more: '더 보기',
  loading: '불러오는 중…',
  loadFailed: '할 일을 불러오지 못했습니다.',
  salesFailed: '매출을 불러오지 못했습니다.',
  retry: '다시 시도',
  sales: '매출(공급가)',
  views: { day: '일', month: '월', year: '연' },
  prev: '이전',
  next: '다음',
  allTime: '전체 기간',
  done: (n: number) => `완료 ${n}건`,
  profit: '이익(추정 원가 포함)',
  costMissing: (n: number) => `직접 입력 원가를 추정한 계약 ${n}건`,
  dayLabel: (d: number) => `${d}일`,
  monthLabel: (m: number) => `${m}월`,
  yearLabel: (y: number) => `${y}년`,
  table: '표로 보기',
  period: '기간',
  expired: '만료됨',
  expiresOn: (md: string) => `${md} 만료`,
},
```

- [ ] **Step 4: `lib/dashboard.ts` 구현**

`Bucket.label`은 `dayLabel`·`monthLabel`·`yearLabel`로 만든다. `upcoming`은 `byDate(list)`를 펼친 것이다(취소 제외·정렬이 이미 거기 있다). `profit`은 `days` 중 `cost !== null`이 하나라도 있으면 `supply - cost`, 아니면 null. `shortWon`은 절댓값 1만 이상이면 `Math.round(n / 10_000)`을 `toLocaleString('ko-KR')` + `'만원'`, 아니면 원 단위. 날짜 계산은 `lib/schedule.ts`처럼 `'YYYY-MM-DD'` 글자와 UTC로 한다.

- [ ] **Step 5: 통과 확인** — `pnpm vitest run apps/web/src/lib/dashboard.test.ts apps/web/src/messages.test.ts` → PASS

- [ ] **Step 6: 커밋** — `git add apps/web/src/lib/dashboard.ts apps/web/src/lib/dashboard.test.ts apps/web/src/messages.ts` · `feat(web): 대시보드 계산과 문구`

---

### Task 3: 스토어

**Files:**
- Create: `apps/web/src/stores/dashboard.ts`
- Test: `apps/web/src/stores/dashboard.test.ts`

**Interfaces:**
- Consumes: `DashboardTodo`, `Sales` (Task 2), RPC 이름 `dashboard_todo`·`dashboard_sales` (Task 1)
- Produces: `useDashboard()` → `{ todo: DashboardTodo | null, sales: Sales | null, todoError: string, salesError: string, loadingTodo: boolean, loadingSales: boolean, loadTodo(): Promise<void>, loadSales(): Promise<void> }`

- [ ] **Step 1: 실패하는 시험 작성**

`stores/schedules.test.ts`의 `supabase` 목과 `signIn()`을 그대로 쓴다.

```ts
it('두 함수를 인자 없이 따로 읽는다')            // calls('dashboard_todo') → [undefined], calls('dashboard_sales') → [undefined]
it('매출이 실패해도 할 일은 남는다')              // sales=fail('forbidden') → salesError === ERROR_MESSAGES.forbidden, todo !== null, todoError === ''
it('다시 읽다 실패하면 이전 값을 지우지 않는다')   // todo 유지, todoError에 문구
it('사용자가 바뀌면 비운다')                      // session.user.id 변경 → todo, sales === null
it('업체가 바뀐 뒤 늦게 온 응답은 버린다')         // 미해결 promise로 loadSales → membership.tenantId='t2' → resolve → sales === null
```

- [ ] **Step 2: 실패 확인** — `pnpm vitest run apps/web/src/stores/dashboard.test.ts` → FAIL

- [ ] **Step 3: 구현**

`stores/schedules.ts`의 `reset`·두 `watch`·`seq`·`reportNetwork`·`messageFor` 방식을 따른다. 순번은 할 일과 매출이 따로 가진다(하나가 다른 하나의 응답을 버리지 않게).

- [ ] **Step 4: 통과 확인** — 같은 명령 → PASS

- [ ] **Step 5: 커밋** — `feat(web): 대시보드 스토어`

---

### Task 4: 홈 화면

**Files:**
- Create: `apps/web/src/components/dashboard/TodoList.vue`, `apps/web/src/components/dashboard/SalesChart.vue`, `e2e/dashboard.e2e.ts`
- Modify: `apps/web/src/pages/HomePage.vue`, `docs/superpowers/plans/2026-12-03-saas-roadmap.md`

**Interfaces:**
- Consumes: `useDashboard()`(Task 3), `lib/dashboard.ts`(Task 2), `session.membership.can.stats`
- Produces: `<TodoList :todo="DashboardTodo" />`, `<SalesChart :sales="Sales" />`

- [ ] **Step 1: E2E 작성** (`dashboard.e2e.ts`, `schedule.e2e.ts`의 준비 방식)

```
dialog는 모두 accept. owner = prepareOwner(), crew = addMember(owner, 'staff', 'E2E 시공')
1. owner: signIn → newConsult('대시고객') → newQuoteWithDoor → 서명(schedule.e2e.ts 1단계와 같다)
2. goto('/') → region '확인할 것' 안에 '시공 일정 없는 계약'과 '대시고객'
3. owner.rpc('schedule_save', { p_id: null, p_version: null, p_consult, p_kind: 'install', p_on: <서울 어제>, p_at: null, p_memo: '', p_crew: [] })
   같은 방식으로 p_kind: 'measure', p_on: <서울 오늘>, p_crew: [crew.userId]
4. reload → '완료 처리 안 한 시공' 있음, '시공 일정 없는 계약' 없음 → region '확인할 것' 안의 '대시고객' 링크(같은 이름이 오늘 일정에도 있다) → URL이 /consults/<id>
5. region '일정'의 '시공 완료' → '완료했습니다.' → goto('/') → '확인할 것이 없습니다.'가 보일 때까지 기다린다(읽기 전의 빈 화면으로 통과하지 않게) → '완료 처리 안 한 시공' 없음
6. region '매출(공급가)'에서 '연' → '표로 보기' → 표에 `${supply.toLocaleString('ko-KR')}원`
   (supply는 owner.get('/rest/v1/quote_signatures?select=snapshot')의 snapshot.result.supply)
7. crew(새 context, 390×844, ko-KR, Asia/Seoul): signIn → region '오늘·내일 일정'에 '대시고객';
   region '매출(공급가)' count 0, '확인할 것이 없습니다.' 보임, main에 /[\d,]+원/ 없음
```

E2E는 CI에서 돈다(로컬 키가 필요하다). 여기서는 `pnpm typecheck`와 `pnpm lint`로 확인한다.

- [ ] **Step 2: `TodoList.vue`**

- `<section aria-labelledby>` 세 개: 확인할 것 / 오늘·내일 일정 / 새 상담. 제목은 `<h2>`.
- 확인할 것은 항목이 있는 종류만 `<h3>제목 (건수)</h3>` + 목록. 모두 비면 `emptyTodo`.
- 종류마다 5건, 더 있으면 `더 보기` 버튼으로 전부 펼친다.
- 한 줄은 전체가 `RouterLink`(높이 44px 이상): 지난 시공·일정 없는 계약·새 상담 → `/consults/:id`, 수정 요청·링크 → `/quotes/:id`, 일정 → `/schedule`.
- `key`: 지난 시공은 `scheduleId`. 고객 이름이 비면 `UI.schedule.unnamed`.
- 지난 시공은 `monthDay(onDate)`, 링크는 `expiryText(expiresAt, new Date())`를 옆에 적는다. 일정은 `upcoming()` 결과를 `M/D HH:MM 종류 고객`으로, 완료한 것은 `UI.schedule.doneMark`.
- 새 상담이 없으면 그 영역은 그리지 않는다.

- [ ] **Step 3: `SalesChart.vue`**

- `<section aria-labelledby>` 제목 `매출(공급가)`. 보기 전환은 기존 `.segmented`(열 3개)와 `aria-pressed`. 처음은 월, `periodOf(sales.today)`.
- ◀ ▶(`aria-label` 이전/다음)와 `periodTitle`. 연 보기에서는 ◀ ▶를 감춘다.
- 큰 금액 `shortWon(total.supply)` · `done(count)`. `profit !== null`이면 이익 줄, `costMissing > 0`이면 건수.
- 차트: 라이브러리와 SVG 없이, 칸마다 `<button>` 하나(칸 전체가 누르는 곳, `aria-label`에 기간·금액·건수) 안에 높이 `supply / 최댓값 %`의 막대 `<span>`. 색 `#101c2e`, 고른 칸 `#7d6451`, 칸 사이 2px, 위 모서리 4px. 전역 `button` 스타일은 scoped로 덮는다(`padding: 0`, `min-width: 0`, `margin: 0` — 안 덮으면 375px에서 31칸이 넘친다). 0인 칸은 막대 없음.
- 막대 아래 눈금 글자(`aria-hidden`): 월 보기는 1~12, 연 보기는 모든 해, 일 보기는 1·5·10·15·20·25·30. 차트 위에 최댓값을 `shortWon`으로 적는다.
- 누르거나 올린 칸의 `label · 금액원 · n건`을 차트 아래 한 줄(`aria-live="polite"`)에 보인다.
- `<details><summary>표로 보기</summary>` 안에 `<table>`: 기간, 매출, 건수, (이익). 금액은 원 단위.

- [ ] **Step 4: `HomePage.vue`**

- `<main class="quote-page">`: 머리(`h1` 업체명 `tabindex="-1"`, 내 역할) → 본문 → `<nav aria-label="메뉴">`(지금의 링크와 로그아웃 그대로, 문구 변경 없음).
- 본문은 한 열, `min-width: 768px`에서 두 열(왼쪽 `TodoList`, 오른쪽 `SalesChart`). `stats`가 없으면 한 열이고 `loadSales`를 부르지 않는다.
- `session.membership?.tenantId`를 `immediate`로 보고 `loadTodo()`, `can.stats`면 `loadSales()`.
- 영역별로: 처음 읽는 중이면 `loading`, 오류면 `role="alert"`에 `loadFailed`/`salesFailed`와 `다시 시도` 버튼. 메뉴는 항상 보인다.

- [ ] **Step 5: 검증**

```powershell
pnpm verify
```
Expected: exit 0
```powershell
pnpm -F @munora/web build
```
Expected: exit 0

화면 확인: 로컬 스택이 켜져 있으면 `.claude/launch.json`의 dev 서버를 `preview_start`로 띄워 375px·768px·데스크톱에서 넘침, 키보드 이동, 콘솔 오류를 본다. 로그인은 사용자가 하거나 시드의 로컬 시험 계정만 쓴다. 못 보면 그 사실을 보고한다.

- [ ] **Step 6: 로드맵과 커밋**

로드맵의 p3b 줄을 "구현 완료(병합 전)"으로 고친다.

```powershell
git add apps/web/src/components/dashboard apps/web/src/pages/HomePage.vue e2e/dashboard.e2e.ts docs/superpowers/plans/2026-12-03-saas-roadmap.md; git commit -m "feat(web): 홈 대시보드" -m "Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>"
```

---

## 마무리 (승인이 필요한 것)

1. 리뷰·스캔 → 지적 수정.
2. push와 PR → CI(`db`, `edge`의 E2E) 통과 확인.
3. 스테이징에 `0026` 반영(`db push --linked`, 먼저 `--dry-run`으로 `0026`만인지 확인) → 병합. Edge Function 배포는 없다. **웹 병합보다 DB 반영이 먼저다**(반대면 홈 화면이 함수 없음 오류를 낸다). PR 미리보기도 같은 DB라 반영 전에는 대시보드가 오류다.
