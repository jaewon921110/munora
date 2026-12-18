# p2d 문 합성 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 상담 사진 위에 견적의 문을 네 모서리로 맞춰 얹고, 손잡이를 옮기고, 열고 닫아 고객에게 보여 주며, 위치를 저장한다.

**Architecture:** 문은 문 좌표계의 평면 SVG로 그리고 CSS `matrix3d`(네 점 원근 변환)로 사진 위에 놓는다. 저장하는 것은 위치와 손잡이 위치뿐이고, 모양은 견적의 문에서 고른 옵션과 `composite_catalog()`로 그때그때 만든다.

**Tech Stack:** Vue 3.5, TypeScript, vitest, Supabase Postgres(RLS, pgTAP), Playwright. 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-15-p2d-door-composite-design.md`

## Global Constraints

- 새 의존성을 넣지 않는다. Edge Function, `packages/pricing`, `private.price_doc`, 견적 입력 형식은 바꾸지 않는다.
- `composite_catalog()`의 결과에 `price`·`cost` 키가 하나도 없어야 한다.
- 문 모양은 `triple`(3연동)·`single_slide`(원슬라이딩)·`swing`(여닫이). "그림 없음"은 `NULL`이다(빈 문자열은 DB 검사에 걸린다).
- 모양 기본값: 프레임 `#C8C8C8`, 유리 `clear`, 간살 `none`, 손잡이 `bar`. 유리 `clear|frosted|bronze|gray`, 간살 `none|vertical|grid`, 손잡이 `bar|knob|recessed`.
- 화면 375·768·1024에서 가로 넘침 없음, 누르는 곳 44px 이상, `prefers-reduced-motion`이면 움직임 없이 바뀐다.
- 화면 문구는 `apps/web/src/messages.ts`에 둔다. 고객에게 보이는 화면에 가격을 넣지 않는다.
- 로컬 DB 시험 전에 `docker desktop start` 후 `pnpm db:start`. DB를 바꾼 뒤에는 `pnpm db:reset` 다음 `pnpm db:test`.
- **E2E는 CI에서 돈다.** 로컬 E2E에 필요한 키를 읽으려고 `supabase status`를 실행하지 않는다. 키 값은 어디에도 적지 않는다.
- 원격 DB 반영·푸시·병합·배포는 하지 않는다(각각 사용자 승인).
- **컴포넌트 시험은 쓰지 않는다**(DOM 환경·`@vue/test-utils`가 없고 새 의존성도 넣지 않는다). 판단과 계산은 `apps/web/src/lib`에 두고 vitest로 시험한다. `.vue`는 `pnpm typecheck`, E2E(CI), 브라우저 점검으로 확인한다.
- 커밋 메시지 끝: `Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>`.

## Review Focus

1. 배치한 뒤 견적에서 문 순서·이름을 바꾸거나 이름이 같은 문이 있는 경우: 엉뚱한 문에 붙지 않고, 못 찾으면 "견적에서 바뀐 문"으로 남는다. (Task 2)
2. 배치한 뒤 옵션·상품을 지운 경우: 저장 때 모양으로 그려지고 화면이 깨지지 않는다. (Task 2)
3. 창 크기 변경·휴대폰 회전: 문이 사진의 같은 자리에 남는다. (Task 6)
4. 두 사람이 같은 배치를 저장: 나중 사람에게 충돌을 알리고 덮어쓰지 않는다. (Task 1, 4)
5. 375px에서 사진 가장자리의 모서리를 끌기: 손잡이가 잘리지 않고 잡힌다. 모서리가 꼬이면 거부된다. (Task 2, 6)

---

### Task 1: DB — `consult_composites`, `composite_catalog()`

**Files:**
- Create: `supabase/migrations/0023_consult_composites.sql`
- Create: `supabase/tests/database/23_consult_composites.sql`
- Modify: `supabase/seed/10_isolation_fixtures.sql` (끝에 fixture), `supabase/seed/00_test_helpers.sql` (준비 도우미)

**Interfaces — Produces:**

표 `public.consult_composites`

| 열 | 형식 |
|---|---|
| `tenant_id` | uuid, 기본 `private.current_tenant()` |
| `id` | uuid, 기본 `gen_random_uuid()`, pk `(tenant_id, id)` |
| `photo_id` | uuid, fk → `consult_photos (tenant_id, id)` **on delete cascade** |
| `quote_id` | uuid, fk → `quotes (tenant_id, id)` **on delete cascade** |
| `consult_id` | uuid not null, 트리거가 정함 |
| `door_no` | int, 0~29 |
| `door_label` | text, 1~40자 |
| `product_id` | uuid, fk 없음 |
| `corners` | jsonb `[[x,y],[x,y],[x,y],[x,y]]` (왼위·오른위·오른아래·왼아래), 값 0~1 |
| `handle_at` | jsonb `[x,y]` 또는 null, 값 0~1 |
| `look` | jsonb, 키가 정확히 `template, frame, glass, bars, handle` |
| `updated_by` / `updated_at` / `version` | `auth.uid()` / `now()` / 1 |

- 열 권한: `select`, `delete`, `insert (id, photo_id, quote_id, door_no, door_label, product_id, corners, handle_at, look)`, `update (door_no, door_label, product_id, corners, handle_at, look)`.
- RLS: 0022의 표 정책과 같은 모양. 읽기 `private.photo_consult_access(tenant_id, consult_id, false)`, 넣기·고치기·지우기 `..., true`.
- 트리거(`private.consult_composites_guard`, before insert/update/delete, security definer, `search_path = ''`): 0022의 `consult_photo_notes_guard`를 본뜬다. 쓸 수 있는 호출에만 상태를 알린다.
  - 넣기: 사진의 `consult_id`를 `new.consult_id`에 넣는다(사진 없음 → `not_found`). 견적이 같은 상담이 아니면 `not_found`. 같은 (사진, 견적)에 30행이면 `composite_limit`.
  - 종료·삭제 상담이면 `consult_closed`.
  - **지우기: 가리키는 사진이나 견적이 이미 없으면(연쇄 삭제) 검사 없이 통과한다.**
- 버전: `private.bump_version()`(0014)을 before update에 건다.
- 함수 `public.composite_catalog() returns jsonb` (stable, security definer, `search_path = ''`, authenticated에만 실행 권한). 업체가 없거나 중지면 빈 배열들.

```
{ "products": [{ "id", "name", "template": string|null, "hidden", "groupIds": [], "disabledOptionIds": [] }],
  "groups":   [{ "id", "name", "select": "single"|"multi", "sort" }],
  "options":  [{ "id", "groupId", "name", "look": object|null, "sort", "hidden" }] }
```
배열은 `sort_order, id` 순. 숨긴 것도 담는다. `attrs->'look'`은 키 하나짜리 유효한 값(`frame` `#RRGGBB` / `glass` / `bars` / `handle`)만 내보내고 나머지는 null.

- [ ] **Step 1: 실패하는 pgTAP** `23_consult_composites.sql`(구성은 `22_consult_photos.sql`과 같게). 반드시 담을 단언:
  - 작성자 상담원은 자기 상담의 사진·견적으로 넣는다. `consult_id`는 사진의 것.
  - `consult_id`·`version` 직접 넣기는 `42501`. 다른 상담의 견적, 다른 업체 사진·견적은 거부.
  - 보기 전용(view_all) 구성원: select 되고 insert는 `42501`. 타 업체: 0행.
  - 종료 상담: insert·update·delete가 `consult_closed`.
  - `version = 1`로 update 후 2, 옛 version 조건의 update는 0행.
  - `corners` 점 3개, 값 1.5, `look` 키 누락·잘못된 값은 `23514`. 31번째는 `composite_limit`.
  - 배치가 있는 사진을 지우면 배치도 없어진다. 배치가 있는 견적을 지우면 배치도 없어진다.
  - 종료 상담의 견적 삭제: 배치를 넣기 **전**의 동작(허용/거부)을 먼저 확인해 그대로인지 단언한다(배치 때문에 달라지면 안 된다).
  - `composite_catalog()`: 원가 권한 없는 상담원도 상품 이름을 받는다. `composite_catalog()::text`에 `"price"`·`"cost"` 없음. 잘못된 `look`은 null. 타 업체 상품 없음.
- [ ] **Step 2:** `pnpm db:test` — 23이 표 없음으로 실패.
- [ ] **Step 3:** 마이그레이션 작성, 격리 fixture 추가(`consult_composites`: 사진 있는 상담과 그 상담의 견적을 준비하는 도우미 `tests.make_composite_consult(p_tenant)`를 `00_test_helpers.sql`에 둔다).
- [ ] **Step 4:** `pnpm db:reset; pnpm db:test` — 전부 PASS(`01_isolation_behavior.sql` 포함).
- [ ] **Step 5:** 커밋 `feat(db): 문 합성 표와 조회 함수(0023)`.

---

### Task 2: 순수 계산 — 원근, 모양, 문 찾기

**Files:** Create `apps/web/src/lib/perspective.ts`, `apps/web/src/lib/doorLook.ts`, `apps/web/src/lib/doorShape.ts`와 각 `.test.ts`.

**Interfaces — Produces:**

```ts
// perspective.ts
export type Point = [number, number]
export type Quad = [Point, Point, Point, Point] // 왼위, 오른위, 오른아래, 왼아래
export type Homography = [number, number, number, number, number, number, number, number]
export function homography(w: number, h: number, to: Quad): Homography // (0,0),(w,0),(w,h),(0,h) → to
export function applyH(m: Homography, p: Point): Point
export function invertH(m: Homography): Homography
export function toMatrix3d(m: Homography): string // transform-origin 0 0 기준, matrix3d는 열 우선
export function isValidQuad(q: Quad): boolean     // 볼록, 시계 방향, 세 점이 일직선이 아님
export function defaultQuad(photoW: number, photoH: number, doorW: number, doorH: number): Quad // 가운데, 사진 높이의 70%, 0~1 값, 문 비율 유지

// doorLook.ts
export type Template = 'triple' | 'single_slide' | 'swing'
export type Glass = 'clear' | 'frosted' | 'bronze' | 'gray'
export type Bars = 'none' | 'vertical' | 'grid'
export type Handle = 'bar' | 'knob' | 'recessed'
export interface Look { template: Template; frame: string; glass: Glass; bars: Bars; handle: Handle }
export type Effect = { frame: string } | { glass: Glass } | { bars: Bars } | { handle: Handle }
export interface CompositeCatalog {
  products: { id: string; name: string; template: string | null; hidden: boolean; groupIds: string[]; disabledOptionIds: string[] }[]
  groups: { id: string; name: string; select: 'single' | 'multi'; sort: number }[]
  options: { id: string; groupId: string; name: string; look: Effect | null; sort: number; hidden: boolean }[]
}
export const DEFAULT_LOOK: Omit<Look, 'template'>
export function parseEffect(raw: unknown): Effect | null
export function lookOf(catalog: CompositeCatalog, door: { productId: string; options: Record<string, string[]> }, saved: Look | null): Look | null
export interface DoorRef { doorNo: number; doorLabel: string; productId: string; updatedAt: string }
export function matchDoors(doors: { label: string; productId: string }[], refs: DoorRef[]): number[] // refs 순서대로 문 index, 못 찾으면 -1

// doorShape.ts
export const DOOR_SIZE: Record<Template, { w: number; h: number }> // triple 1350×2100, single_slide 1100×2100, swing 900×2100
export function openSide(handleAt: Point): 'left' | 'right'        // x < 0.5 → 'right'
export function defaultHandle(template: Template): Point
export function leafQuads(template: Template, open: number, handleAt: Point): Quad[] // 문 좌표, open 0..1
export function handleLeaf(template: Template, handleAt: Point): { index: number; u: number; v: number }
export function inQuad(q: Quad, u: number, v: number): Point      // 두 변을 선형 보간
```

규칙:
- `lookOf`: 상품이 카탈로그에 있고 `template`이 세 값 중 하나면 그 모양, 상품이 **없으면** `saved.template`, 그 밖에는 null. 속성마다: 고른 옵션(카탈로그 배열 순서, 뒤가 이김)의 값 → 고른 옵션 중 카탈로그에 없는 것이 있고 그 속성이 비었으면 `saved`의 값 → `DEFAULT_LOOK`.
- `matchDoors`: 네 단계를 **단계별로 모든 ref에** 적용하고, 문 하나는 ref 하나만 갖는다(같은 단계에서 겹치면 `updatedAt`이 늦은 쪽). ① `doorNo` 자리의 이름이 같다 ② 그 이름의 문이 하나뿐이다 ③ `doorNo` 자리의 상품이 같다 ④ -1.
- `leafQuads`: `triple`은 폭 w/3 세 짝, 닫힘 x = i·w/3, 열림 목표 x = 오른쪽 2w/3 / 왼쪽 0, 선형. `single_slide`는 x = ±open·w. `swing`은 경첩이 `openSide` 쪽, θ = open·75°, 보이는 폭 w·cosθ, 자유 끝의 위·아래가 각각 0.06·h·sinθ 안으로.

- [ ] **Step 1: 실패하는 시험.** 대표 단언:
```ts
// 네 점이 정확히 옮겨지고 역변환이 되돌린다
const m = homography(900, 2100, [[10, 20], [310, 40], [300, 700], [30, 690]])
expect(applyH(m, [900, 2100])[0]).toBeCloseTo(300, 6)
expect(applyH(invertH(m), [310, 40])[1]).toBeCloseTo(0, 6)
expect(isValidQuad([[0, 0], [1, 1], [1, 0], [0, 1]])).toBe(false) // 꼬임
expect(isValidQuad([[0, 0], [0.5, 0], [1, 0], [0, 1]])).toBe(false) // 일직선
// 이름을 바꾸고 순서를 바꾼 견적
expect(matchDoors([{ label: '방', productId: 'b' }], [{ doorNo: 1, doorLabel: '방', productId: 'b', updatedAt: '1' }])).toEqual([0])
// 손잡이 반대쪽으로 열림, 닫혔을 때 짝들이 개구부를 빈틈없이 덮음
expect(openSide([0.1, 0.5])).toBe('right')
expect(leafQuads('triple', 0, [0.1, 0.5]).map((q) => [q[0][0], q[1][0]])).toEqual([[0, 450], [450, 900], [900, 1350]])
expect(leafQuads('triple', 1, [0.1, 0.5]).map((q) => q[0][0])).toEqual([900, 900, 900])
```
  추가: `lookOf`(뒤 옵션 우선, 지운 옵션은 그 속성만 saved, 지운 상품, 그림 없는 상품 → null), `parseEffect`(키 두 개·`#12`·모르는 값 → null), 같은 문을 가리키는 ref 두 개, 이름이 같은 문 두 개.
- [ ] **Step 2:** `pnpm exec vitest run apps/web/src/lib/perspective.test.ts apps/web/src/lib/doorLook.test.ts apps/web/src/lib/doorShape.test.ts` — 모듈 없음으로 FAIL.
- [ ] **Step 3:** 구현(`homography`는 8×8 가우스 소거).
- [ ] **Step 4:** 같은 명령 PASS, `pnpm typecheck` 통과.
- [ ] **Step 5:** 커밋 `feat(web): 문 합성 계산(원근·모양·문 찾기)`.

---

### Task 3: 문 그림 SVG

**Files:** Create `apps/web/src/lib/doorPaint.ts`, `doorPaint.test.ts`, `apps/web/src/components/consult/DoorDrawing.vue`.

**Interfaces — Consumes:** Task 2의 `Look`, `Point`, `Quad`, `DOOR_SIZE`, `leafQuads`, `handleLeaf`, `inQuad`.
**Produces:**
```ts
// doorPaint.ts: 그릴 것을 값으로 만든다(문 좌표)
export interface DoorPaint {
  w: number
  h: number
  leaves: { outline: Quad; bars: [Point, Point][]; frame: string; glass: string; glassOpacity: number }[]
  handle: { kind: Handle; leaf: number; points: Point[] } // bar·recessed는 네 점, knob은 중심 한 점
  dark: boolean // open > 0
}
export function doorPaint(look: Look, open: number, handleAt: Point): DoorPaint
```
`DoorDrawing.vue` props `{ look: Look; open: number; handleAt: Point }`. `<svg viewBox="0 0 w h" width="w" height="h" overflow="visible" aria-hidden="true">`는 `doorPaint` 결과만 그린다.

- 순서: 어두운 채움(`fill #000`, `opacity .78`, `<mask>`로 **짝 모양을 뺀 개구부만**) → 짝마다 유리·간살·프레임 → 손잡이.
- 짝 아래에 어두운 사각형을 깔지 않는다(닫힌 상태의 유리 너머로 사진이 보여야 한다). `mask` id는 `useId()`.
- 유리 불투명도: clear .18, frosted .72, bronze .45, gray .45. 간살: vertical 짝마다 세로 2줄, grid 세로 2 + 가로 4. 손잡이: bar 30×400, knob 반지름 35, recessed 60×220(문 좌표).
- 짝은 `<polygon data-leaf>`, 손잡이는 `data-handle="<종류>"`, 채움은 `data-dark`(E2E가 쓴다).

- [ ] **Step 1: 실패하는 시험** `doorPaint.test.ts`: `triple` 짝 3개·`swing` 1개; 열림 0이면 `dark`가 거짓이고 짝 폭의 합이 `w`; 열림 1이면 참; 프레임 색·손잡이 종류가 look을 따른다; 손잡이 점이 그 짝 안에 있고 열면 짝과 함께 움직인다; 간살 수(none 0, vertical 2, grid 6).
- [ ] **Step 2:** `pnpm exec vitest run apps/web/src/lib/doorPaint.test.ts` FAIL.
- [ ] **Step 3:** 구현.
- [ ] **Step 4:** PASS, `pnpm typecheck` 통과.
- [ ] **Step 5:** 커밋 `feat(web): 문 모양 SVG`.

---

### Task 4: 저장·읽기

**Files:** Create `apps/web/src/lib/composites.ts`, `composites.test.ts`. Modify `apps/web/src/stores/consultPhotos.ts`(`composited`), 그 시험.

**Interfaces — Consumes:** Task 1의 표·함수, `toInput`(`lib/quote.ts`), `PhotoError`(`lib/photos.ts`).
**Produces:**
```ts
export interface Composite { id: string; photoId: string; quoteId: string; doorNo: number; doorLabel: string; productId: string; corners: Quad; handleAt: Point | null; look: Look; version: number; updatedAt: string }
export interface CompositeQuote { id: string; quoteNo: string; updatedAt: string; doors: DoorInput[] }
export function loadCatalog(): Promise<CompositeCatalog>
export function listComposites(photoId: string): Promise<Composite[]>
export function listCompositeQuotes(consultId: string): Promise<CompositeQuote[]> // 최근에 고친 순
export function defaultQuoteId(quotes: CompositeQuote[], signedQuoteId: string | null): string | null
export type CompositeDraft = Omit<Composite, 'id' | 'version' | 'updatedAt'> & { id: string | null; version: number | null }
export function saveComposite(d: CompositeDraft): Promise<'ok' | 'conflict'>
export function deleteComposite(id: string): Promise<void>
export function compositedPhotoIds(consultId: string): Promise<Set<string>>
```
- 오류는 `PhotoError`로: `consult_closed`, `42501` → `forbidden`, 코드 없음 → `network`, 그 밖 `internal`.
- 고치기는 `.eq('id').eq('version').select('id')`, 0행이면 `'conflict'`.
- `consultPhotos.load()`가 `composited: Set<string>`도 읽는다. 이 읽기가 실패해도 사진 목록은 보인다.

- [ ] **Step 1: 실패하는 시험**(`photos.test.ts`의 가짜 supabase 방식): 새 저장은 insert에 `consult_id`·`version`이 없다; 0행 update → `'conflict'`; `consult_closed` 매핑; `defaultQuoteId`(서명 우선, 없으면 최근, 빈 목록 null); 스토어는 composite 읽기 실패에도 `photos`를 채운다.
- [ ] **Step 2:** FAIL 확인. **Step 3:** 구현. **Step 4:** `pnpm exec vitest run apps/web/src/lib/composites.test.ts apps/web/src/stores/consultPhotos.test.ts` PASS.
- [ ] **Step 5:** 커밋 `feat(web): 문 합성 저장·읽기`.

---

### Task 5: 설정 화면 — 문 모양, 그림에 반영

**Files:** Modify `apps/web/src/stores/pricing.ts`(`COLS.products`에 `template_key`, `COLS.options`에 `attrs`, 두 Row 형식), `components/pricing/ProductsTab.vue`, `components/pricing/OptionCell.vue`, `components/pricing/GroupsTab.vue`, `messages.ts`, 해당 시험.

**Interfaces — Consumes:** `parseEffect`, `Effect`, `Template`.
**Produces (`apps/web/src/lib/pricing.ts`):** `templatePatch(value: string): { template_key: Template | null }`, `lookPatch(attrs: Record<string, unknown>, effect: Effect | null): { attrs: Record<string, unknown> }`

- 상품: 넓은 표와 좁은 화면 펼침 줄 모두에 "문 모양" `<select>`(그림 없음/3연동/원슬라이딩/여닫이). 그림 없음은 `template_key: null`.
- 옵션: `OptionCell`의 `field`에 `'look'` 추가. "그림에 반영" `<select>`(없음/프레임 색/유리/간살/손잡이) + 값(색은 `<input type="color">`, 그 밖은 `<select>`). 저장은 `{ attrs: { ...option.attrs, look } }`, "없음"은 `look` 키를 지운 `attrs`. 저장 실패 시 화면 값을 되돌린다(숨김 체크 칸과 같은 방식).
- 가격표 "변경" 표시와 "적용" 대기 수는 이 두 열에 반응하지 않아야 한다.

- [ ] **Step 1: 실패하는 시험:** `templatePatch('swing')` → `{ template_key: 'swing' }`, 빈 값·모르는 값 → `null`; `lookPatch`가 다른 키를 남기고, `null`이면 `look` 키만 지운다(`lib/pricing.test.ts`). `template_key`·`attrs`가 있는 행을 불러와도 변경 표시가 없다(`stores/pricing.test.ts`).
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** `pnpm exec vitest run apps/web/src/lib/pricing.test.ts apps/web/src/stores/pricing.test.ts` PASS, `pnpm typecheck` 통과.
- [ ] **Step 5:** 커밋 `feat(web): 상품 문 모양과 옵션 그림 효과 설정`.

---

### Task 6: 합성 화면 — 배치와 저장

진행자 메모: 시작 전에 `modern-web-guidance`(pointer drag, `<dialog>`, `ResizeObserver`)를 찾고, CLAUDE.md §3에 따라 읽기 전용 제안 2개(apple-design, ecc:accessibility)를 받아 결정을 `.superpowers/sdd/.../task-6-design.md`에 적는다. Task 7에도 적용한다.

**Files:** Create `apps/web/src/lib/compositeEdit.ts`, `compositeEdit.test.ts`, `apps/web/src/components/consult/CompositeEditor.vue`. Modify `PhotoViewer.vue`, `PhotoSection.vue`, `pages/ConsultPage.vue`(`signed-quote-id` 전달), `messages.ts`.

**Interfaces — Consumes:** Task 2~4 전부.
**Produces (`compositeEdit.ts`, 화면의 판단은 여기에 둔다):**
```ts
export interface Placement { key: string; saved: Composite | null; doorNo: number; corners: Quad; handleAt: Point; dirty: boolean; orphan: boolean }
export function placementsOf(quote: CompositeQuote, saved: Composite[], catalog: CompositeCatalog): Placement[] // 그 견적의 것만, matchDoors로 문에 붙인다
export function moveCorner(q: Quad, i: number, to: Point): Quad // 0~1로 자르고, isValidQuad가 거짓이면 q 그대로
export function toPixels(q: Quad, width: number, height: number): Quad
export function draftOf(p: Placement, photoId: string, quote: CompositeQuote, catalog: CompositeCatalog): CompositeDraft // look은 견적 문의 옵션으로 만든다
```
`CompositeEditor` props `{ photo: Photo; src: string | undefined; consultId: string; signedQuoteId: string | null; canWrite: boolean }`, emits `close`, `saved`, `image-failed`. `PhotoViewer` emits `composite(photoId)`.

- 진입: `PhotoViewer`의 "문 올려 보기" 버튼. `canWrite`가 거짓이고 배치가 없으면 버튼이 없다. 사진 삭제 확인 문구에 배치가 있으면 "합성도 함께 지워집니다"를 더한다. 목록 타일에 "합성" 표시.
- 전체 화면 `<dialog>`: 사진 + 그 위 겹침 층. 견적 `<select>`, 문 목록(배치함/배치 안 함/견적에서 바뀐 문/그림 없음). 견적에 문이 없으면 "견적을 먼저 만들어 주세요".
- 배치한 문은 모두 함께 그린다: `homography(DOOR_SIZE.w, DOOR_SIZE.h, corners × 표시 중인 사진 픽셀)` → `toMatrix3d`, `transform-origin: 0 0`. 사진의 표시 크기는 `ResizeObserver`로 다시 계산한다.
- 고른 문의 모서리 손잡이 4개는 **변환 밖의 겹침 층**에 둔다(44×44px 버튼, `touch-action: none`, pointer capture, 화살표 키 0.5%·Shift 5%). 사진 가장자리에서도 잘리지 않게 겹침 층 둘레에 22px 여백. 값은 0~1로 자르고, `isValidQuad`가 거짓이 되는 이동은 적용하지 않는다.
- "견적에서 바뀐 문": 저장 `look`으로 그리고, "다른 문에 연결"(배치 없는 문 목록)과 "지우기".
- 저장: 바뀐 배치만 `saveComposite`. `look`은 **견적 문의 옵션으로 만든 값**(`lookOf`)이다. `'conflict'`면 알리고 편집 값을 남긴 채 "다시 불러오기". 저장하지 않고 닫으면 `window.confirm`.
- 사진을 못 불러오면 문을 그리지 않고 `image-failed`를 낸다.

- [ ] **Step 1: 실패하는 시험** `compositeEdit.test.ts`: `moveCorner`가 0~1로 자르고 꼬이는 이동은 원래 값; `toPixels`는 표시 크기에 맞춰 바꾸고 원래 0~1 값은 그대로; `placementsOf`가 다른 견적의 배치를 빼고 못 찾은 문을 `orphan`으로 둔다; `draftOf`의 `look`은 견적 옵션을 따르고 `doorNo`·`doorLabel`·`productId`는 지금 문의 값; 고치기 초안은 `id`·`version`을 유지한다.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** `pnpm exec vitest run apps/web/src/lib/compositeEdit.test.ts` PASS, `pnpm verify` exit 0.
- [ ] **Step 5:** 커밋 `feat(web): 상담 사진 위에 문 배치`.

---

### Task 7: 손잡이 이동, 열기/닫기, 옵션 미리 보기, 보여 주기

**Files:** Modify `lib/compositeEdit.ts`, `compositeEdit.test.ts`, `CompositeEditor.vue`, `messages.ts`.

**Produces:** `handleFromScreen(corners: Quad, screen: Point, width: number, height: number): Point`(역변환 뒤 0~1), `previewLook(look: Look, picks: Effect[]): Look`(뒤가 이김), `tween(elapsedMs: number, from: number, to: number, reduced: boolean): number`(600ms).

- 손잡이: 고른 문의 손잡이 위치에 44px 버튼(겹침 층, `H(handleLeaf 지점)`). 끌면 `invertH`로 문 좌표를 구해 0~1로 자른 `handleAt`. 화살표 키도 같다. 저장 대상이다.
- 열기/닫기: 고른 문 버튼 + 문이 둘 이상이면 "모두 열기/닫기". `open`을 `requestAnimationFrame`으로 600ms 동안 0↔1, `prefers-reduced-motion`이면 바로. 열린 동안 모서리·손잡이 버튼은 없다. 저장하지 않는다.
- 옵션 미리 보기: 고른 문 상품의 그룹 중 `look` 있는 옵션이 있는 것만, 숨김·끈 옵션 제외. 고르면 즉시 그림이 바뀐다. 견적과 저장 값에는 들어가지 않고, 닫으면 사라진다. 여러 개 고르는 그룹은 체크 칸.
- 보여 주기: 버튼으로 전환. 모서리·손잡이·문 목록·저장 숨김, 사진 최대 크기, 옵션 미리 보기와 열기/닫기만 작게. "합성 예시 · 실제와 다를 수 있습니다" 항상 표시(편집 상태에서도). Esc는 먼저 편집으로 돌아온다.

- [ ] **Step 1: 실패하는 시험:** `handleFromScreen`이 네 점 원근을 되돌려 문 좌표를 주고 밖은 0~1로 자른다; `previewLook`은 원래 look을 바꾸지 않고, `draftOf`의 `look`에는 미리 보기가 들어가지 않는다; `tween`은 0ms에 from, 600ms 뒤 to, `reduced`면 바로 to.
- [ ] **Step 2:** FAIL. **Step 3:** 구현. **Step 4:** `pnpm verify` exit 0, `pnpm build` exit 0.
- [ ] **Step 5:** 커밋 `feat(web): 손잡이 이동·열기/닫기·미리 보기·보여 주기`.

---

### Task 8: E2E, 화면 점검, 문서

**Files:** Create `e2e/composite.e2e.ts`. Modify `docs/environments.md`(0023 반영 순서: 마이그레이션 → 화면 병합, Edge 배포 없음), 로드맵, 설계 문서 상태.

- [ ] **Step 1:** E2E 작성(`photos.e2e.ts`·`quote-sign.e2e.ts`의 도우미 방식): 상품 문 모양과 옵션 색·손잡이 지정 → 견적에 문 1개 → 사진 올리기 → 문 올려 보기 → 문 선택, 화살표로 모서리·손잡이 이동 → 저장 → 다시 열어 위치 유지 → 견적에서 색 옵션 변경 → `stroke` 색 바뀜 → 열기/닫기 → 보여 주기. 타 업체 토큰으로 `consult_composites` 0행.
- [ ] **Step 2:** `pnpm lint; pnpm typecheck` 통과. **E2E는 실행하지 않는다(CI에서 돈다).**
- [ ] **Step 3:** 로컬 화면 점검 375·768·1024(기존 로컬 환경 파일로 개발 서버): 가로 넘침, 44px, 가장자리 손잡이, 회전. 로그인할 수 없으면 건너뛰고 그렇게 적는다.
- [ ] **Step 4:** `pnpm db:reset; pnpm db:test`, `pnpm verify`, `pnpm build` 모두 통과.
- [ ] **Step 5:** 커밋 `test(web): 문 합성 E2E와 배포 문서`.

## 끝난 뒤(사용자 승인 필요)

최종 전체 검토 → `claude-security` 스캔 → 푸시·PR(E2E는 CI) → 0023 스테이징 반영 → 미리보기 확인(휴대폰 터치 포함) → 병합.
