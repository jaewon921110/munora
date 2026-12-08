# p2a-1 여러 문 견적 엔진·견적서 문서 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 문 여러 줄을 담은 견적안을 검증·계산하고, 그 결과로 견적서 HTML을 만드는 순수 TS 함수 세 개(`parseQuoteInput`, `priceQuote`, `renderQuoteDoc`)를 `packages/pricing`에 더한다.

**Architecture:** 기존 `price()`의 내부(줄 만들기·조건 판정·프로모션)를 문 단위로 다시 쓰는 대신 **공유**한다. 문마다 상품·옵션·자동 항목·비율 줄 → 문 소계 → 문별 프로모션, 그 위에 계약 전체(출장비·직접 입력·상담자 할인·부가세)를 얹는다. 견적서 HTML은 계산 결과만 받아 문자열을 만드는 함수로, 화면 미리보기(p2a-4)와 Edge Function(p2a-3)이 같은 함수를 쓴다. DB·화면·Edge는 이 계획에 없다.

**Tech Stack:** TypeScript strict, zod 4(이미 의존성), vitest. 브랜치 `feat/p2a-consult-quote-sign`.

**Spec:** `docs/superpowers/specs/2026-12-08-p2a-consult-quote-sign-design.md` §3(결정 3·4), §6, §8. 앞 단계 엔진 설계: `docs/superpowers/specs/2026-12-07-catalog-pricing-design.md` §6.

p2a는 계획 넷으로 나눈다: **p2a-1 엔진·문서(이 계획)** → p2a-2 DB → p2a-3 서명 Edge Function → p2a-4 화면. 각 계획은 앞 계획이 끝난 뒤 쓴다.

## Global Constraints

- 기존 `price(doc, selection, context)`의 동작·시그니처·내보내기는 바꾸지 않는다. 기존 시험(`price.test.ts`, `legacy.test.ts`, `property.test.ts`, `schema.test.ts`, `db-doc.test.ts`, `apps/web/src/lib/pricing.test.ts`)은 수정 없이 통과해야 한다.
- 금액은 원 단위 정수. 반올림은 `Math.round`, 기존 엔진과 같은 위치에서. 결과의 모든 금액은 안전한 정수여야 하고 아니면 `PricingError('invalid_input', ...)`.
- 엔진이 던지는 오류는 `PricingError` 하나(`errors.ts`). 새 코드도 같다. 단, `renderQuoteDoc`의 서명 이미지 검사 실패만 `Error('invalid_signature_image')`.
- 프로모션은 **문마다**: 판정(옵션·소계 하한·문맥 표시)과 계산(정률은 문 소계 기준, 정액은 문마다 1회) 모두 그 문 안에서. 출장비(지역 1회)·직접 입력 항목·상담자 할인·부가세는 **계약 합계**에서(스펙 §3-4, §6).
- 견적서 HTML에 원가·마진을 넣지 않는다. 모든 문자열 값은 HTML 이스케이프. `<script>` 없음(스펙 §8).
- 새 파일은 `packages/pricing/src/` 아래, 공개 API는 `packages/pricing/src/index.ts`에서만 내보낸다. 새 의존성 추가 금지. 상대 import는 기존처럼 확장자 없이(Deno 대응은 p2a-3에서 정한다).
- `pnpm verify`가 통과해야 한다.
- 커밋 꼬리말은 실제 작성 모델을 적는다(`Co-Authored-By: Claude <Model> <noreply@anthropic.com>`).

## Review Focus

1. 프로모션 합이 그 문의 소계보다 큰 문이 있으면 그 문만 0원이 되고 다른 문·출장비·직접 입력 금액은 그대로여야 한다(Task 2 `한 문이 0원으로 깎여도 다른 문은 그대로`).
2. 같은 상품·같은 위치 이름의 문 두 개도 각각 계산된다(실수로 합쳐지거나 거부되지 않음)(Task 2 `같은 문 두 개`).
3. 저장된 할인율이 업체 상한보다 크면 상한으로 잘린다(저장 값 0~100은 통과, 계산에서 자름)(Task 2 `상담자 할인은 상한으로 자른다`).
4. 고객 주소·하단 문구에 줄바꿈·따옴표·꺾쇠가 있어도 견적서 HTML이 깨지거나 태그가 주입되지 않는다(Task 3 `이스케이프`).
5. 문이 많고 금액이 커서 합계가 안전한 정수를 넘으면 틀린 숫자 대신 `invalid_input`(Task 2 `안전한 정수를 넘으면 invalid_input`).

---

### Task 1: 견적안 입력 모양 `parseQuoteInput`

저장(p2a-2)·서명(p2a-3)·화면(p2a-4)이 모두 이 함수로 견적안 입력을 검증한다. 스펙 §5는 `packages/schema`를 적었지만 zod와 `Context`·`QtyBasis` 타입이 `packages/pricing`에 있으므로 여기에 둔다(스펙 §11 빌더 몫).

**Files:**
- Create: `packages/pricing/src/quote-input.ts`
- Create: `packages/pricing/src/quote-input.test.ts`
- Modify: `packages/pricing/src/index.ts`

**Interfaces:**
- Consumes: `Context`(`price.ts`), `PricingError`(`errors.ts`), `qtyBasis` 값 목록 `'leaves' | 'handle_leaves' | 'panes'`(`schema.ts`).
- Produces:
  ```ts
  export interface DoorInput { label: string; productId: string; options: Record<string, string[]>; context: Context }
  export interface CustomItem { name: string; qty: number; price: number; cost?: number }
  export interface QuoteInput { doors: DoorInput[]; areaId: string | null; custom: CustomItem[]; discountPct: number }
  export const QUOTE_LIMITS: { maxDoors: 30; labelMax: 40; customNameMax: 60; maxCustom: 30; maxFlags: 20; maxMm: 100_000 }
  export function parseQuoteInput(input: unknown): QuoteInput   // 실패: PricingError('invalid_input', '<경로>: <메시지>')
  ```

- [ ] **Step 1: 실패하는 시험 쓰기** — `quote-input.test.ts`

  기준 입력 `ok()`: 문 1개 `{ label: '현관', productId: 't1', options: { color: ['c1'] }, context: { widthMm: 1200, heightMm: 2300, qty: {}, flags: [] } }`, `areaId: null`, `custom: []`, `discountPct: 0`.

  ```ts
  it('올바른 입력은 그대로 돌려준다', () => expect(parseQuoteInput(ok())).toEqual(ok()))
  it('위치 이름 앞뒤 공백은 잘라 저장한다', () =>
    expect(parseQuoteInput(withDoor({ label: '  현관 ' })).doors[0].label).toBe('현관'))
  it('같은 위치 이름의 문 두 개를 허용한다', ...)   // doors: [door, door] → 길이 2
  it.each([
    ['문 0개', { doors: [] }],
    ['문 31개', { doors: Array(31).fill(door) }],
    ['위치 이름 공백뿐', withDoor({ label: '   ' })],
    ['위치 이름 41자', withDoor({ label: 'a'.repeat(41) })],
    ['폭 음수', withCtx({ widthMm: -1 })],
    ['폭 소수', withCtx({ widthMm: 1.5 })],
    ['폭 100001', withCtx({ widthMm: 100_001 })],
    ['모르는 수량 기준', withCtx({ qty: { doors: 2 } })],
    ['표시 21개', withCtx({ flags: Array.from({ length: 21 }, (_, i) => `f${i}`) })],
    ['직접 입력 이름 빈칸', { custom: [{ name: ' ', qty: 1, price: 1 }] }],
    ['직접 입력 수량 0', { custom: [{ name: 'a', qty: 0, price: 1 }] }],
    ['직접 입력 단가 음수', { custom: [{ name: 'a', qty: 1, price: -1 }] }],
    ['할인율 101', { discountPct: 101 }],
    ['할인율 소수', { discountPct: 1.5 }],
    ['모르는 키', { ...ok(), extra: 1 }],
    ['문에 모르는 키', withDoor({ note: 'x' })],
  ])('%s → invalid_input', (_n, patch) => expect(codeOf(() => parseQuoteInput({ ...ok(), ...patch }))).toBe('invalid_input'))
  ```
  (`withDoor`·`withCtx`·`codeOf`는 시험 파일 안의 작은 도우미. `codeOf`는 `price.test.ts`의 것과 같은 모양.)

- [ ] **Step 2: 실패 확인**

  Run: `pnpm vitest run packages/pricing/src/quote-input.test.ts`
  Expected: FAIL (`parseQuoteInput` 없음)

- [ ] **Step 3: `parseQuoteInput(input: unknown): QuoteInput` 구현** — zod `strictObject`(모르는 키 거부), 정수는 `z.int()`, 위치 이름·직접 입력 이름은 `trim()` 뒤 길이 검사, 한계값은 `QUOTE_LIMITS`. 첫 issue를 `PricingError('invalid_input', \`${path}: ${message}\`)`로. `index.ts`에서 `parseQuoteInput`, `QUOTE_LIMITS`, 타입 세 개를 내보낸다.

- [ ] **Step 4: 통과 확인**

  Run: `pnpm vitest run packages/pricing`
  Expected: PASS(기존 시험 포함)

- [ ] **Step 5: 커밋**

  ```bash
  git add packages/pricing/src/quote-input.ts packages/pricing/src/quote-input.test.ts packages/pricing/src/index.ts
  git commit -m "feat(pricing): 견적안 입력 검증 parseQuoteInput"
  ```

---

### Task 2: 여러 문 계산 `priceQuote`

**Files:**
- Create: `packages/pricing/src/quote.ts`
- Create: `packages/pricing/src/quote.test.ts`
- Create: `packages/pricing/src/quote.fixture.ts`(`qdoc()`·`golden()`, Task 3도 쓴다)
- Modify: `packages/pricing/src/price.ts`(내부 함수를 문 단위로 공유하도록 나누기만. `price()` 결과는 그대로)
- Modify: `packages/pricing/src/property.test.ts`(속성 시험 추가만, 기존 시험은 그대로)
- Modify: `packages/pricing/src/index.ts`

**Interfaces:**
- Consumes: Task 1의 `QuoteInput`, `parseQuoteInput`; `price.ts`의 `LineItem`, `Warning`, `PriceList`, `parsePriceList`.
- Produces:
  ```ts
  export interface DoorResult {
    label: string
    productId: string
    items: LineItem[]      // kind: 'product' | 'option' | 'auto' (출장비·직접 입력 없음)
    subtotal: number       // items 합
    promos: LineItem[]     // kind 'promo', amount 음수
    promoTotal: number     // promos 합(0 이하)
    net: number            // max(0, subtotal + promoTotal)
  }
  export interface QuoteResult {
    doors: DoorResult[]
    extras: LineItem[]     // kind 'area'(0 또는 1줄) + 'custom'
    base: number           // Σ net + Σ extras.amount  (상담자 할인 기준)
    discount: number
    supply: number
    vat: number
    total: number
    cost: number           // 모든 문 줄 + extras 원가 합
    warnings: Warning[]
  }
  export function priceQuote(doc: PriceList, input: QuoteInput): QuoteResult
  ```

계산 순서(스펙 §6을 코드 규칙으로):
1. `parsePriceList(doc)`, `parseQuoteInput(input)` — 저장된 값도 믿지 않는다.
2. 문마다: 기존 `lineItems`와 같은 규칙으로 상품·옵션·자동 항목 줄을 만들고, **비율 줄은 그 문의 비율 아닌 줄 합 기준**. 프로모션은 `price()`와 같은 `matches` 판정에 그 문의 옵션·상품·문맥·문 소계를 넣는다. `net < 0`이면 0.
3. extras: 출장 지역(요금 0원이면 줄 없음, `price()`와 같음), 직접 입력 줄(원가 없으면 `costEstimatePct` 추정).
4. 상담자 할인율 = `min(maxDiscountPct, max(0, discountPct))`, `discount = round(base × rate / 100)`, `supply = base − discount`, `vat = round(supply × vatRatePct / 100)`, `total = supply + vat`.
5. 경고:
   - `cost_estimated`: 모든 문 줄 + extras 중 `amount > 0 && costEstimated`인 줄 수(0이면 없음).
   - `discount_exceeds_amount`: `net`이 0으로 잘린 문이 있으면 `{ code, count: 그 문 수 }`.
   - `discount_over_threshold`: `gross = Σ subtotal + Σ extras.amount`, `off = −Σ promoTotal + discount`; `gross > 0 && off / gross × 100 > discountWarnPct`.
   - 순서는 `price()`와 같게: `cost_estimated` → `discount_exceeds_amount` → `discount_over_threshold`.
6. 모든 금액이 안전한 정수가 아니면 `PricingError('invalid_input', 'amount over safe integer')`.

`price.ts` 나누기: 상품·옵션·자동 항목 줄 만들기와 비율 채우기, 프로모션 계산을 `price()`와 `priceQuote()`가 함께 부르는 내부 함수로 뺀다. `price()`는 지금처럼 출장비·직접 입력을 비율 기준과 프로모션 기준 소계에 **포함**한 채로 남는다(단일 상품 기존 동작). 같은 규칙을 두 번 쓰지 않는다.

- [ ] **Step 1: 실패하는 시험 쓰기** — `quote.test.ts`

  시험용 가격표 `qdoc()`와 골든 입력 `golden()`은 `quote.fixture.ts`에 둔다:
  - settings: `vatRatePct 10, vatDisplay 'exclusive', maxDiscountPct 50, discountWarnPct 20, costEstimatePct 60`
  - products: `p1 '3연동' 1_000_000 / cost 600_000, leaves 3, groupIds ['color','pct']`; `p2 '여닫이' 500_000 / cost 300_000, leaves 1, groupIds ['color']`
  - groups: `color`(single, required, fixed), `pct`(single, optional, percent)
  - options: `c1 화이트 0/0`, `c2 블랙 60_000/30_000`, `q1 할증 10% price 10 cost 0 (pct)`
  - autoItems: 없음
  - promos: `pa '정액 5만' amount 50_000 when always`; `pb '블랙 10%' percent 10 when option c2`; `pm '100만 이상 3만' amount 30_000 when subtotal_min 1_000_000`
  - areas: `r1 서울 50_000`(cost 없음)

  골든 입력 `golden()`: 문 `현관`(p1, color c2, 1200×2300), 문 `거실`(p2, color c1, 900×2100), `areaId 'r1'`, `custom [{ name: '보강', qty: 2, price: 15_000 }]`, `discountPct 5`.

  ```ts
  it('골든: 문 2개 + 출장비 + 직접 입력', () => {
    const q = priceQuote(qdoc(), golden())
    expect(q.doors.map((d) => [d.label, d.subtotal, d.promoTotal, d.net])).toEqual([
      ['현관', 1_060_000, -186_000, 874_000],
      ['거실', 500_000, -50_000, 450_000],
    ])
    expect(q.extras.map((e) => [e.kind, e.amount])).toEqual([['area', 50_000], ['custom', 30_000]])
    expect([q.base, q.discount, q.supply, q.vat, q.total]).toEqual([1_404_000, 70_200, 1_333_800, 133_380, 1_467_180])
    expect(q.cost).toBe(978_000)
    expect(q.warnings).toEqual([{ code: 'cost_estimated', count: 2 }])
  })
  it('정액 프로모션은 문마다 1회', () =>   // pa가 두 문에 각각 -50_000
    expect(priceQuote(qdoc(), golden()).doors.flatMap((d) => d.promos).filter((p) => p.refId === 'pa')).toHaveLength(2))
  it('정률·소계 하한 프로모션은 그 문에만', ...)   // pb, pm은 현관에만, 거실 promos는 pa 하나
  it('비율 옵션은 그 문의 줄만 기준', ...)        // 현관에 pct q1 추가 → q1 줄 106_000, 거실·출장비·직접 입력 무관
  it('할인 경고는 계약 합계로 판정', () => {
    expect(priceQuote(qdoc(), { ...golden(), discountPct: 5 }).warnings.some((w) => w.code === 'discount_over_threshold')).toBe(false)  // 306_200/1_640_000 = 18.7%
    expect(priceQuote(qdoc(), { ...golden(), discountPct: 10 }).warnings).toContainEqual({ code: 'discount_over_threshold' })        // 376_400/1_640_000 = 23.0%
  })
  it('상담자 할인은 상한으로 자른다', () =>      // discountPct 80 → rate 50 → discount 702_000
    expect(priceQuote(qdoc(), { ...golden(), discountPct: 80 }).discount).toBe(702_000))
  it('한 문이 0원으로 깎여도 다른 문은 그대로', () => {
    // p2 가격을 30_000으로 바꾼 가격표: 거실 subtotal 30_000, promoTotal -50_000, net 0
    // 결과: 현관 net 874_000 그대로, base = 874_000 + 0 + 50_000 + 30_000 = 954_000
    // warnings에 { code: 'discount_exceeds_amount', count: 1 }
  })
  it('같은 문 두 개', ...)                       // 현관 문 두 개 → doors 길이 2, 각 net 874_000, pa 두 번
  it('출장 지역 0원·미선택이면 extras에 area 줄 없음', ...)
  it('문이 하나이고 출장비·직접 입력이 없으면 price()와 같다', () => {
    for (const pct of [0, 5, 10, 80]) {
      const one = { doors: [golden().doors[0]], areaId: null, custom: [], discountPct: pct }
      const q = priceQuote(qdoc(), one)
      const p = price(qdoc(), { productId: 'p1', options: { color: ['c2'] }, areaId: null, custom: [], discountPct: pct }, one.doors[0].context)
      expect([q.discount, q.supply, q.vat, q.total, q.cost]).toEqual([p.discount, p.supply, p.vat, p.total, p.cost])
      expect(q.doors[0].items).toEqual(p.items)
      expect(q.doors[0].promos).toEqual(p.promos)
      expect(q.warnings).toEqual(p.warnings)
    }
  })
  it('안전한 정수를 넘으면 invalid_input', ...)   // p1 가격 2**52인 가격표, 같은 문 3개 → codeOf === 'invalid_input'
  it.each([
    ['없는 상품', 'unknown_product'], ['상품에서 못 고르는 옵션', 'option_not_allowed'], ['문 0개', 'invalid_input'], ['없는 지역', 'invalid_input'],
  ])('%s → %s', ...)                              // 두 번째 문에서 오류가 나도 같은 코드
  ```

  `property.test.ts`에 추가(기존 `describe`는 손대지 않음):
  ```ts
  describe('속성: 여러 문 견적 300개', () => {
    // LEGACY 위 무작위 문 1~4개(기존 combo로 문 하나씩), 출장 지역·직접 입력·할인율 무작위, 시드 20261208
    it('모든 금액이 안전한 정수이고 0 이상(프로모션은 0 이하)')
    it('합계가 항목과 맞는다')   // d.subtotal = Σ items, d.net = max(0, subtotal+promoTotal), base = Σ net + Σ extras, supply = base − discount, total = supply + vat
    it('문 하나·출장비 없음·직접 입력 없음이면 price()와 total이 같다')
  })
  ```

- [ ] **Step 2: 실패 확인**

  Run: `pnpm vitest run packages/pricing/src/quote.test.ts packages/pricing/src/property.test.ts`
  Expected: FAIL (`priceQuote` 없음)

- [ ] **Step 3: `price.ts` 내부 공유 함수로 나누기 + `priceQuote(doc: PriceList, input: QuoteInput): QuoteResult` 구현** (`quote.ts`), `index.ts`에서 `priceQuote`, `DoorResult`, `QuoteResult` 내보내기.

- [ ] **Step 4: 통과 확인**

  Run: `pnpm vitest run packages/pricing apps/web/src/lib/pricing.test.ts`
  Expected: PASS(기존 `price()` 시험 전부 포함, 수정 없이)

- [ ] **Step 5: 커밋**

  ```bash
  git add packages/pricing/src
  git commit -m "feat(pricing): 여러 문 견적 계산 priceQuote(프로모션은 문마다)"
  ```

---

### Task 3: 견적서 문서 `renderQuoteDoc`

**Files:**
- Create: `packages/pricing/src/quote-doc.ts`
- Create: `packages/pricing/src/quote-doc.test.ts`
- Modify: `packages/pricing/src/index.ts`

**Interfaces:**
- Consumes: Task 1 `QuoteInput`, Task 2 `QuoteResult`.
- Produces:
  ```ts
  export interface Supplier { name: string; owner: string; bizNo: string; address: string; phone: string; footer: string }
  export interface QuoteDocData {
    quoteNo: string                 // 예 '2026-0001'
    date: string                    // 표시용 'YYYY-MM-DD'(업체 타임존 날짜는 호출자가 만든다)
    supplier: Supplier              // 빈 문자열 칸은 줄을 생략
    customer: { name: string; phone: string; address: string }
    input: QuoteInput               // 문별 폭·높이 표시용
    result: QuoteResult
    vatDisplay: 'exclusive' | 'inclusive'
    signature?: { signerName: string; signedAt: string; imagePng: string }  // imagePng: 'data:image/png;base64,...'
  }
  export function renderQuoteDoc(data: QuoteDocData): string   // 완전한 HTML 문서 문자열
  ```

문서 규칙:
- `<!doctype html><html lang="ko">`, `<meta charset="utf-8">`, 인라인 `<style>`(인쇄용 A4, `white-space: pre-line`으로 줄바꿈 표시). `<script>`·이벤트 속성·외부 리소스 없음.
- 금액 표기 `1,467,180원`(`toLocaleString('ko-KR')` + `원`), 프로모션·할인은 `-50,000원`. 치수 `1,200 × 2,300 mm`.
- 순서: 제목 "견적서" · 견적 번호·날짜 → 공급자(상호·대표자·사업자등록번호·주소·전화) → 고객(이름·연락처·현장 주소) → 문마다 표(위치 이름·상품명·치수, 줄 이름·수량·금액, 프로모션 줄, 문 금액 `net`) → 출장비·직접 입력 줄 → 할인(0이면 줄 없음) → 공급가·부가세·합계 → 머리 합계 문구 → 하단 문구 → 서명(있을 때).
- 머리 합계 문구: `exclusive` → `${공급가} + 부가세`, `inclusive` → `${합계} (부가세 포함)`. 표의 공급가·부가세·합계 줄은 두 방식 모두 보인다(금액은 같고 문구만 다름, 단계 1 결정).
- 원가(`cost`, 줄의 `cost`)는 어디에도 쓰지 않는다.
- 서명 이미지는 `^data:image/png;base64,[A-Za-z0-9+/]+={0,2}$`에 맞을 때만 `<img>`로 넣는다. 안 맞으면 `throw new Error('invalid_signature_image')`.

- [ ] **Step 1: 실패하는 시험 쓰기** — `quote-doc.test.ts`. `data(patch?)`는 `quoteNo '2026-0001'`, `date '2026-12-08'`, 공급자 전부 채움, 고객 `{ name: '김고객', phone: '010-0000-0000', address: '서울 강남구' }`, `input: golden()`, `result: priceQuote(qdoc(), golden())`, `vatDisplay 'exclusive'`, 서명 없음에 `patch`를 덮어쓴 값(`quote.fixture.ts` 사용).

  ```ts
  it('골든 견적서: 번호·문·합계', () => {
    const html = renderQuoteDoc(data())
    for (const s of ['2026-0001', '현관', '거실', '3연동', '1,200 × 2,300 mm', '-50,000원', '1,333,800원', '133,380원', '1,467,180원'])
      expect(html).toContain(s)
  })
  it('원가는 넣지 않는다', () => { const html = renderQuoteDoc(data()); expect(html).not.toContain('978,000'); expect(html).not.toContain('600,000') })
  it('부가세 별도 머리 문구', () => expect(renderQuoteDoc(data({ vatDisplay: 'exclusive' }))).toContain('1,333,800원 + 부가세'))
  it('부가세 포함 머리 문구', () => expect(renderQuoteDoc(data({ vatDisplay: 'inclusive' }))).toContain('1,467,180원 (부가세 포함)'))
  it('이스케이프', () => {
    const html = renderQuoteDoc(data({ customer: { name: '<img src=x onerror=alert(1)>', phone: '"\'&', address: '서울\n<b>강남</b>' } }))
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).toContain('&quot;&#39;&amp;')
    expect(html).not.toContain('<b>강남</b>')
    expect(html).not.toMatch(/<script/i)
  })
  it('문 위치 이름·직접 입력 이름도 이스케이프', ...)   // label '<i>현관</i>', custom name '<u>x</u>' → 꺾쇠가 &lt;로
  it('서명이 있으면 이미지·이름·시각', ...)            // 올바른 data URL → '<img' + 서명자 이름 + signedAt 포함
  it.each(['javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,AAA" onerror="x'])(
    '잘못된 서명 이미지 %s → 오류', (bad) => expect(() => renderQuoteDoc(data({ signature: { signerName: 'a', signedAt: 'b', imagePng: bad } }))).toThrow('invalid_signature_image'))
  it('할인 0이면 할인 줄 없음', ...)
  it('빈 공급자 칸은 줄을 생략', ...)                  // bizNo '' → '사업자등록번호' 글자 없음
  it('같은 입력이면 같은 문자열', ...)
  ```

- [ ] **Step 2: 실패 확인**

  Run: `pnpm vitest run packages/pricing/src/quote-doc.test.ts`
  Expected: FAIL (`renderQuoteDoc` 없음)

- [ ] **Step 3: `renderQuoteDoc(data: QuoteDocData): string` 구현** (`quote-doc.ts`), 이스케이프 도우미는 `& < > " '` 다섯 글자를 바꾸는 함수 하나. `index.ts`에서 `renderQuoteDoc`, `QuoteDocData`, `Supplier` 내보내기.

- [ ] **Step 4: 전체 확인**

  Run: `pnpm verify`
  Expected: PASS(lint, typecheck, vitest 전부, check:keys)

- [ ] **Step 5: 커밋**

  ```bash
  git add packages/pricing/src
  git commit -m "feat(pricing): 견적서 HTML renderQuoteDoc(이스케이프, 원가 제외)"
  ```

---

## 실행 결과 (2026-12-08)

서브에이전트 방식으로 끝냄(커밋 1f4159f..d1d3aaf, `pnpm verify` 346개 통과). 최종 검토: 병합 가능.

**판정(Rulings)**
- Task 1: `context.qty`는 zod 4 `partialRecord`(z.record(enum)은 모든 키를 요구).
- Task 2: 문 1개가 0원으로 잘릴 때 `price()` 경고는 `{ code }`, `priceQuote()`는 `{ code, count }`로 둔다(금액은 같음, 시험으로 고정).
- 최종: 부가세는 항상 공급가 위에 계산하고 표시만 별도/포함(단계 1 사용자 결정). 부가세 포함 단가를 쓰는 업체가 있으면 p2a-4 전에 다시 확인.

**다음 계획에 넘길 것**
- p2a-2: 원가 권한 없는 구성원이 읽는 서명본·가격표 버전에서 원가를 뺀다.
- p2a-3: 저장된 input 하나로 `priceQuote`를 계산하고 같은 input·result를 `renderQuoteDoc`에 넘긴다. 서명 이미지 200KB 상한·PNG 확인. Deno에서 `toLocaleString('ko-KR')` 결과가 브라우저와 같은지 시험. 상대 import 확장자 문제 해결.
- p2a-4: 견적서 iframe에 CSP(`default-src 'none'; img-src data:; style-src 'unsafe-inline'`).

**미룬 작은 항목:** 나누기 전 곱셈 overflow 미검사, 잘린 문의 할인 경고 계산(price()와 같음), options·그룹 배열·직접 입력 수량 상한 없음, 문 치수 0 허용, 옵션 그룹 빈 키 허용, 위치 이름 길이가 UTF-16 기준, price.ts 내부 도우미 export, 견적서 수량 원값·`items[0]` 의존·고객 빈칸 행, 속성 시험이 discount·supply·vat 미비교.
