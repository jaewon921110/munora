# p1c 가격 설정 화면 구현 계획

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 사장·관리자가 `/settings/pricing`에서 카탈로그(상품·옵션 그룹·옵션·프로모션·자동 항목·출장 지역·업체 설정)를 편집하고, "적용하지 않은 변경 N건 [적용]"으로 가격표 버전을 확정한다.

**Architecture:** 화면은 p1b 편집용 표를 RLS 아래 직접 읽고 쓴다(supabase-js `from`). 변경 수·적용·현재 버전은 RPC(`price_list_pending`, `price_list_publish`, `price_list_current`)를 쓴다. 판단이 필요한 로직(금액 입력, 조건 객체, 바뀐 칸, 오류 문구, 한꺼번에 바꿀 열)은 순수 함수 `lib/pricing.ts`, 쓰기 순서·상태는 Pinia 스토어 `stores/pricing.ts`에 두고 단위 시험한다. `.vue`는 얇게 두고 브라우저에서 확인한다.

**Tech Stack:** Vue 3, Pinia, vue-router, supabase-js, Vitest, `@munora/pricing`(타입·`parsePriceList`), `@munora/schema`(`effectivePerm`).

**Spec:** `docs/superpowers/specs/2026-12-07-catalog-pricing-design.md` §3-3·§3-6·§7. DB 계약은 `supabase/migrations/0011_catalog.sql`, `0012_price_list.sql`.

## Global Constraints

- 새 외부 의존성 금지. `apps/web`에 작업 공간 패키지 `"@munora/pricing": "workspace:*"`만 더한다.
- 화면 문구는 모두 `apps/web/src/messages.ts`의 `UI.pricing`에, 오류 문구는 `ERROR_MESSAGES` + `messageFor`(스펙 §7).
- 오류 상자는 기존 `.alert`(`role="alert"`), 안내는 `.notice`. 확인 창은 `window.confirm`(MembersPage와 같음).
- 업데이트는 **고친 열만** 보낸다: `.update(patch).eq('id', id)`. `tenant_id`·`id`는 update 권한이 없다(0011). 연결 표 두 개는 insert·delete만.
- `pricing_settings`는 upsert 금지: 행을 읽어 없으면 insert, 있으면 update.
- 금액 0~1,000,000,000,000원 정수, 비율 0~100 정수, 이름 1~60자(0011 CHECK와 같다).
- 원격(스테이징) 반영·배포는 이 계획의 단계가 아니다(사용자 승인 뒤 별도).
- 완료 조건: `pnpm verify` 통과 + Task 8 브라우저 확인 목록 통과.

## 판정(실행 전 장부에 그대로 옮긴다)

1. **화면 권한은 `settings`와 `cost` 둘 다.** 스펙 §7은 "settings 권한일 때"지만 p1b 수정으로 카탈로그 읽기·쓰기·적용·변경 수 모두 두 권한을 요구한다. settings만 보면 빈 화면과 42501만 보인다. `SessionMembership.canEditPricing`으로 메뉴·라우트를 막는다(진짜 차단은 서버).
2. **자동 항목은 프로모션 탭의 둘째 구역 "자동 추가 항목".** 같은 조건 편집기를 쓴다. 탭은 스펙대로 다섯 개.
3. **저장은 입력칸 change(=blur 포함) 때 바로, 지연 없음.** 쓰기는 한 줄 대기열로 차례대로 보내고, `publish()`는 대기열이 빈 뒤 RPC를 부른다. 변경 수는 매 쓰기 뒤 서버에서 다시 읽는다(화면 계산 아님).
4. **바뀐 칸 표시는 최신 버전 문서와 id로 비교하는 최선 노력.** `price_doc`을 TS로 다시 만들지 않는다. 기준은 서버의 변경 수다.
5. **삭제 허용(확인 창), 숨김을 앞에 둔다.** 버전은 고정 문서라 이미 만든 견적은 영향이 없다. 지운 옵션을 조건이 쓰면 적용 검사가 막는다.
6. **만들지 않는 편집기:** `template_key`, 옵션 `attrs`(스펙 §2 단계 2), 지역 키워드는 쉼표로 구분한 한 칸.
7. **적용 실패는 문구 + 항목 이름까지.** 해당 줄로 이동하는 기능은 만들지 않는다.
8. **동시 편집은 마지막 쓰기가 이긴다.** 알려진 한계로 두고 막지 않는다.
9. **순서는 ▲▼ 버튼.** 처음 옮길 때 범위 안 행에 1..n을 다시 매긴 뒤 맞바꾼다(기본값이 모두 0이라 맞바꾸기만으로는 안 바뀐다). 옵션의 범위는 같은 그룹.
10. **비율 그룹의 옵션과 비율 자동 항목은 % 입력(0~100), 원 서식 없음.**
11. **표는 모든 폭에서 `<table>` 하나.** 640px 미만에서는 이름·판매가 외 열을 숨기고, 이름 칸의 펼침 버튼이 다음 `<tr>`(colspan)에 나머지 입력을 보인다.

## 디자인 기준(설계 제안 3개 비교 후 확정)

- 화면 틀 `.catalog { max-width: 1040px; margin: 0 auto; padding: 0 16px 48px }`. 인증 화면용 `.card`(380px)·`.segmented`는 쓰지 않는다.
- 고정 띠 `.catalog-bar`: `position: sticky; top: 0; z-index: 10; min-height: 56px`, 흰 바탕, 아래 선 `#e5e7eb`. 내용 "적용하지 않은 변경 N건" + `.primary` 적용(0건이면 비활성). 바로 아래 `.alert`. `html { scroll-padding-top: 72px }`로 포커스가 띠에 가리지 않게 한다.
- 탭: `role="tablist"`/`tab`/`tabpanel`, `aria-selected`, `aria-controls`, 로빙 tabindex, ←→ Home End. 탭 높이 44px, 활성 탭 아래 2px `#7d6451`, 640px 미만 가로 스크롤.
- 표: `<th scope="col">`, 이름은 `<th scope="row">`. 칸 입력은 `aria-label="3연동 판매가"`처럼 `행 이름 + 열 이름`. 금액 열 오른쪽 정렬, `font-variant-numeric: tabular-nums`. 금액 입력은 `type="text" inputmode="numeric"`, 칸 밖에 "원"(비율은 "%"), 서식은 blur 때.
- 원가 빈 칸: placeholder 대신 칸 옆 회색 글자 "추정"(`#4a5568`), `aria-describedby`로 "비워 두면 업체 설정의 원가 추정 비율을 씁니다" 연결.
- 바뀐 칸: 배경 `#f6e7d2` + `box-shadow: inset 3px 0 0 #7d6451` + 화면 낭독용 "(적용 전 변경)". 새 행은 이름 칸에 표시.
- 저장 상태: 행마다 상태 칸(시각용, `aria-hidden`) "저장 중"/"저장됨"/"저장 실패"(`#b42318`). 낭독은 화면 전체 `role="status"` 한 곳에 최종 결과만. 초록색 쓰지 않음.
- 입력 오류: `aria-invalid="true"` + `aria-describedby`로 고칠 방법 문구.
- 대상 크기 최소 44px(기존 App.vue와 같음), 버튼 사이 8px. ▲▼는 끝에서 `aria-disabled`(disabled 금지, 포커스 유지).
- 포커스: 추가 → 새 행 이름 칸, 삭제 → 다음 행(없으면 이전 행, 없으면 추가 버튼), 순서 이동 → 같은 버튼.
- 빈 상태: "상품이 없습니다. 첫 상품을 추가하세요." + 추가 버튼(탭마다 같은 틀). 불러오는 중 "불러오는 중…". 중지 업체: `.notice` + 모든 입력 비활성.
- 움직임은 `@media (prefers-reduced-motion: reduce)`에서 끈다.

## Review Focus

1. settings만 있고 cost가 없는 사람(또는 권한이 바뀐 직후의 낡은 세션): 화면에 못 들어가고, 들어와도 쓰기 오류가 "권한이 없습니다"로 보인다 → Task 1 라우터·문구 시험.
2. 마지막 칸을 고치자마자 [적용]: 그 변경이 버전에 들어가야 한다 → Task 3 대기열 시험.
3. 프로모션 정액↔정률, 규칙 종류 ↔ 수량 기준을 바꿀 때 한 번의 쓰기로 함께 바뀌어야 CHECK에 안 걸린다 → Task 2 patch 시험, Task 3 update 시험.
4. 조건 편집기 결과에 키가 하나라도 더 있으면 DB가 23514로 거부한다 → Task 2 모양 시험 + `parsePriceList` 교차 시험.
5. 중지 업체·권한 없음에서 쓰기 시도: 서버에 요청을 보내지 않고 화면은 조회만 → Task 3 읽기 전용 시험.

---

### Task 1: 권한 플래그, 경로, 홈 링크, 오류 문구

**Files:**
- Modify: `apps/web/src/stores/session.ts`(SessionMembership), `apps/web/src/router.ts`, `apps/web/src/pages/HomePage.vue`, `apps/web/src/messages.ts`
- Create: `apps/web/src/pages/PricingPage.vue`(이 단계는 제목 `h1`만 있는 자리)
- Test: `apps/web/src/stores/session.test.ts`, `apps/web/src/router.test.ts`, `apps/web/src/messages.test.ts`

**Interfaces:**
- Produces: `SessionMembership.canEditPricing: boolean` = `effectivePerm(…,'settings') && effectivePerm(…,'cost')`. 라우트 `{ path: '/settings/pricing', name: 'pricing', meta: { title: UI.titles.pricing, requiresAuth: true } }`. `UI.titles.pricing = '가격 설정 | MUNORA'`, `UI.home.pricing = '가격 설정'`. `ERROR_MESSAGES`에 아래 8개 키.

- [ ] **Step 1: 실패하는 시험 작성**

```ts
// router.test.ts (기존 visit 도우미, PricingPage.vue도 vi.mock)
it('settings와 cost가 있으면 /settings/pricing을 연다', async () => {
  expect(await visit('/settings/pricing', SESSION, { role: 'admin', tenant_id: 't1', perms: {}, perm_sets: null, tenants: { name: 'A', status: 'active' } })).toBe('/settings/pricing')
})
it('settings만 있고 cost가 없으면 /로 보낸다', async () => {
  expect(await visit('/settings/pricing', SESSION, { role: 'staff', tenant_id: 't1', perms: { settings: true, cost: false }, perm_sets: null, tenants: { name: 'A', status: 'active' } })).toBe('/')
})
it('상담사(cost만)는 /로 보낸다', async () => { /* role 'counselor', perms {} → '/' */ })
it('비로그인 /settings/pricing은 /login', async () => { expect(await visit('/settings/pricing', null, null)).toBe('/login') })

// session.test.ts
it('canEditPricing: 사장 참, settings만 있는 시공팀 거짓', …)

// messages.test.ts
it.each([
  [{ message: 'percent over 100' }, '비율 항목(판매가·원가)은 100을 넘을 수 없습니다.'],
  [{ message: 'percent promos over 100' }, '정률 할인을 모두 더하면 100%를 넘습니다.'],
  [{ message: 'required group empty' }, '필수 옵션 그룹에 이 상품에서 고를 수 있는 옵션이 없습니다.'],
  [{ message: 'condition option missing' }, '조건에 쓴 옵션이 숨겨졌거나 지워졌습니다.'],
  [{ code: '23514', message: 'new row … violates check constraint' }, '입력값이 허용 범위를 벗어났습니다.'],
  [{ code: '23503', message: '…' }, '연결된 항목이 없어졌습니다. 새로고침해 주세요.'],
  [{ code: '23505', message: '…' }, '이미 있는 항목입니다.'],
  [{ code: '42501', message: 'new row violates row-level security policy …' }, '이 작업을 할 권한이 없습니다.'],
])('messageFor(%o)', (err, text) => expect(messageFor(err)).toBe(text))
```

- [ ] **Step 2: 실패 확인**

Run: `pnpm vitest run apps/web/src`
Expected: 새 시험 FAIL(라우트 없음 → `/`로 감, 문구 키 없음 → `DEFAULT_ERROR`).

- [ ] **Step 3: 구현**

`fetchMembership`이 `canEditPricing`을 함께 계산한다. 가드는 `members`와 같은 모양(비로그인 → `/login`, 소속 없음 → `/no-membership`, 플래그 거짓 → `/`). 홈은 `canEditPricing`일 때 `RouterLink` "가격 설정". 문구는 Step 1 표 그대로.

- [ ] **Step 4: 통과 확인**

Run: `pnpm verify`
Expected: PASS.

- [ ] **Step 5: Commit** — `feat(web): 가격 설정 경로와 권한(settings+cost)`

---

### Task 2: 순수 함수 `lib/pricing.ts`

**Files:**
- Modify: `apps/web/package.json`(`"@munora/pricing": "workspace:*"`, 그 뒤 `pnpm install`)
- Create: `apps/web/src/lib/pricing.ts`
- Test: `apps/web/src/lib/pricing.test.ts`

**Interfaces:**
- Produces (모두 `lib/pricing.ts`에서 export):
  - `MAX_WON = 1_000_000_000_000`
  - `parseWon(text: string): number | null` — 공백·쉼표·끝의 "원"을 지우고 숫자만, 0~MAX_WON 정수. 빈 문자열은 null.
  - `formatWon(n: number): string` — `'1,200,000'`.
  - `parsePct(text: string): number | null` — 0~100 정수.
  - `type CondType = 'always' | 'option' | 'product_flag' | 'context_flag' | 'subtotal_min'`
  - `condOf(type: CondType, value?: string): Cond | null` — `@munora/pricing`의 `Cond`를 키가 정확히 같게 만든다.
  - `buildWhen(match: 'all' | 'any', conds: (Cond | null)[], allowSubtotal: boolean): When | null`
  - `unitPatch(unit: 'fixed' | 'per_qty' | 'per_length' | 'percent', currentBasis: string | null): { unit: string; qty_basis: string | null }` — per_qty면 `currentBasis ?? 'leaves'`, 그 밖에는 null.
  - `promoKindPatch(kind: 'amount' | 'percent', value: number): { kind: string; amount_won: number | null; percent: number | null }`
  - `interface SettingsRow { vat_rate_pct: number; vat_display: 'exclusive' | 'inclusive'; max_discount_pct: number; discount_warn_pct: number; cost_estimate_pct: number }`, `DEFAULT_SETTINGS: SettingsRow` = 10 / 'exclusive' / 50 / 20 / 60
  - `type CatalogKind = 'products' | 'option_groups' | 'options' | 'auto_items' | 'promo_rules' | 'service_areas'`
  - `changedFields(kind: CatalogKind, row: Record<string, unknown>, doc: PriceList | null): Set<string> | 'new'`
  - `changedSettings(row: SettingsRow | null, doc: PriceList | null): Set<string>`
  - `publishErrorText(error: { message?: string; details?: string }, names: (id: string) => string | undefined, users: (optionId: string) => string | undefined): string` — `messageFor` 문구 + ` (이름)`. `required group empty`의 details는 `"상품id 그룹id"` → `"3연동 · 색상"`. `condition option missing`의 details는 없어진 옵션 id → 그 옵션을 조건에 쓰는 프로모션·자동 항목 이름(`users`). `percent promos over 100`은 이름 없음.

**필드 대응(`changedFields`)**: products `name, price, cost, leaves, auto`(+연결·끈 옵션은 칸이 아니라 `'groups'` 키 하나: 보이는 연결 그룹 id 집합 vs `groupIds` 집합, 끈 옵션 집합 vs `disabledOptionIds` 집합) · option_groups `name, select_mode→select, required, unit, qty_basis→qtyBasis` · options `name, price, cost, group_id→groupId` · auto_items `name, price, cost, unit, qty_basis→qtyBasis, when` · promo_rules `name, kind, coalesce(amount_won, percent)→value, when` · service_areas `name, fee`. null과 키 없음은 같다. 숨긴 행이 문서에 있으면 `{'hidden'}`, 숨기지 않은 행이 문서에 없으면 `'new'`, 숨긴 행이 문서에도 없으면 빈 집합. 연결 집합은 스토어가 행에 `group_ids`, `disabled_option_ids`로 붙여 넘긴다.

- [ ] **Step 1: 실패하는 시험 작성**

```ts
it.each([['1,200,000', 1_200_000], ['1200000원', 1_200_000], [' 0 ', 0], ['', null], ['-1', null], ['1.5', null], ['1000000000001', null]])('parseWon(%s)', (t, n) => expect(parseWon(t)).toBe(n))
it('formatWon', () => expect(formatWon(1_200_000)).toBe('1,200,000'))
it.each([['10', 10], ['100', 100], ['101', null], ['3.5', null]])('parsePct(%s)', (t, n) => expect(parsePct(t)).toBe(n))

it('condOf는 DB valid_when과 같은 키만 만든다', () => {
  expect(condOf('always')).toEqual({ type: 'always' })
  expect(condOf('product_flag')).toEqual({ type: 'product_flag', flag: 'auto' })
  expect(condOf('option', 'o1')).toEqual({ type: 'option', optionId: 'o1' })
  expect(condOf('context_flag', ' kick ')).toEqual({ type: 'context_flag', flag: 'kick' })
  expect(condOf('subtotal_min', '3,000,000')).toEqual({ type: 'subtotal_min', amount: 3_000_000 })
  expect(condOf('option', '')).toBeNull()
  expect(condOf('context_flag', '  ')).toBeNull()
})
it('buildWhen: 자동 항목은 최소 금액 조건 불가, 잘못된 조건이 하나라도 있으면 null', () => {
  expect(buildWhen('all', [condOf('subtotal_min', '1')], false)).toBeNull()
  expect(buildWhen('any', [condOf('always'), null], true)).toBeNull()
  expect(buildWhen('any', [], true)).toEqual({ match: 'any', conds: [] })
})
it('buildWhen 결과는 엔진이 받는다', () => {
  const when = buildWhen('all', [condOf('product_flag'), condOf('option', 'o1'), condOf('subtotal_min', '3000000')], true)!
  const doc = { version: 1, settings: { vatRatePct: 10, vatDisplay: 'exclusive', maxDiscountPct: 50, discountWarnPct: 20, costEstimatePct: 60 },
    products: [], groups: [{ id: 'g', name: 'G', select: 'single', required: false, unit: 'fixed' }],
    options: [{ id: 'o1', groupId: 'g', name: 'O', price: 0 }], autoItems: [],
    promos: [{ id: 'p', name: 'P', kind: 'amount', value: 1, when }], areas: [] }
  expect(() => parsePriceList(doc)).not.toThrow()
})
it('unitPatch·promoKindPatch는 함께 바뀌어야 하는 열을 한 번에 만든다', () => {
  expect(unitPatch('per_qty', null)).toEqual({ unit: 'per_qty', qty_basis: 'leaves' })
  expect(unitPatch('per_qty', 'handle_leaves')).toEqual({ unit: 'per_qty', qty_basis: 'handle_leaves' })
  expect(unitPatch('fixed', 'leaves')).toEqual({ unit: 'fixed', qty_basis: null })
  expect(promoKindPatch('percent', 3)).toEqual({ kind: 'percent', percent: 3, amount_won: null })
  expect(promoKindPatch('amount', 50_000)).toEqual({ kind: 'amount', amount_won: 50_000, percent: null })
})
describe('changedFields', () => {
  // DOC: products [{id:'p1', name:'3연동', price:1200000, leaves:3, auto:false, groupIds:['g1'], disabledOptionIds:[]}],
  //      groups [{id:'g1', …, select:'single', unit:'fixed'}], promos [{id:'r1', kind:'amount', value:50000, when:W}]
  it('판매가만 바뀜 → {price}', …)          // row price 1300000 → new Set(['price'])
  it('원가 null과 키 없음은 같다', …)        // row cost null → 빈 집합
  it('문서에 없는 보이는 행 → new', …)
  it('숨긴 행이 문서에 있음 → {hidden}', …)
  it('그룹 select_mode는 select와 비교', …)  // 'multi' → {'select_mode'}
  it('프로모션 정액 금액은 value와 비교', …) // amount_won 40000 → {'amount_won'}
  it('연결 그룹 집합이 다르면 {groups}', …)  // group_ids ['g1','g2'] → {'groups'}
})
it('changedSettings: 설정 행이 없으면 기본값과 비교', () => {
  expect(changedSettings(null, DOC).size).toBe(0)
  expect(changedSettings({ vat_rate_pct: 0, vat_display: 'exclusive', max_discount_pct: 50, discount_warn_pct: 20, cost_estimate_pct: 60 }, DOC)).toEqual(new Set(['vat_rate_pct']))
})
it('publishErrorText', () => {
  const names = (id: string) => ({ p1: '3연동', g1: '색상', o6: '야간' } as Record<string, string>)[id]
  const users = (id: string) => (id === 'o7' ? '자동+센서' : undefined)
  expect(publishErrorText({ message: 'required group empty', details: 'p1 g1' }, names, users)).toBe('필수 옵션 그룹에 이 상품에서 고를 수 있는 옵션이 없습니다. (3연동 · 색상)')
  expect(publishErrorText({ message: 'percent over 100', details: 'o6' }, names, users)).toBe('비율 항목(판매가·원가)은 100을 넘을 수 없습니다. (야간)')
  expect(publishErrorText({ message: 'condition option missing', details: 'o7' }, names, users)).toBe('조건에 쓴 옵션이 숨겨졌거나 지워졌습니다. (자동+센서)')
  expect(publishErrorText({ message: 'percent promos over 100' }, names, users)).toBe('정률 할인을 모두 더하면 100%를 넘습니다.')
})
```

- [ ] **Step 2: 실패 확인** — Run: `pnpm vitest run apps/web/src/lib/pricing.test.ts` → FAIL(모듈 없음)
- [ ] **Step 3: 구현** — 위 Interfaces 그대로. 연결 집합 비교는 정렬 없이 집합으로.
- [ ] **Step 4: 통과 확인** — Run: `pnpm verify` → PASS
- [ ] **Step 5: Commit** — `feat(web): 가격 설정 순수 함수(금액·조건·바뀐 칸·오류)`

---

### Task 3: 스토어 `stores/pricing.ts`

**Files:**
- Create: `apps/web/src/stores/pricing.ts`
- Test: `apps/web/src/stores/pricing.test.ts`(members.test.ts처럼 `../lib/supabase`를 `vi.mock`, `from(table)`가 select·insert·update·delete·eq·order 체인을 돌려주는 가짜, 호출 순서를 `h.log`에 남김)

**Interfaces:**
- Consumes: `useSession().membership.canEditPricing/suspended/tenantId`, Task 2 전부.
- Produces `usePricing()`:
  - 행 타입(이 파일에서 export, 열 이름은 0011 그대로 snake_case): `ProductRow { id, name, price, cost: number | null, leaves, auto, sort_order, hidden }`, `GroupRow { id, name, select_mode, required, unit, qty_basis: string | null, sort_order, hidden }`, `OptionRow { id, group_id, name, price, cost: number | null, sort_order, hidden }`, `AutoItemRow { id, name, price, cost: number | null, unit, qty_basis: string | null, when: When, sort_order, hidden }`, `PromoRow { id, name, kind, amount_won: number | null, percent: number | null, when: When, sort_order, hidden }`, `AreaRow { id, name, fee, keywords: string[], sort_order }`. select는 이 열만 읽는다(`template_key`·`attrs` 제외, 판정 6).
  - 상태: `products: Ref<ProductRow[]>`, `groups: Ref<GroupRow[]>`, `options: Ref<OptionRow[]>`, `autoItems: Ref<AutoItemRow[]>`, `promos: Ref<PromoRow[]>`, `areas: Ref<AreaRow[]>`, `links: Ref<{ product_id: string; group_id: string }[]>`, `disabled: Ref<{ product_id: string; option_id: string }[]>`, `settings: Ref<SettingsRow | null>`, `published: Ref<PriceList | null>`, `pending: Ref<number | null>`, `loading`, `publishing`, `loadError: Ref<string>`, `publishError: Ref<string>`, `status: Ref<Record<string, 'saving' | 'saved' | 'error'>>`(키 `${kind}:${id}`), `announce: Ref<string>`, `readonly: ComputedRef<boolean>`(멤버십 없음·`!canEditPricing`·`suspended`).
  - `load(): Promise<void>` — 표 9개(정렬 `sort_order, id`), `rpc('price_list_current')`의 `doc`, `rpc('price_list_pending')`.
  - `update(kind: CatalogKind, id: string, patch: Record<string, unknown>): Promise<boolean>`
  - `add(kind: CatalogKind, values: Record<string, unknown>): Promise<string | null>` — 새 행 `sort_order` = 범위 안 최댓값 + 1, `.insert(values).select().single()`로 받은 행을 목록에 넣고 id를 돌려준다.
  - `remove(kind: CatalogKind, id: string): Promise<boolean>` — 성공하면 로컬에서 그 행과 딸린 옵션·연결·끈 옵션도 뺀다(DB cascade와 같게).
  - `setLink(productId: string, groupId: string, on: boolean): Promise<boolean>`, `setDisabled(productId: string, optionId: string, off: boolean): Promise<boolean>`
  - `move(kind: CatalogKind, id: string, dir: -1 | 1): Promise<boolean>` — 판정 9.
  - `saveSettings(patch: Partial<SettingsRow>): Promise<boolean>` — 행 없으면 `insert({ ...patch })`(tenant_id는 DB 기본값), 있으면 `update(patch).eq('tenant_id', tenantId)`.
  - `publish(): Promise<boolean>` — 대기열이 빈 뒤 `rpc('price_list_publish')`, 성공 시 `price_list_current`·`pending` 다시 읽기, 실패 시 `publishError = publishErrorText(…)`.
  - `idle(): Promise<void>` — 대기열이 빌 때 풀린다.
- 규칙: 모든 쓰기는 하나의 Promise 사슬(대기열)로 차례대로. `readonly`면 쓰기 함수는 서버를 부르지 않고 `false`/`null`. 쓰기 성공 뒤 로컬 행을 patch로 갱신하고 `status='saved'`, `pending`을 다시 읽는다. 실패하면 로컬 행은 그대로, `status='error'`, `announce = messageFor(e)`. 사용자·업체가 바뀌면 members 스토어처럼 `epoch`를 올려 모두 비운다.

- [ ] **Step 1: 실패하는 시험 작성**

```ts
it('update는 고친 열만 보내고 id로 거른다', async () => {
  await store.update('products', 'p1', { price: 1_300_000 })
  expect(h.update).toHaveBeenCalledWith({ price: 1_300_000 })
  expect(h.eq).toHaveBeenCalledWith('id', 'p1')
  expect(store.products[0].price).toBe(1_300_000)
  expect(store.status['products:p1']).toBe('saved')
})
it('쓰기 뒤 변경 수를 서버에서 다시 읽는다', …)   // h.log: ['update:products', 'rpc:price_list_pending']
it('실패하면 로컬 값을 바꾸지 않고 오류를 알린다', …) // update → { error: { code: '23514' } } → price 그대로, status 'error', announce '입력값이 허용 범위를 벗어났습니다.'
it('적용은 진행 중인 저장이 끝난 뒤에 부른다', async () => {
  h.update.mockReturnValueOnce(later({ error: null }, 20))
  const saving = store.update('options', 'o1', { price: 10 })
  await store.publish()
  await saving
  expect(h.log.indexOf('update:options')).toBeLessThan(h.log.indexOf('rpc:price_list_publish'))
})
it('적용 실패는 항목 이름이 붙은 문구', …)          // rpc error { message: 'required group empty', details: 'p1 g1' } → publishError '… (3연동 · 색상)'
it('프로모션 종류 바꾸기는 한 번의 update', …)      // store.update('promo_rules', 'r1', promoKindPatch('percent', 3)) → update 1회, 인자 { kind, percent, amount_won: null }
it('업체 설정 행이 없으면 insert, 있으면 update', …) // upsert 호출 없음
it('순서: 모두 0이면 1..n으로 매기고 맞바꾼다', async () => {
  // 같은 그룹 옵션 o1,o2,o3 (sort_order 0) → move('options','o2',-1)
  // update 인자 순서: o2 {sort_order:1}, o1 {sort_order:2}, o3 {sort_order:3}; 로컬 순서 o2,o1,o3
})
it('읽기 전용(중지 업체)이면 서버를 부르지 않는다', …) // suspended → update false, h.update 호출 0
it('삭제하면 딸린 옵션·연결도 로컬에서 뺀다', …)     // remove('option_groups','g1') → options·links에서 g1 관련 행 없음
it('사용자가 바뀌면 비운다', …)
```

- [ ] **Step 2: 실패 확인** — Run: `pnpm vitest run apps/web/src/stores/pricing.test.ts` → FAIL(모듈 없음)
- [ ] **Step 3: 구현** — Interfaces와 규칙 그대로.
- [ ] **Step 4: 통과 확인** — Run: `pnpm verify` → PASS
- [ ] **Step 5: Commit** — `feat(web): 가격 설정 스토어(대기열 저장·적용)`

---

### Task 4: 화면 틀과 상품 탭

**Files:**
- Modify: `apps/web/src/pages/PricingPage.vue`, `apps/web/src/messages.ts`(`UI.pricing`)
- Create: `apps/web/src/components/pricing/ProductsTab.vue`, `apps/web/src/components/pricing/MoneyInput.vue`

**Interfaces:**
- Consumes: Task 3 `usePricing()`, Task 2 `changedFields`, `parseWon/formatWon/parsePct`.
- Produces: `PricingPage.vue` — 고정 띠, 탭 목록(다섯 개, 이 단계에서는 상품 탭만 내용이 있고 나머지 패널은 Task 5~7이 채운다), `role="status"` 한 곳(`store.announce`), 디자인 기준의 CSS(이 파일의 `<style>`, 클래스는 `.catalog`·`.catalog-bar`·`.catalog-tabs`·`.catalog-table`·`.changed`·`.save-state`·`.estimate`로 시작). 탭 컴포넌트 공통 props 없음(각자 `usePricing()`).
- Produces: `MoneyInput.vue` — props `{ modelValue: number | null; label: string; unit: 'won' | 'pct'; allowEmpty?: boolean; changed?: boolean; disabled?: boolean }`, emits `commit(value: number | null)`만(change 때, 값이 유효하고 바뀌었을 때). 잘못된 값이면 `aria-invalid`와 안내 문구(원: "0 이상 1조 이하의 정수", %: "0~100 정수"), 마지막 입력은 지우지 않는다.
- 상품 탭 열: 순서(▲▼) · 이름 · 판매가 · 원가 · 문짝 수 · 자동 · 숨김 · 상태 · 삭제. 펼침 영역(모든 폭): 연결된 옵션 그룹 체크 목록(`setLink`), 연결된 그룹마다 옵션별 "이 상품에서 쓰기" 체크(`setDisabled`). 640px 미만은 이름·판매가·펼침 버튼만.
- `UI.pricing` 문구(이 단계 분량): `heading '가격 설정'`, `pending: (n) => \`적용하지 않은 변경 ${n}건\``, `publish '적용'`, `confirmPublish: (n) => \`변경 ${n}건을 적용할까요? 적용한 뒤 만드는 견적부터 새 가격이 쓰입니다.\``, `published: (seq) => \`가격표 ${seq}번을 적용했습니다.\``, 탭 이름 다섯 개, `saved '저장됨'`, `saving '저장 중'`, `saveFailed '저장 실패'`, `estimate '추정'`, `estimateHint`, `changedSr '(적용 전 변경)'`, `suspended`(MembersPage와 같은 문장), 상품 빈 상태·추가·삭제 확인 `confirmDelete: (name) => \`${name}을(를) 지울까요? 이미 만든 견적에는 영향이 없습니다. 다시 쓸 수 있게 두려면 숨김을 쓰세요.\``.

- [ ] **Step 1: 구현** — 위 Interfaces. 진입 시 `store.load()`, 떠날 때 할 일 없음. [적용]은 `pending === 0`이거나 `readonly`면 비활성, 누르면 `confirm` 뒤 `publish()`, 성공 문구는 `announce`.
- [ ] **Step 2: 확인** — Run: `pnpm verify` → PASS(타입·린트). 화면 확인은 Task 8.
- [ ] **Step 3: Commit** — `feat(web): 가격 설정 화면 틀과 상품 탭`

---

### Task 5: 옵션 그룹 탭

**Files:**
- Create: `apps/web/src/components/pricing/GroupsTab.vue`
- Modify: `apps/web/src/pages/PricingPage.vue`(패널 연결), `apps/web/src/messages.ts`

**Interfaces:**
- Consumes: Task 3·4.
- 그룹마다 한 덩어리(`<section>`, 제목 = 그룹 이름 입력): 규칙 종류 select(고정 `fixed`·수량당 `per_qty`·m당 `per_length`·비율 `percent`, 바꾸면 `update(…, unitPatch(…))`), 수량 기준 select(`per_qty`일 때만: 문짝 수 `leaves`·손잡이 단 문짝 `handle_leaves`·유리 수 `panes`), 선택 방식(하나 `single`/여러 개 `multi`), 필수 체크, 숨김, ▲▼, 삭제. 연결된 상품 칩(읽기 전용 이름 목록, 연결은 상품 탭에서). 옵션 표: 이름 · 판매가 · 원가 · 숨김 · ▲▼ · 상태 · 삭제. 그룹이 `percent`면 `MoneyInput unit="pct"`(판정 10).
- 그룹 추가 기본값 `{ name: '새 옵션 그룹', select_mode: 'single', required: false, unit: 'fixed' }`, 옵션 추가 기본값 `{ group_id, name: '새 옵션', price: 0 }`. 그룹 삭제 확인 문구는 "옵션 N개와 상품 연결도 함께 지워집니다"를 붙인다.

- [ ] **Step 1: 구현** · **Step 2:** `pnpm verify` → PASS · **Step 3: Commit** — `feat(web): 옵션 그룹 탭`

---

### Task 6: 프로모션 탭(할인 + 자동 추가 항목)과 조건 편집기

**Files:**
- Create: `apps/web/src/components/pricing/RulesTab.vue`, `apps/web/src/components/pricing/CondEditor.vue`
- Modify: `apps/web/src/pages/PricingPage.vue`, `apps/web/src/messages.ts`

**Interfaces:**
- Consumes: Task 2 `condOf`, `buildWhen`, `promoKindPatch`, `unitPatch`; Task 3.
- `CondEditor.vue` — props `{ modelValue: When; allowSubtotal: boolean; options: { id: string; label: string }[]; label: string; disabled?: boolean }`, emits `commit(when: When)`. 안에 일치 방식 select(모두 충족 `all`/하나라도 `any`, 라벨 "조건 일치 방식"), 조건 줄마다 종류 select(항상·옵션 선택됨·자동 상품·현장 표시·소계 이상(allowSubtotal일 때만)) + 값 칸(옵션 선택됨 = 옵션 select `"그룹 · 옵션"`, 현장 표시 = 글자, 소계 이상 = 원 입력, 나머지 = 없음) + 삭제, "조건 추가". 줄이 모두 유효할 때만 `buildWhen`으로 만든 값을 `commit`. 종류를 바꾸면 포커스를 새 값 칸으로.
- 할인 표: 이름 · 종류(정액/정률, 바꾸면 `promoKindPatch`) · 값(정액 원, 정률 %) · 조건(펼침 영역의 CondEditor, `allowSubtotal: true`) · 숨김 · ▲▼ · 상태 · 삭제. 추가 기본값 `{ name: '새 할인', kind: 'amount', amount_won: 0, when: { match: 'all', conds: [] } }`.
- 자동 추가 항목 표: 이름 · 규칙 종류(+수량 기준) · 판매가(비율이면 %) · 원가 · 조건(`allowSubtotal: false`) · 숨김 · ▲▼ · 상태 · 삭제. 추가 기본값 `{ name: '새 자동 항목', price: 0, unit: 'fixed', when: { match: 'all', conds: [{ type: 'context_flag', flag: '새 표시' }] } }`(빈 조건은 "항상"과 같아 모든 견적에 붙으므로 피한다). 안내 문구: "현장 표시는 견적 화면에서 고르는 표시 이름입니다(예: kick)."

- [ ] **Step 1: 구현** · **Step 2:** `pnpm verify` → PASS · **Step 3: Commit** — `feat(web): 프로모션·자동 항목 탭과 조건 편집기`

---

### Task 7: 출장 지역 탭과 업체 설정 탭

**Files:**
- Create: `apps/web/src/components/pricing/AreasTab.vue`, `apps/web/src/components/pricing/SettingsTab.vue`
- Modify: `apps/web/src/pages/PricingPage.vue`, `apps/web/src/messages.ts`

**Interfaces:**
- 지역 표: 이름 · 출장비(원) · 키워드(쉼표 구분 한 칸, 저장 시 `split(',')`·trim·빈 값 제거, 표시 시 `join(', ')`) · ▲▼ · 상태 · 삭제. 추가 기본값 `{ name: '새 지역', fee: 0 }`.
- 업체 설정: 부가세율(%), 부가세 표시(별도 `exclusive`/포함 `inclusive`), 상담자 할인율 상한(%), 할인 경고 기준(%), 원가 추정 비율(%). 저장은 칸마다 `saveSettings({ 열: 값 })`. 바뀐 칸은 `changedSettings`. 표시값은 행이 없으면 기본값 10 / exclusive / 50 / 20 / 60.

- [ ] **Step 1: 구현** · **Step 2:** `pnpm verify` → PASS · **Step 3: Commit** — `feat(web): 출장 지역·업체 설정 탭`

---

### Task 8: 브라우저 확인(로컬)

**Files:**
- Modify: `.gitignore`(`.env.*.local` 한 줄). 발견한 문제는 해당 Task 파일을 고치고 그 Task의 시험부터 다시.

준비(원격·스테이징 키를 쓰지 않는다):
1. `pnpm db:start`(이미 떠 있으면 생략), `pnpm db:reset`.
2. `.gitignore`에 `.env.*.local`을 더해 커밋한다(지금은 `.env`, `.env.local`만 무시된다). `pnpm exec supabase status`에서 로컬 API URL과 로컬 anon 키를 읽어, 저장소 루트에 `.env.development.local`을 만들고 `git check-ignore`로 무시되는지 확인한다: `VITE_SUPABASE_URL=http://127.0.0.1:54321`, `VITE_SUPABASE_ANON_KEY=<로컬 anon>`. 이 파일은 확인이 끝나면 지운다(루트 `.env.local`은 스테이징용이라 건드리지 않는다).
3. 개발 서버는 이미 있는 `.claude/launch.json`의 `web` 구성(포트 5173)으로 `preview_start`해 브라우저 창에서 연다. Vite는 `.env.development.local`을 `.env.local`보다 먼저 쓴다.
4. 로컬 화면에서 시험 계정 `owner@p1c.test`로 가입(로컬은 확인 메일 꺼짐, 비밀번호는 시험 값을 새로 만든다). 로컬 DB에 업체와 사장 소속을 넣는다: `pnpm exec supabase db query "insert into public.tenants (name, slug) values ('확인 업체', 'p1c-check'); insert into public.memberships (tenant_id, user_id, role) select t.id, u.id, 'owner' from public.tenants t, auth.users u where t.slug = 'p1c-check' and u.email = 'owner@p1c.test';"`. 영업팀 확인용 `staff@p1c.test`도 같은 방식(role `staff`).

확인 목록(각각 통과/실패를 장부에 적는다):
- [ ] 홈에 "가격 설정" 링크, `/settings/pricing` 진입, 제목에 포커스.
- [ ] 상품 추가 → 이름 칸 포커스, 판매가 `1200000` 입력 후 Tab → "1,200,000", "저장됨", 띠 변경 수 증가, 칸 강조.
- [ ] 판매가에 `-1` → 오류 문구·`aria-invalid`, 서버 요청 없음.
- [ ] 옵션 그룹(필수, 고정) + 옵션 2개, 상품에 연결, 상품 펼침에서 옵션 하나 끄기.
- [ ] 정률 할인 3% + 최소 금액 조건, 자동 항목(현장 표시 kick).
- [ ] [적용] → 확인 창 → "가격표 1번을 적용했습니다." 변경 수 0, 강조 사라짐.
- [ ] 필수 그룹 옵션을 모두 숨기고 [적용] → `.alert`에 "필수 옵션 그룹에 … (상품 · 그룹)".
- [ ] 정률 할인을 정액으로 바꾸기 → 한 번에 저장(오류 없음).
- [ ] ▲▼로 옵션 순서 바꾸기 → 새로고침 뒤에도 유지, 변경 수 1.
- [ ] 375px 폭: 탭 가로 스크롤, 표는 이름·판매가, 펼침으로 나머지 편집.
- [ ] 키보드만으로 탭 이동(←→), 입력, 펼침, 적용.
- [ ] `staff@p1c.test`: 홈에 링크 없음, 주소 직접 입력 시 홈으로.
- [ ] 로컬 DB에서 업체를 `suspended`로 바꾸고 새로고침 → 안내 + 입력 비활성.
- [ ] 브라우저 콘솔 오류 없음.

- [ ] **마무리:** `.env.development.local` 삭제, `git status`에 남은 파일 없음, `pnpm verify` PASS.
