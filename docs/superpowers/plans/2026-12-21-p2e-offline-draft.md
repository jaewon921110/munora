# p2e 오프라인 초안 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 앱을 켠 채로 연결이 끊겨도 같은 상담의 견적안들을 끝까지 고치고, 연결이 돌아오면 서버에 올라가게 한다.

**Architecture:** 견적 편집 스토어의 `Rec`(값 + 마지막 저장 기준선)을 그대로 IndexedDB 초안으로 저장하고, 올리기는 기존 `saveRec`을 같은 직렬 큐에서 다시 태운다. 견적안 이동에 필요한 읽기는 메모리(Pinia)에만 두고 네트워크 오류 때 대신 쓴다.

**Tech Stack:** Vue 3.5, Pinia, vitest, Playwright(CI 전용), 브라우저 IndexedDB. 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-18-p2e-offline-draft-design.md`

## Global Constraints

- 브랜치 `feat/p2e-offline-draft`에서 작업한다(`main`에 직접 커밋하지 않는다). 푸시·PR·병합은 사용자 승인 뒤에만.
- 클라이언트만 바꾼다. DB·RLS·Edge Function·원격 프로젝트는 건드리지 않는다.
- 새 의존성을 넣지 않는다.
- 기존 저장 의미(`version` 낙관적 동시성, 직렬 큐, `epoch`/`loadSeq` 보호)를 깨지 않는다. 기존 `quoteEditor.test.ts`는 계속 통과해야 한다.
- 원가는 `session.membership.can.cost`가 아니면 읽지도 저장하지도 표시하지도 않는다.
- UI 문구는 `apps/web/src/messages.ts`의 `UI`에 둔다.
- IndexedDB에 넣는 값은 `JSON.parse(JSON.stringify(x))`로 평범한 객체로 바꾼다(Vue 반응형 프록시는 저장이 실패한다).
- 로컬에서 E2E를 돌리지 않는다. `supabase status`를 실행하지 않는다. E2E는 CI에서만.
- 커밋 메시지 끝: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`
- 각 Task 끝의 확인 명령: `pnpm verify` 통과.

## 설계에서 달라지는 점 (구현 전 확정)

- 탭 닫기 경고 문구는 브라우저가 무시한다. 기본 경고창을 그대로 쓰고, 설계 7.10의 안내 문구는 화면 상단에 상시 표시한다(설계 문서에 반영).
- 서버의 가격표 버전이 초안과 다르면 "내 것으로 덮어쓰기"를 내지 않는다(서버 값만). 저장 경로가 `input`만 쓰므로 새 가격표에 없는 옵션을 되돌려 쓰게 되기 때문이다. **사용자 확인 대상.**
- `NoMembershipPage`·`InviteAcceptPage`의 `signOut`은 초안을 지우지 않는다(사용자 id 키라 다른 사용자에게 보이지 않는다). 확인을 거쳐 지우는 곳은 `HomePage` 로그아웃뿐이다.

## Review Focus

1. 한 시간 넘게 끊겨 토큰 갱신이 실패하는 중에 견적안을 옮긴다 → 서버를 기다리지 않고 바로 사본으로 열린다. (Task 4 테스트)
2. 저장 공간이 차거나 IndexedDB가 도중에 실패한다 → "보관 불가"를 알리고 나갈 때 다시 확인한다. (Task 2 테스트)
3. `online` 이벤트와 재시도 간격이 동시에 올리기를 시작한다 → 서버 쓰기는 한 번. (Task 5 테스트)
4. 올리는 도중 로그아웃·사용자 전환 → 이전 사용자의 초안은 더 쓰지 않는다. (Task 5 테스트)
5. 올리기를 기다리는 견적을 그 순간 화면에서 연다 → 같은 큐를 지나므로 가짜 충돌이 나지 않는다. (Task 5 테스트)

## File Structure

| 파일 | 책임 |
|---|---|
| `apps/web/src/lib/connection.ts` (신규) | 오프라인 판단 |
| `apps/web/src/lib/draftBackend.ts` (신규) | IndexedDB·메모리 저장 뒷단 |
| `apps/web/src/stores/drafts.ts` (신규) | 초안 읽기·쓰기·rev·사용자 격리 |
| `apps/web/src/stores/offlineCache.ts` (신규) | 상담 단위 메모리 사본 |
| `apps/web/src/stores/quoteEditor.ts` | 초안 쓰기·복구·충돌 선택·올리기 |
| `apps/web/src/stores/consults.ts` | 사본 채우기, 오프라인 열기 |
| `apps/web/src/App.vue` | 올리기 시작 시점, 화면 코드 미리 받기 |
| `apps/web/src/pages/QuotePage.vue`, `ConsultPage.vue`, `HomePage.vue`, `components/consult/PhotoViewer.vue` | 상태 표시·버튼 막기·로그아웃 확인 |
| `apps/web/src/messages.ts` | `UI.offline` |
| `e2e/offline.e2e.ts` (신규) | 오프라인 시나리오 |

---

### Task 1: 연결 상태

**Files:**
- Create: `apps/web/src/lib/connection.ts`, `apps/web/src/lib/connection.test.ts`

**Interfaces:**
- Produces:
  - `offline: ComputedRef<boolean>` — `navigator` 오프라인이거나 마지막 요청이 네트워크 오류
  - `isNetworkError(e: unknown): boolean` — `messageFor(e) === NETWORK_ERROR`
  - `reportNetwork(error: unknown): void` — `null`이면 성공, 네트워크 오류면 오프라인, 그 밖의 오류면 상태 유지
  - `isNavigatorOffline(): boolean` — 호출 시점의 `navigator.onLine === false`
  - `resetConnection(): void` — 시험용
  - `within<T>(p: PromiseLike<T>, ms = 8000): Promise<T>` — 시간 안에 안 끝나면 `{ message: 'TypeError: timeout' }`로 거절한다(`messageFor`가 네트워크 오류로 분류한다). 와이파이는 잡히는데 인터넷이 안 될 때 요청이 오래 매달리기 때문이다.

- [ ] **Step 1: 브랜치 만들기**

Run: `git switch -c feat/p2e-offline-draft`
Expected: `Switched to a new branch 'feat/p2e-offline-draft'` (설계 문서와 계획 파일은 미커밋 상태로 따라온다)

- [ ] **Step 2: 설계·계획 커밋**

```bash
git add docs/superpowers/specs/2026-12-18-p2e-offline-draft-design.md docs/superpowers/plans/2026-12-21-p2e-offline-draft.md
git commit -m "docs: p2e 오프라인 초안 설계·계획"
```

- [ ] **Step 3: 실패하는 시험 작성** (`connection.test.ts`)

```ts
const NET = { message: 'TypeError: Failed to fetch' }
beforeEach(() => resetConnection())

it('네트워크 오류만 오프라인으로 본다', () => {
  expect(isNetworkError(NET)).toBe(true)
  expect(isNetworkError({ code: 'not_found' })).toBe(false)
  reportNetwork({ code: '42501' })
  expect(offline.value).toBe(false)
  reportNetwork(NET)
  expect(offline.value).toBe(true)
  reportNetwork(null)
  expect(offline.value).toBe(false)
})

it('시간 초과는 네트워크 오류다', async () => {
  vi.useFakeTimers()
  const p = within(new Promise(() => {}), 8000).catch((e: unknown) => e)
  await vi.advanceTimersByTimeAsync(8000)
  expect(isNetworkError(await p)).toBe(true)
  vi.useRealTimers()
})
```

- [ ] **Step 4: 실패 확인** — Run: `pnpm vitest run apps/web/src/lib/connection.test.ts` · Expected: FAIL (모듈 없음)
- [ ] **Step 5: 구현** — `window`가 있을 때만 `online`(unreachable 해제)·`offline` 리스너를 단다. `navigator.onLine`이 `undefined`인 환경(Node)은 온라인.
- [ ] **Step 6: 통과 확인 후 커밋** — Run: 같은 명령 · Expected: PASS · `git commit -m "feat(web): 연결 상태 판단"`

---

### Task 2: 초안 저장소

**Files:**
- Create: `apps/web/src/lib/draftBackend.ts`, `apps/web/src/stores/drafts.ts`, `apps/web/src/stores/drafts.test.ts`

**Interfaces:**
- Produces (`draftBackend.ts`):
```ts
export interface Draft {
  userId: string; tenantId: string
  head: QuoteHead                  // quoteEditor의 QuoteHead (id, quoteNo, consultId, status, version, priceListVersionId)
  input: QuoteInput
  costs: Costs                     // 원가 권한이 없으면 []
  savedJson: string; savedCustom: string; savedCosts: Costs
  blocked: null | 'conflict' | 'locked' | 'deleted'
  rev: number; updatedAt: number
}
export type DraftData = Omit<Draft, 'rev' | 'updatedAt'>
export interface DraftBackend {
  get(key: string): Promise<Draft | undefined>
  all(): Promise<Draft[]>
  // 한 트랜잭션에서 읽고 쓴다. next가 undefined면 그대로, null이면 지운다.
  update(key: string, next: (prev: Draft | undefined) => Draft | null | undefined): Promise<void>
}
export function memoryBackend(): DraftBackend
export function idbBackend(): DraftBackend | null   // DB 'doorflow-drafts', 저장소 'quotes', 버전 1. indexedDB가 없으면 null
```
- Produces (`drafts.ts`, `useDrafts` Pinia store, 키 `${userId}:${quoteId}`):
  - `available: Ref<boolean>`, `list: Ref<Draft[]>` (현재 사용자·업체의 초안)
  - `use(backend: DraftBackend | null): void`
  - `put(d: DraftData): Promise<'ok' | 'stale' | 'unavailable'>`
  - `get(userId, quoteId): Promise<Draft | null>`
  - `remove(userId, quoteId): Promise<void>`
  - `refresh(userId, tenantId): Promise<Draft[]>`
  - `removeAll(userId): Promise<void>`
  - 모든 작업은 호출 순서대로 하나씩 실행한다. 기본 backend는 `idbBackend()`.
  - "이 탭이 본 rev"는 `get()`과 성공한 `put()`만 기록한다. `refresh()`는 기록하지 않는다(주기적 목록 갱신이 다른 탭의 쓰기를 가리지 않게).

- [ ] **Step 1: 실패하는 시험 작성** (`draft(over)`는 `userId 'u1'`, `tenantId 't1'`, `head.id 'q1'`인 `DraftData`를 만드는 도우미)

```ts
it('넣은 초안을 평범한 객체로 돌려준다', async () => {
  const s = store(memoryBackend())
  expect(await s.put({ ...draft(), input: reactive(emptyInput()) })).toBe('ok')
  const got = await s.get('u1', 'q1')
  expect(() => structuredClone(got)).not.toThrow()
  expect(got?.rev).toBe(1)
})

it('다른 탭이 먼저 쓴 줄은 stale', async () => {
  const b = memoryBackend()
  const a = store(b)
  await a.put(draft())
  const other = store(b)          // 새 pinia
  expect(await other.put(draft())).toBe('stale')
  await other.get('u1', 'q1')
  expect(await other.put(draft())).toBe('ok')
  expect(await a.put(draft())).toBe('stale')
})

it('목록과 전체 삭제는 사용자·업체별', async () => {
  const s = store(memoryBackend())
  await s.put(draft())
  await s.put(draft({ userId: 'u2', head: { ...draft().head, id: 'q2' } }))
  expect((await s.refresh('u1', 't1')).map((d) => d.head.id)).toEqual(['q1'])
  expect(await s.refresh('u1', 't2')).toEqual([])
  await s.removeAll('u1')
  expect((await s.refresh('u2', 't1'))).toHaveLength(1)
})

it('저장이 실패하면 unavailable이고 available이 꺼진다', async () => {
  const b = memoryBackend()
  b.update = () => Promise.reject(new Error('QuotaExceededError'))
  const s = store(b)
  expect(await s.put(draft())).toBe('unavailable')
  expect(s.available).toBe(false)
})

it('backend가 없으면 unavailable', async () => {
  const s = store(null)
  expect(await s.put(draft())).toBe('unavailable')
  expect(await s.get('u1', 'q1')).toBeNull()
})
```

- [ ] **Step 2: 실패 확인** — Run: `pnpm vitest run apps/web/src/stores/drafts.test.ts` · Expected: FAIL
- [ ] **Step 3: 구현** — rev 비교는 `backend.update` 콜백 안에서 한다: `prev`가 있고 `prev.rev`가 이 탭이 마지막으로 본 값과 다르면 `undefined`(그대로)를 돌려주고 `'stale'`. 성공한 put은 다시 `available = true`. `list`는 `put`/`remove`/`refresh` 뒤에 맞춘다.
- [ ] **Step 4: 통과 확인 후 커밋** — `git commit -m "feat(web): 견적 초안 저장소"`

---

### Task 3: 편집기의 초안 쓰기·복구·충돌 선택

**Files:**
- Modify: `apps/web/src/stores/quoteEditor.ts`
- Test: `apps/web/src/stores/quoteEditor.test.ts` (기존 harness에 `describe('초안')` 추가)

**Interfaces:**
- Consumes: `useDrafts`, `memoryBackend`, `reportNetwork`
- Produces (`useQuoteEditor`에 추가):
  - `draftSafe: Ref<boolean>` — 화면 견적의 마지막 편집이 초안에 `'ok'`로 들어갔다(또는 저장할 것이 없다)
  - `conflictKind: Ref<null | 'conflict' | 'locked'>`
  - `canKeepMine: ComputedRef<boolean>` — `conflictKind === 'conflict'`이고 서버 가격표 버전이 초안과 같다
  - `resolveMine(): Promise<boolean>`, `resolveTheirs(): Promise<void>`
  - `readStored` 결과에 `status: string` 추가

동작 규칙:
- `change()`와 서버 쓰기가 성공할 때마다 `drafts.put`(원가 권한이 없으면 `costs: []`). 저장할 것이 없어지면 `drafts.remove`. 검사와 `remove` 호출 사이에는 `await`를 두지 않는다.
- `put`이 `'stale'`이면 `markConflict`. `markConflict`는 초안에 `blocked: 'conflict'`를 남긴다.
- `saveRec`의 catch에서 `reportNetwork(e)`, 성공 경로에서 `reportNetwork(null)`.
- 원가 충돌: `saveRec`이 `writeCosts`를 부르기 전에 서버의 `quote_costs.custom`을 읽어 `fitCosts(…, snap.custom.length)`한 값이 `base`와도 `costsNow`와도 다르면 `markConflict`하고 쓰지 않는다. 원가는 `version`을 올리지 않아서, 오래 끊긴 뒤에는 다른 기기의 원가를 덮어쓸 수 있다. (`costsNow`와 같으면 응답만 잃은 내 쓰기다.) 원가를 쓸 때의 호출 순서를 그대로 단언하는 기존 시험이 있으면 읽기 한 번을 더해 고친다.
- `load()`가 서버 행을 읽은 뒤 초안이 있으면:
  1. 초안이 `blocked`가 아니고 `version`·가격표 버전이 같다 → 초안 값과 기준선으로 `Rec`을 만들고 `state='dirty'`, 저장 예약.
  2. 서버 입력(원가 제외)이 초안과 같고 가격표도 같고 `draft` 상태다 → 입력은 이미 올라갔다. 원가도 같으면 초안 삭제, 다르면 원가만 초안 값으로 두고 `dirty`.
  3. 가격표 버전이 다르다 → 서버 값을 보이고 충돌 상태(초안은 남긴다).
  4. 그 밖 → 초안 값을 보이고 충돌 상태. 서버 `status !== 'draft'`면 `conflictKind='locked'`.
- `resolveMine`: 서버 행·원가를 다시 읽어 `head.version`과 기준선(`savedJson`, `savedCustom`, `savedCosts`)을 서버 값으로 바꾸고 `conflict=false`, `flush()`.
- `resolveTheirs`: 초안을 지우고 `load(id)`.

- [ ] **Step 1: 실패하는 시험 작성**

```ts
const NET = { message: 'TypeError: Failed to fetch' }
const goOffline = () => {
  h.respond = () => ({ data: null, error: NET })
  h.rpcRespond = () => ({ data: null, error: NET })
}
// goOnline(): beforeEach의 기본 h.respond/h.rpcRespond로 되돌린다
const drafts = () => useDrafts().refresh('u1', 't1')

describe('초안', () => {
  it('change는 서버 저장 전에 초안을 남긴다', async () => {
    const { store } = await openWithDrafts()   // useDrafts().use(backend) 뒤 openQuote
    store.change((i) => { i.discountPct = 3 })
    await settle()
    expect((await drafts())[0]).toMatchObject({ head: { id: 'q1', version: 1 }, input: { discountPct: 3 } })
    expect(updates('quotes')).toHaveLength(0)
    expect(store.draftSafe).toBe(true)
  })

  it('저장이 끝나면 초안을 지운다', async () => {
    const { store } = await openWithDrafts()
    store.change((i) => { i.discountPct = 3 })
    expect(await store.flush()).toBe(true)
    expect(await drafts()).toEqual([])
  })

  it('끊긴 저장은 초안에 남고 오프라인이 된다', async () => {
    const { store } = await openWithDrafts()
    goOffline()
    store.change((i) => { i.discountPct = 3 })
    expect(await store.flush()).toBe(false)
    expect(store.state).toBe('error')
    expect(offline.value).toBe(true)
    expect(await drafts()).toHaveLength(1)
  })

  it('다시 열면 같은 version의 초안을 올린다', async () => {
    const { store, reopen } = await openWithDrafts()
    goOffline()
    store.change((i) => { i.discountPct = 3 })
    await store.flush()
    goOnline()
    const again = await reopen()               // 새 pinia, 같은 backend, load('q1')
    expect(again.input.discountPct).toBe(3)
    await vi.advanceTimersByTimeAsync(1000)
    await settle()
    expect(payloadOf(updates('quotes').at(-1)!).input).toMatchObject({ discountPct: 3 })
    expect(await drafts()).toEqual([])
  })

  it('서버가 바뀌었으면 덮어쓰지 않고 충돌로 내 값을 보인다', async () => {
    const again = await conflictSetup()        // 끊긴 채 3으로 고친 뒤 dbVersion=5, dbInput.discountPct=9, 다시 열기
    expect(again.state).toBe('conflict')
    expect(again.conflictKind).toBe('conflict')
    expect(again.input.discountPct).toBe(3)
    await vi.advanceTimersByTimeAsync(2000)
    expect(updates('quotes').filter((c) => eqOf(c, 'version') === 5)).toHaveLength(0)
  })

  it('resolveMine은 최신 version 위에 내 값을 쓴다', async () => {
    const again = await conflictSetup()
    h.calls.length = 0
    expect(await again.resolveMine()).toBe(true)
    expect(eqOf(updates('quotes')[0], 'version')).toBe(5)
    expect(payloadOf(updates('quotes')[0]).input).toMatchObject({ discountPct: 3 })
    expect(await drafts()).toEqual([])
  })

  it('resolveTheirs는 초안을 버리고 서버 값을 보인다', async () => {
    const again = await conflictSetup()
    await again.resolveTheirs()
    expect(again.input.discountPct).toBe(9)
    expect(again.state).toBe('saved')
    expect(await drafts()).toEqual([])
  })

  it('다른 탭이 초안을 먼저 썼으면 충돌', async () => {
    const { store, backend } = await openWithDrafts()
    goOffline()
    store.change((i) => { i.discountPct = 3 })
    await settle()
    await backend.update('u1:q1', (p) => ({ ...p!, rev: p!.rev + 1 }))
    store.change((i) => { i.discountPct = 4 })
    await settle()
    expect(store.state).toBe('conflict')
  })

  it('다른 기기가 원가만 바꿨으면 덮어쓰지 않고 충돌', async () => {
    const { store } = await openWithDrafts()   // 열 때 dbCosts = [1000]
    dbCosts = [5000]
    store.change((_i, c) => { c[0] = 7000 })
    expect(await store.flush()).toBe(false)
    expect(store.state).toBe('conflict')
    expect(updates('quote_costs')).toHaveLength(0)
  })

  it('원가 권한이 없으면 초안에 원가를 넣지 않는다', async () => {
    const { store } = await openWithDrafts({ can: { ...ALL, cost: false } as never })
    store.change((i) => { i.discountPct = 3 })
    await settle()
    expect((await drafts())[0].costs).toEqual([])
  })
})
```

- [ ] **Step 2: 실패 확인** — Run: `pnpm vitest run apps/web/src/stores/quoteEditor.test.ts` · Expected: 새 시험만 FAIL
- [ ] **Step 3: 구현** — 위 규칙대로. `saveRec`이 `doc`을 쓰지 않으므로 인자 타입을 `Omit<Rec, 'doc'>`로 바꾼다(Task 5에서 초안만으로 부른다).
- [ ] **Step 4: 통과 확인 후 커밋** — `git commit -m "feat(web): 견적 초안 저장·복구·충돌 선택"`

---

### Task 4: 상담 단위 메모리 사본

**Files:**
- Create: `apps/web/src/lib/quoteRows.ts` (`QUOTE_COLS`, `QuoteDbRow`, `VersionRpc`를 `quoteEditor.ts`·`consults.ts`에서 옮긴다), `apps/web/src/stores/offlineCache.ts`
- Modify: `apps/web/src/stores/quoteEditor.ts`, `apps/web/src/stores/consults.ts`
- Test: `apps/web/src/stores/quoteEditor.test.ts`

**Interfaces:**
- Consumes: `isNetworkError`, `isNavigatorOffline`, `reportNetwork`
- Produces (`useOfflineCache`):
```ts
interface CachedQuoteRow extends QuoteDbRow { created_at: string; quote_approvals: ApprovalDbRow[] | null }
prefetch(consultId: string): Promise<void>                 // 실패는 삼킨다(온라인 화면에 영향 없음)
quote(quoteId: string): { row: CachedQuoteRow; consult: ConsultRow; doc: PriceList; current: VersionRpc | null; costs: Costs } | null
consult(consultId: string): { consult: ConsultRow; quotes: CachedQuoteRow[]; docs: Map<string, PriceList>; members: Member[] } | null
putQuote(head: QuoteHead, input: QuoteInput, costs: Costs): void   // 편집·저장 결과를 사본에 반영
setMembers(consultId: string, members: Member[]): void
```
- `prefetch`는 상담 1행, 견적안 전부(`QUOTE_COLS` + `created_at, quote_approvals(status, expires_at, created_at, note)`), 가격표 버전마다 `price_list_version_for_quote` 1번, `price_list_current`, 원가 권한이 있을 때만 `quote_costs`(`quote_id, custom`, `.in`)를 읽는다.
- 사용자·업체가 바뀌면 비운다(`consults` 스토어의 watch와 같은 방식, `epoch`로 늦은 응답 버림).
- 호출 시점: `consults.open` 성공 뒤와 `quoteEditor.load` 성공 뒤(기다리지 않는다).
- `quoteEditor.load`: `offline.value || isNavigatorOffline()`이고 사본이 있으면 서버를 부르지 않고, 앞의 `flush()`도 기다리지 않는다. 그 밖에는 서버를 읽고(사본이 있으면 `within(…)`으로 감싼다), `isNetworkError`면 사본을 쓴다. 다른 오류는 지금처럼 `clearView()`. 앞의 `flush()`(와 Task 5의 올리기 대기)도 `within`으로 감싸고, 시간 초과면 `reportNetwork` 후 계속 연다.
- `consults.open`: 같은 규칙. 사본에서 `current`·`quotes`·`members`를 채우고 `error`를 비워 둔다. 견적안 행 만들기는 `readQuotes`와 함께 쓰는 함수 하나로 뽑는다(서명본 합계는 사본에 없으므로 `null`).

- [ ] **Step 1: 실패하는 시험 작성** — `defaultRespond`에 목록 응답을 더한다: `quotes` select(단건·update 아님)는 `q1`·`q2` 두 행(`created_at`, `quote_approvals: []`), `quote_costs` `.in`은 `[]`.

```ts
describe('오프라인 사본', () => {
  it('미리 읽은 뒤 끊겨도 다른 견적안을 연다', async () => {
    const { store } = await openWithDrafts()
    await useOfflineCache().prefetch('c1')
    goOffline()
    await store.load('q2')
    expect(store.quote).toMatchObject({ id: 'q2', version: 1 })
    expect(store.error).toBe('')
  })

  it('고친 값은 견적안을 오가도 남는다', async () => {
    const { store } = await openWithDrafts()
    await useOfflineCache().prefetch('c1')
    goOffline()
    store.change((i) => { i.discountPct = 3 })
    await store.load('q2')
    await store.load('q1')
    expect(store.input.discountPct).toBe(3)
    expect(store.state).not.toBe('conflict')
  })

  it('navigator가 오프라인이면 서버를 부르지 않는다', async () => {
    const { store } = await openWithDrafts()
    await useOfflineCache().prefetch('c1')
    vi.stubGlobal('navigator', { onLine: false })
    h.calls.length = 0
    h.rpc.mockClear()
    await store.load('q2')
    expect(h.calls).toHaveLength(0)
    expect(h.rpc).not.toHaveBeenCalled()
    expect(store.quote?.id).toBe('q2')
    vi.unstubAllGlobals()
  })

  it('응답이 없으면 8초 뒤 사본으로 연다', async () => {
    const { store } = await openWithDrafts()
    await useOfflineCache().prefetch('c1')
    h.respond = () => new Promise(() => {})
    const p = store.load('q2')
    await vi.advanceTimersByTimeAsync(8000)
    await p
    expect(store.quote?.id).toBe('q2')
    expect(offline.value).toBe(true)
  })

  it('네트워크 오류가 아니면 사본을 쓰지 않는다', async () => {
    const { store } = await openWithDrafts()
    await useOfflineCache().prefetch('c1')
    h.respond = () => ({ data: null, error: { code: '42501' } })
    await store.load('q2')
    expect(store.quote).toBeNull()
  })

  it('원가 권한이 없으면 원가를 읽지 않는다', async () => {
    signIn({ can: { ...ALL, cost: false } as never })
    await useOfflineCache().prefetch('c1')
    expect(h.calls.filter((c) => c.table === 'quote_costs')).toHaveLength(0)
  })

  it('끊겨도 상담 화면을 사본으로 연다', async () => {
    signIn()
    await useOfflineCache().prefetch('c1')
    goOffline()
    const consults = useConsults()
    await consults.open('c1')
    expect(consults.current?.customerName).toBe('홍길동')
    expect(consults.quotes.map((q) => q.id)).toEqual(['q1', 'q2'])
    expect(consults.quotes[0].total).not.toBeNull()
    expect(consults.error).toBe('')
  })

  it('사용자가 바뀌면 사본을 비운다', async () => {
    const session = signIn()
    const cache = useOfflineCache()
    await cache.prefetch('c1')
    session.user = { id: 'u2', email: 'u2@example.com' }
    expect(cache.quote('q1')).toBeNull()
    expect(cache.consult('c1')).toBeNull()
  })
})
```

- [ ] **Step 2: 실패 확인** — Run: `pnpm vitest run apps/web/src/stores/quoteEditor.test.ts apps/web/src/stores/consults.test.ts` · Expected: 새 시험만 FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: 통과 확인 후 커밋** — `git commit -m "feat(web): 상담 단위 오프라인 사본"`

---

### Task 5: 올리기와 시작 시점

**Files:**
- Modify: `apps/web/src/stores/quoteEditor.ts`, `apps/web/src/App.vue`
- Test: `apps/web/src/stores/quoteEditor.test.ts`

**Interfaces:**
- Produces (`useQuoteEditor`):
  - `syncDrafts(): Promise<void>` — 겹쳐 부르면 진행 중인 것을 함께 기다린다
  - `discardDraft(quoteId: string): Promise<void>`
  - `prepareSignOut(confirm: (count: number) => boolean): Promise<boolean>` — 올려 보고, 남으면 `confirm`; 동의하면 이 사용자의 초안을 모두 지우고 `true`, 거절하면 아무것도 지우지 않고 `false`
- 올리기 규칙: 현재 사용자·업체의 `blocked` 아닌 초안을 하나씩 **편집 저장과 같은 `enqueue` 큐**에서 처리한다. 화면에 열린 견적은 건너뛰고(`state`가 `error`/`dirty`면 `flush()`), 큐 안에서 초안을 다시 읽는다. `readStored`가 `null` → `blocked:'deleted'`; `status!=='draft'` → `'locked'`; `version`이 다르면 서버 입력·가격표가 초안과 같을 때만 그 `version`을 이어 쓰고 아니면 `'conflict'`; 그 뒤 `saveRec`. 네트워크 오류면 `reportNetwork(e)` 후 멈춘다.
- `load()`는 진행 중인 `syncDrafts()`가 있으면 끝난 뒤에 읽는다(올리기 전 값을 읽어 가짜 충돌이 나지 않게).
- 다중 탭: 편집기는 견적이 열려 있는 동안 Web Lock `quote:<id>`를 잡고, 올리기는 `navigator.locks.request(…, { ifAvailable: true })`로 요청해 못 잡으면 그 견적을 건너뛴다. `navigator.locks`가 없으면 그냥 올린다. (다른 탭의 상담 화면이 편집 중인 견적의 초안을 먼저 올려 가짜 충돌을 내지 않게.) 시험은 `vi.stubGlobal('navigator', …)`로 잠금이 잡힌 상태를 만들어 `syncDrafts()`가 쓰지 않는지 본다: `it('다른 탭이 열고 있는 견적은 올리지 않는다')` → `expect(updates('quotes')).toHaveLength(0)`, 초안은 남는다.

- [ ] **Step 1: 실패하는 시험 작성** — `leftBehind()`: q1을 열고 사본을 채운 뒤 끊고 `discountPct=3`, `load('q2')`, `goOnline()`, `h.calls` 비우기.

```ts
describe('올리기', () => {
  it('화면에 없는 견적의 초안을 올린다', async () => {
    const store = await leftBehind()
    await store.syncDrafts()
    expect(eqOf(updates('quotes')[0], 'id')).toBe('q1')
    expect(await drafts()).toEqual([])
  })

  it('동시에 두 번 불러도 한 번만 쓴다', async () => {
    const store = await leftBehind()
    await Promise.all([store.syncDrafts(), store.syncDrafts()])
    expect(updates('quotes')).toHaveLength(1)
  })

  it('올리는 중에 그 견적을 열어도 충돌이 아니다', async () => {
    const store = await leftBehind()
    await Promise.all([store.syncDrafts(), store.load('q1')])
    await vi.advanceTimersByTimeAsync(1000)
    await settle()
    expect(store.state).toBe('saved')
    expect(await drafts()).toEqual([])
  })

  it('원가만 고쳤어도 서버 입력이 바뀌었으면 쓰지 않는다', async () => {
    const store = await leftBehind({ edit: (_i, c) => { c[0] = 7000 } })
    dbVersion = 4
    dbInput = { ...dbInput, discountPct: 9 }
    await store.syncDrafts()
    expect(updates('quotes')).toHaveLength(0)
    expect(updates('quote_costs')).toHaveLength(0)
    expect((await drafts())[0].blocked).toBe('conflict')
  })

  it('서명된 견적은 locked, 없는 견적은 deleted', async () => {
    const store = await leftBehind()
    dbStatus = 'signed'
    await store.syncDrafts()
    expect((await drafts())[0].blocked).toBe('locked')
    expect(updates('quotes')).toHaveLength(0)
    // deleted: 같은 준비에서 quotes 단건 읽기가 { data: null }
  })

  it('응답을 잃었어도 서버에 내 값이 있으면 초안을 지운다', async () => {
    const store = await leftBehind()
    dbVersion = 2
    dbInput = { ...dbInput, discountPct: 3 }
    await store.syncDrafts()
    expect(await drafts()).toEqual([])
  })

  it('사용자가 바뀌면 이전 사용자의 초안을 올리지 않는다', async () => {
    const store = await leftBehind()
    const p = store.syncDrafts()
    useSession().user = { id: 'u2', email: 'u2@example.com' }
    await p
    expect(updates('quotes')).toHaveLength(0)
  })

  it('로그아웃: 못 올린 초안은 확인한 뒤에만 지운다', async () => {
    const store = await leftBehind()
    goOffline()
    const ask = vi.fn(() => false)
    expect(await store.prepareSignOut(ask)).toBe(false)
    expect(ask).toHaveBeenCalledWith(1)
    expect(await drafts()).toHaveLength(1)
    expect(await store.prepareSignOut(() => true)).toBe(true)
    expect(await drafts()).toEqual([])
  })
})
```

- [ ] **Step 2: 실패 확인** — Run: `pnpm vitest run apps/web/src/stores/quoteEditor.test.ts` · Expected: 새 시험만 FAIL
- [ ] **Step 3: 구현**
- [ ] **Step 4: `App.vue` 연결** — `session.membership?.tenantId`가 생기면: `syncDrafts()`, `void import('./pages/ConsultPage.vue')`, `void import('./pages/QuotePage.vue')`. `window` `online` 때 `syncDrafts()`. 15초 간격 타이머: 초안이 있으면 `syncDrafts()`; `offline`인데 `navigator`는 온라인이면 `supabase.from('memberships').select('user_id').limit(1)` 결과를 `reportNetwork`에 넘긴다. 언마운트 때 해제.
- [ ] **Step 5: 긴 끊김에서 로그아웃되지 않는지 확인** — 설치된 `@supabase/auth-js`의 토큰 갱신 코드를 읽어, 재시도 가능한 네트워크 오류에서 세션을 지우지 않고 `SIGNED_OUT`을 보내지 않는지 확인하고, 확인한 파일·줄을 Task 보고에 적는다. 지운다면 멈추고 사용자에게 알린다.
- [ ] **Step 6: 확인 후 커밋** — Run: `pnpm verify` · Expected: 통과 · `git commit -m "feat(web): 연결되면 초안 올리기"`

---

### Task 6: 화면

**Files:**
- Modify: `apps/web/src/messages.ts`, `pages/QuotePage.vue`, `pages/ConsultPage.vue`, `pages/HomePage.vue`, `components/consult/PhotoViewer.vue`

**Interfaces:**
- Consumes: `offline`, `useDrafts().{list, available}`, `useQuoteEditor().{draftSafe, conflictKind, canKeepMine, resolveMine, resolveTheirs, discardDraft, prepareSignOut}`

- [ ] **Step 1: 문구 추가** (`UI.offline`)

```ts
offline: {
  savedOnDevice: '오프라인 · 이 기기에 저장됨',
  pendingNotice: '아직 서버에 올라가지 않았습니다. 이 기기에는 저장되어 있어요. 연결이 없으면 다시 열 수 없습니다.',
  unavailable: '이 브라우저에서는 오프라인 보관을 할 수 없습니다',
  needConnection: '연결되면 할 수 있어요',
  notUploaded: '올리지 못함',
  keepMine: '내 것으로 덮어쓰기',
  confirmKeepMine: '서버의 값을 내 값으로 덮어씁니다. 계속할까요?',
  confirmTheirs: '이 기기에서 고친 내용을 버리고 서버 값을 불러옵니다. 계속할까요?',
  locked: '서명·승인 중인 견적이라 올릴 수 없습니다.',
  deleted: '삭제된 견적이라 올릴 수 없습니다.',
  discard: '초안 버리기',
  confirmDiscard: '올리지 못한 수정을 버립니다. 되돌릴 수 없습니다. 버릴까요?',
  confirmLogout: (n: number) => `올리지 못한 견적 ${n}건이 이 기기에서 사라집니다. 로그아웃할까요?`,
},
```

- [ ] **Step 2: `QuotePage.vue`**
  - 상태 글자: `offline && draftSafe`이고 `state`가 `saved`·`conflict`가 아니면 `savedOnDevice`. 그때 `pendingNotice`를 상단 바 아래에 보이고 "다시 시도" 버튼은 숨긴다. `offline && !available`이면 `unavailable`.
  - 충돌 영역: `conflictKind==='locked'`면 `locked` 문구 + `discard`(확인 후 `resolveTheirs`). 그 밖에는 `canKeepMine`이면 `keepMine`(확인 후 `resolveMine`)과 기존 `UI.quote.reload` 버튼(초안이 있으면 `confirmTheirs` 확인 후 `resolveTheirs`, 없으면 지금처럼).
  - `signNote` 맨 앞에 `offline ? UI.offline.needConnection : ''`. 새 가격표 버튼 `:disabled="locked || offline"`. `ApprovalPanel`에 `:can-sign="canSign && !offline"`, `:can-write="canWrite && !offline"`.
  - `confirmLeave`: `hasDraftError`가 아니고 `offline && draftSafe`면 바로 `true`; 그 밖에는 `within(flush())`가 실패하거나 시간 초과여도 `draftSafe`면 `true`.
  - `onOnline` 리스너를 뺀다(App이 맡는다). `beforeunload`는 그대로.
- [ ] **Step 3: `ConsultPage.vue`·`PhotoViewer.vue`**
  - 편집·새 견적안·삭제·재견적·종료·재개·상담 삭제 버튼 `:disabled="busy || offline"`, `offline`이면 `needConnection` 안내 한 줄.
  - 견적 행: `drafts.list`에 그 id가 있으면 상태 뒤에 `notUploaded`.
  - `drafts.list` 중 이 상담 것인데 `consults.quotes`에 없는 `blocked==='deleted'` 초안은 견적 번호, `deleted` 문구, `discard` 버튼(`confirmDiscard` 후 `discardDraft`)을 보인다.
  - "문 올려 보기" 버튼 `:disabled="offline"`. 사진 고르기는 막지 않는다(기존 대기열이 이어 올린다).
- [ ] **Step 4: `HomePage.vue`** — `logout()`에서 `signOut()` 전에 `if (!(await editor.prepareSignOut((n) => window.confirm(UI.offline.confirmLogout(n))))) return`.
- [ ] **Step 5: 확인 후 커밋** — Run: `pnpm verify && pnpm -F @munora/web build` · Expected: 통과 · `git commit -m "feat(web): 오프라인 상태 표시와 막기"`

---

### Task 7: E2E와 문서

**Files:**
- Create: `e2e/offline.e2e.ts`
- Modify: `docs/superpowers/plans/2026-12-03-saas-roadmap.md`

**Interfaces:**
- Consumes: `prepareOwner`, `composite.e2e.ts`와 같은 로그인·상담 만들기 흐름

끊기 방법 두 가지를 나눠 쓴다.
- **서버만 안 닿음:** `page.route(\`${process.env.E2E_SUPABASE_URL}/**\`, (r) => r.abort())` / `page.unroute`. `navigator.onLine`은 참 그대로다. 복구는 App의 15초 타이머를 기다리므로 `expect.poll`에 `{ timeout: 45_000 }`.
- **기기가 끊김:** `context.setOffline(true|false)`. `online`/`offline` 이벤트가 나고 앱 코드 조각 요청도 막힌다. 첫 CI 실행에서 127.0.0.1 미리보기 서버까지 막히는지 확인한다(막히지 않으면 조각 요청을 `page.route`로 함께 막는다).

서버 값은 `owner.get`으로 확인한다(브라우저 차단의 영향을 받지 않는다). 견적 값은 "문 1의 폭"으로 바꾸고 `quotes.input`에 그 숫자가 들어갔는지 본다. PR #14에서 배운 것: 다시 연 견적은 문 카드가 접혀 있으므로 `#door-0-head`를 펼친 뒤 폭을 읽는다. 오프라인에서는 "서명 받기"가 일부러 꺼지므로 저장 확인에 쓰지 말고 상태 글자를 본다.

- [ ] **Step 1: 시나리오 작성** (상담 하나에 문이 있는 견적안 A·B를 온라인에서 만들고, 상담 화면을 한 번 연 뒤 시작)
  1. `끊긴 채 고치면 기기에 저장되고, 복구되면 올라간다`: 차단 → A 폭 950 → `오프라인 · 이 기기에 저장됨` 보임, `서명 받기` 비활성 → 해제 → `expect.poll`로 A의 input에 950.
  2. `견적안을 오가며 고친다`: **새 페이지**에서 `page.goto('/quotes/A')`로 바로 들어가 다 읽힌 뒤(상담·B 화면은 연 적 없는 상태) `context.setOffline(true)` → A 폭 960 → "상담으로" → B 열기 → 폭 970 → "상담으로" → A에 `올리지 못함` → A 열기, 폭 `960`, 그동안 `dialog` 이벤트 0번 → `setOffline(false)` → A·B 모두 poll로 확인. (화면 코드 미리 받기와 사본 채우기를 함께 증명한다.)
  3. `탭을 닫았다 열어도 초안이 복구된다`: route 차단 → A 폭 980 → 저장 표시 확인 → 차단한 채 `page.close()` → 같은 context의 새 페이지(차단 없음)에서 A 열기 → 폭 `980`, poll 확인. (route는 페이지 단위라 옛 페이지가 먼저 올려 버리지 못한다.)
  4. `다른 기기에서 먼저 고치면 고르게 한다`: 차단 → A 폭 990 → 두 번째 context에서 로그인해 A 폭 1000 저장 → 해제 → `내 것으로 덮어쓰기` 보임 → 확인 수락 → poll로 990.
- [ ] **Step 2: 로드맵 갱신** — 2단계 행에 "p2e 오프라인 초안(켠 채로 끊김)" 추가, "3D 문 템플릿은 보류" 한 줄, 다음 후보로 PWA(오프라인에서 다시 열기)·새 상담 오프라인·사진 기기 보관.
- [ ] **Step 3: 확인 후 커밋** — Run: `pnpm verify` · Expected: 통과 · `git commit -m "test(e2e): 오프라인 초안"`

E2E의 실제 실행 결과는 PR을 올린 뒤 CI에서 확인한다(푸시는 승인 뒤).

---

## 마무리 (모든 Task 뒤)

- 코드 리뷰(`ecc:code-review`, `ecc:vue-review`)와 `claude-security` 변경분 스캔(초점: 로그아웃·사용자 전환 때 초안·사본 격리, 원가 노출, IndexedDB에 남는 값).
