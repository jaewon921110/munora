# p1a 가격 엔진 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 가격표 문서 + 선택 + 문맥으로 견적 금액을 계산하는 순수 엔진 `@munora/pricing`을 만든다(DB·화면 없음).

**Architecture:** `packages/pricing` 새 워크스페이스 패키지. zod로 가격표 문서를 검증하는 `parsePriceList`, 금액을 계산하는 `price`. 브라우저·Deno에서 같은 코드가 돌도록 Node 전용 API를 쓰지 않는다. 기존 앱 기본값을 시험 자료로 옮겨 기존 자체 검사 기대값을 재현한다.

**Tech Stack:** TypeScript 5.9, zod 4(새 의존성, 이 패키지에만), Vitest 5(루트 `pnpm test`).

**Spec:** `docs/superpowers/specs/2026-12-07-catalog-pricing-design.md` (§6이 이 계획의 범위). 근거: `docs/analysis/2026-12-07-legacy-pricing.md`, `_legacy-jungmun/jungmun-mvp.html:961-1053, 1337-1364`, `_legacy-jungmun/tests/selftest.js:17-47`.

## Global Constraints

- 금액은 원 단위 정수만. 항목마다 `Math.round` 1회(음수 줄은 양수로 계산 후 부호만 바꾼다). 모든 출력 금액 `Number.isSafeInteger`.
- 이번 단계 규칙 종류: 고정 · 수량당 · 길이당(폭 m당) · 비율 · 조건 · 업체 설정. ㎡당(`per_area`)·구간표(`table`)는 열거에만 있고 쓰면 `unsupported_rule`로 거부.
- 현금 결제 부가세 면제는 없다. 부가세 표시(별도/포함)는 금액을 바꾸지 않는다.
- 계산 순서: 항목 → 소계 → 프로모션(정률·최소 금액 조건 모두 할인 전 소계 기준) → 상담자 할인(0~상한으로 자름) → 공급가 → 부가세 → 합계.
- 할인이 금액보다 크면 공급가 0에서 멈추고 경고 `discount_exceeds_amount`(오류 아님).
- 업체 설정 기본값: 부가세 10%, 할인율 상한 50%, 경고 기준 20%, 원가 추정 60%.
- 출장 지역 미선택이면 출장비 줄 없음.
- 패키지는 기존 `@munora/schema`와 같은 형태(`"type":"module"`, `main`/`types`/`exports` = `./src/index.ts`, `typecheck` 스크립트, `tsconfig`는 `../../tsconfig.base.json` 상속).
- 오류는 `PricingError`(`code` 필드) 하나로 던진다. 화면 문구는 이 단계에서 만들지 않는다.

## Review Focus

- 상품에서 꺼 둔 옵션(예: 수동 3연동에 자동문 센서)을 선택에 넣음 → `option_not_allowed` 오류 (Task 2 시험).
- 단일 선택 그룹에 옵션 2개, 필수 그룹 비어 있음 → 각각 `too_many_options`, `required_missing` (Task 2 시험).
- 폭·수량·직접 입력 단가에 음수·소수 수량·NaN·Infinity → `invalid_input`, NaN이 금액으로 새지 않음 (Task 2 시험).
- 문맥에 수량 기준 값이 없음(3D 없이 계산) → 상품의 문짝 수로 계산(기존 앱 `lineAmount` 대체값과 같음) (Task 2 시험).
- 최소 금액 조건 경계(소계 정확히 3,000,000 / 2,999,999) → 경계값 포함 적용, 1원 모자라면 미적용 (Task 4 시험).

---

## 파일

- `packages/pricing/package.json`, `packages/pricing/tsconfig.json`
- `packages/pricing/src/index.ts` — 공개 내보내기만
- `packages/pricing/src/schema.ts` — 문서·선택·문맥 타입과 zod 스키마, `parsePriceList`
- `packages/pricing/src/errors.ts` — `PricingError`
- `packages/pricing/src/price.ts` — `price`
- `packages/pricing/src/legacy.fixture.ts` — 기존 앱 기본값 가격표(시험 전용)
- 시험: `schema.test.ts`, `price.test.ts`, `legacy.test.ts`, `property.test.ts` (모두 `packages/pricing/src/`)

### Task 1: 패키지와 가격표 문서 검증

**Files:**
- Create: `packages/pricing/package.json`, `packages/pricing/tsconfig.json`, `packages/pricing/src/{index,schema,errors}.ts`
- Test: `packages/pricing/src/schema.test.ts`

**Interfaces:**
- Produces (`schema.ts`, `index.ts`에서 내보냄):
  ```ts
  type RuleUnit = 'fixed' | 'per_qty' | 'per_length' | 'percent' | 'per_area' | 'table'
  type QtyBasis = 'leaves' | 'handle_leaves' | 'panes'
  type Cond =
    | { type: 'always' }
    | { type: 'option'; optionId: string }
    | { type: 'product_flag'; flag: 'auto' }
    | { type: 'subtotal_min'; amount: number }
    | { type: 'context_flag'; flag: string }
  type When = { match: 'all' | 'any'; conds: Cond[] }
  interface PriceList {
    version: 1
    settings: { vatRatePct: number; vatDisplay: 'exclusive' | 'inclusive'; maxDiscountPct: number; discountWarnPct: number; costEstimatePct: number }
    products: { id: string; name: string; price: number; cost?: number; leaves: number; auto: boolean; groupIds: string[]; disabledOptionIds: string[] }[]
    groups: { id: string; name: string; select: 'single' | 'multi'; required: boolean; unit: RuleUnit; qtyBasis?: QtyBasis }[]
    options: { id: string; groupId: string; name: string; price: number; cost?: number }[]
    autoItems: { id: string; name: string; price: number; cost?: number; unit: RuleUnit; qtyBasis?: QtyBasis; when: When }[]
    promos: { id: string; name: string; kind: 'amount' | 'percent'; value: number; when: When }[]
    areas: { id: string; name: string; fee: number }[]
  }
  function parsePriceList(input: unknown): PriceList   // 잘못되면 PricingError('invalid_doc' | 'unsupported_rule')
  class PricingError extends Error { code: PricingErrorCode; detail?: string }
  type PricingErrorCode = 'invalid_doc' | 'unsupported_rule' | 'unknown_product' | 'unknown_option' | 'option_not_allowed'
    | 'too_many_options' | 'required_missing' | 'invalid_input'
  ```
- 문서에는 숨김 항목이 없다(숨김은 편집 표의 속성이고, 적용 때 빠진다 — p1b 몫). 금액·단가·원가·`fee`·`amount`는 0 이상 정수, 비율(`percent` 단위 옵션 가격, 정률 `value`, 설정의 `%` 값)은 0~100 정수.

- [ ] **Step 1: 패키지 만들기** — 위 형태로 `package.json`(`name: "@munora/pricing"`), `tsconfig.json`. `pnpm -F @munora/pricing add zod@^4`. `pnpm install` 후 `pnpm typecheck` 통과.
- [ ] **Step 2: 실패하는 시험 작성** — `schema.test.ts`:
  - `parsePriceList(valid)`가 같은 값을 돌려준다(`valid`는 상품 1·그룹 1·옵션 1·지역 1의 최소 문서).
  - 거부(`code === 'invalid_doc'`): 음수 단가, 소수 단가(`1000.5`), 정률 `value: 101`, `vatRatePct: -1`, 옵션의 `groupId`가 없는 그룹, 상품 `groupIds`에 없는 그룹, `disabledOptionIds`에 없는 옵션, 조건의 `optionId`가 없는 옵션, 자동 항목 조건에 `subtotal_min`, `per_qty` 그룹에 `qtyBasis` 없음, **정률 프로모션 `value` 합이 100 초과(60 + 50)**, `version: 2`.
  - 거부(`code === 'unsupported_rule'`): 그룹 `unit: 'per_area'`, 자동 항목 `unit: 'table'`.
  - 정률 합이 정확히 100이면 통과.
- [ ] **Step 3: 실패 확인** — Run: `pnpm test packages/pricing/src/schema.test.ts` · Expected: FAIL(모듈 없음).
- [ ] **Step 4: 구현** — zod 스키마 + `superRefine`으로 참조·합계 검사. zod 오류는 `PricingError('invalid_doc', 첫 이슈 경로)`로 바꾼다. 지원하지 않는 단위는 참조 검사보다 먼저 `unsupported_rule`.
- [ ] **Step 5: 통과 확인** — Run: `pnpm test packages/pricing/src/schema.test.ts` · Expected: PASS. Run: `pnpm verify` · Expected: PASS.
- [ ] **Step 6: Commit** — `feat(pricing): 가격표 문서 스키마와 검증`

### Task 2: 항목 계산

**Files:**
- Create: `packages/pricing/src/price.ts`
- Test: `packages/pricing/src/price.test.ts`

**Interfaces:**
- Consumes: Task 1의 `PriceList`, `PricingError`.
- Produces:
  ```ts
  interface Selection {
    productId: string
    options: Record<string, string[]>      // groupId → 옵션 id (단일 선택도 배열)
    areaId: string | null
    custom: { name: string; qty: number; price: number; cost?: number }[]
    discountPct: number
  }
  interface Context { widthMm: number; heightMm: number; qty: Partial<Record<QtyBasis, number>>; flags: string[] }
  interface LineItem {
    kind: 'product' | 'option' | 'auto' | 'area' | 'custom' | 'promo'
    refId: string | null; name: string; quantity: number; amount: number; cost: number; costEstimated: boolean
  }
  interface Warning { code: 'discount_over_threshold' | 'cost_estimated' | 'discount_exceeds_amount'; count?: number }
  interface Quote {
    items: LineItem[]; subtotal: number; promos: LineItem[]; promoTotal: number; discount: number
    supply: number; vat: number; total: number; cost: number; warnings: Warning[]
  }
  function price(doc: PriceList, sel: Selection, ctx: Context): Quote
  ```
- 이 Task에서는 `items`·`subtotal`·`cost`·`cost_estimated` 경고까지. 나머지 필드는 Task 3 전까지 `promos: []`, `promoTotal: 0`, `discount: 0`, `supply = subtotal`, `vat: 0`, `total = subtotal`.

규칙(항목 하나):
- `fixed`: 단가 × 1. `per_qty`: 단가 × `ctx.qty[qtyBasis] ?? product.leaves`. `per_length`: 단가 × `widthMm` / 1000. `percent`: 단가(%) × (비율이 아닌 항목 합) / 100 — 비율 항목은 다른 항목이 모두 정해진 뒤 계산.
- 금액 = `Math.round(위 값)`. 원가 = `Math.round(같은 수량 × (cost ?? 판매가 × costEstimatePct / 100))`, `cost`가 없으면 `costEstimated: true`.
- 줄 순서: 상품 → 상품 `groupIds` 순서대로 그룹의 선택 옵션(복수 선택은 선택 순서, 옵션마다 1줄) → 조건이 맞는 `autoItems` → 출장 지역(`fee` 0이면 줄 없음) → 직접 입력(수량 × 단가).
- 조건 판정(`When`): `always` 참, `option` = 선택에 그 옵션 있음, `product_flag auto` = 상품 `auto`, `context_flag` = `ctx.flags` 포함, `subtotal_min`은 프로모션 전용(Task 3, 자동 항목에서는 Task 1 스키마가 거부).
- `cost_estimated` 경고: 금액 > 0이고 `costEstimated`인 줄 수(0이면 경고 없음).

- [ ] **Step 1: 실패하는 시험 작성** — `price.test.ts`(시험용 작은 문서를 파일 안에서 만든다):
  - 고정만: 상품 1,000,000 + 고정 옵션 60,000 → `subtotal === 1_060_000`, 줄 2개.
  - `per_qty`(handle_leaves): 단가 40,000, `ctx.qty.handle_leaves = 2` → 80,000. 값이 없으면 상품 `leaves` 3 → 120,000.
  - `per_length`: 단가 33,333, 폭 1250 → 41,666 (`33,333×1.25 = 41,666.25`).
  - 복수 선택: 유리 60,000·90,000 둘 선택 → 두 줄, 합 150,000.
  - 자동 항목: `when: {match:'all', conds:[{type:'context_flag', flag:'kick'}]}` 150,000 — `flags: ['kick']`면 줄 있음, 없으면 없음.
  - 출장 지역 `areaId: null` → 지역 줄 없음. `fee: 0` 지역 → 줄 없음.
  - 직접 입력 `{qty:2, price:15000}` → 30,000, 원가 없으면 18,000(60%)·`costEstimated`.
  - `percent` 단위 옵션 10% → 비율 아닌 항목 합의 10%를 반올림.
  - 오류: 없는 상품 `unknown_product`, 없는 옵션 `unknown_option`, 상품 `disabledOptionIds`의 옵션 `option_not_allowed`, 상품에 연결 안 된 그룹의 옵션 `option_not_allowed`, 단일 그룹에 2개 `too_many_options`, 필수 그룹 비어 있음 `required_missing`.
  - `invalid_input`: `widthMm: -1`, `widthMm: NaN`, `ctx.qty.leaves: 1.5`, 직접 입력 `qty: 0`, `price: -1`, `price: Infinity`, `discountPct: NaN`.
- [ ] **Step 2: 실패 확인** — Run: `pnpm test packages/pricing/src/price.test.ts` · Expected: FAIL.
- [ ] **Step 3: 구현** — `price.ts`. 입력 검사는 계산 전에 한 번(정수여야 하는 것: 수량·단가·원가·폭·높이·`ctx.qty` 값; 0 이상; `discountPct`는 유한 수).
- [ ] **Step 4: 통과 확인** — 같은 명령 · Expected: PASS. `pnpm verify` PASS.
- [ ] **Step 5: Commit** — `feat(pricing): 항목 금액 계산`

### Task 3: 프로모션·할인·부가세

**Files:**
- Modify: `packages/pricing/src/price.ts`
- Test: `packages/pricing/src/price.test.ts`(추가)

**Interfaces:**
- Consumes/Produces: Task 2의 `price`·`Quote` 그대로, 남은 필드를 채운다.

계산(스펙 §6 순서):
1. `promos`: 조건이 맞는 프로모션마다 `kind:'promo'` 줄. 정액 = `-value`, 정률 = `-Math.round(subtotal × value / 100)`. `subtotal_min`은 `subtotal >= amount`. 금액 0인 줄은 넣지 않는다. `promoTotal` = 줄 합(0 이하).
2. `afterPromo = subtotal + promoTotal`. 0 미만이면 0으로 하고 `discount_exceeds_amount` 경고.
3. 할인율 = `discountPct`를 `[0, maxDiscountPct]`로 자름. `discount = Math.round(afterPromo × 율 / 100)`.
4. `supply = afterPromo − discount`. `vat = Math.round(supply × vatRatePct / 100)`. `total = supply + vat`. 원가 `cost` = 항목 원가 합(프로모션 줄 원가 0).
5. `discount_over_threshold`: `subtotal > 0`이고 `(−promoTotal + discount) / subtotal × 100 > discountWarnPct`.

- [ ] **Step 1: 실패하는 시험 작성**:
  - 정액 프로모션 50,000(조건 `product_flag auto` + `option e8`): 자동 상품·e8 선택 → 줄 `amount === -50000`; e8 빠지면 줄 없음.
  - 정률 5%(`always`): 소계 1,550,000 → `-77,500`.
  - 할인율 10% → `discount === Math.round(afterPromo × 0.1)`; 99 → 50으로 자름; 음수 → 0.
  - 부가세 10%: `supply` 1,550,000 → `vat` 155,000, `total` 1,705,000. `vatDisplay: 'inclusive'`여도 같은 금액.
  - 정액 프로모션이 소계보다 큼(소계 100,000, 정액 150,000) → `supply === 0`, `vat === 0`, 경고 `discount_exceeds_amount`.
  - 경고 기준(분모 = 할인 전 소계, `jungmun-mvp.html:1376`과 같음): 할인 합 21% → `discount_over_threshold` 있음, 정확히 20% → 없음.
- [ ] **Step 2: 실패 확인** — Run: `pnpm test packages/pricing/src/price.test.ts` · Expected: 새 시험 FAIL.
- [ ] **Step 3: 구현.**
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS, `pnpm verify` PASS.
- [ ] **Step 5: Commit** — `feat(pricing): 프로모션·할인·부가세`

### Task 4: 기존 앱 골든 시험과 속성 시험

**Files:**
- Create: `packages/pricing/src/legacy.fixture.ts`, `packages/pricing/src/legacy.test.ts`, `packages/pricing/src/property.test.ts`
- Modify: `packages/pricing/src/price.ts`(시험이 찾는 결함이 있을 때만)

**Interfaces:**
- Consumes: Task 1~3의 `parsePriceList`, `price`, 타입들.
- Produces: `export const LEGACY: PriceList`(시험 전용, `index.ts`에서 내보내지 않음).

`LEGACY` 만드는 법(`jungmun-mvp.html:961-1053`을 옮긴다, 숨김 `p4` 제외):
- 상품 = `type` 8개(`t1`~`t8`, `leaves`·`auto` 그대로). 모든 상품의 `groupIds` = 색상·유리·디자인·손잡이·부가 항목 그룹. 자동문 전용 부가 항목(`props.auto: true`인 `e5`·`e6`·`e7`·`e10`)은 `auto: false` 상품의 `disabledOptionIds`.
- 그룹: 색상(단일·필수·`fixed`), 유리(복수·필수·`fixed`), 디자인(단일·필수, `s1`만 고정 0원이고 나머지는 문짝당 — 그룹 단위가 하나여야 하므로 **디자인을 `per_qty`/`leaves`로 두고 `s1` 단가 0**), 손잡이(단일·필수·`per_qty`/`handle_leaves`, `h0` 0원), 부가 항목(복수·선택, 단위별로 그룹을 나눈다: 고정 부가 항목 그룹 + `e4` 하나짜리 `per_length` 그룹).
- 자동 항목: `k1` 고시 막판 150,000 `fixed`, `when: {match:'all', conds:[{type:'context_flag', flag:'kick'}]}`.
- 프로모션: `p1` 정액 50,000 `when all [product_flag auto, option e8]`, `p3` 정액 100,000 `when all [subtotal_min 3,000,000]`.
- 지역: `r1`~`r7`, `r0`(0원).
- 설정: 기본값(§Global Constraints), `vatDisplay: 'exclusive'`.

기본 선택 `BASE`: 상품 `t1`, 색상 `c1`, 유리 `[g1]`, 디자인 `s1`, 손잡이 `h1`, 부가 `[e1]`, 지역 `r1`, 할인 0, 문맥 `{widthMm:1200, heightMm:2300, qty:{handle_leaves:1}, flags:[]}` (`selftest.js:13-14`).

- [ ] **Step 1: 골든 시험 작성** — `legacy.test.ts`, 기대값은 `selftest.js:17-35`과 같다:
  - `parsePriceList(LEGACY)`가 오류 없이 통과.
  - `BASE` → `supply` 1,550,000, `vat` 155,000, `total` 1,705,000.
  - 할인 10 → `supply` 1,395,000. 할인 99 → 775,000.
  - 직접 입력 `{name:'보강', qty:2, price:15000}` → `supply` 1,580,000.
  - `t6` + 부가 `[e1, e8]` → 프로모션 줄 `-50,000`.
  - 손잡이 `handle_leaves: 2` → 손잡이 줄 80,000.
  - 유리 `[g1, g3]` → 60,000·90,000 각 한 줄.
  - `flags:['kick']` → 고시 막판 150,000, 폭 2400·높이 2600이어도 유리+고시 = 210,000.
  - `e4` 단가 33,333으로 바꾼 문서, 폭 1250 → 41,666.
  - 최소 금액 경계: `BASE` + 직접 입력 단가 1,450,000 → 소계 3,000,000, 프로모션 `-100,000`, `supply` 2,900,000. 단가 1,449,999 → 프로모션 없음, `supply` 2,999,999.
  - 현금 결제 사례(`selftest.js:20-23`)는 옮기지 않는다(스펙 결정).
- [ ] **Step 2: 속성 시험 작성** — `property.test.ts`. 외부 라이브러리 없이 시드 고정 난수(작은 mulberry32 함수를 시험 파일 안에)로 `LEGACY` 위에서 500개 조합(상품·옵션·폭 0~5000·`handle_leaves` 0~4·할인 0~100·직접 입력 0~2개·플래그 유무):
  - 모든 금액이 안전한 정수이고 0 이상(프로모션 줄 제외).
  - `subtotal === sum(items.amount)`, `promoTotal === sum(promos.amount)`.
  - `supply === max(0, subtotal + promoTotal) − discount`, `total === supply + vat`.
  - 같은 입력 두 번 → 같은 결과(`toEqual`).
  - 조합에서 오류가 나면 시험 실패(유효한 조합만 만든다: 단일 그룹은 1개, 필수 그룹은 최소 1개, 꺼 둔 옵션 제외).
- [ ] **Step 3: 실행** — Run: `pnpm test packages/pricing` · Expected: PASS. 실패하면 `superpowers:systematic-debugging`으로 원인을 찾아 `price.ts`를 고치고, 기대값은 바꾸지 않는다(기대값은 기존 앱이 검증한 값).
- [ ] **Step 4: 전체 확인** — Run: `pnpm verify` · Expected: PASS.
- [ ] **Step 5: Commit** — `test(pricing): 기존 앱 기대값 골든 시험과 속성 시험`
