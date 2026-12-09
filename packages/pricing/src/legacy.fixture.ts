import type { PriceList } from './schema.ts'

// 기존 앱 기본 가격표(_legacy-jungmun/jungmun-mvp.html:961-1053)를 엔진 문서로 옮긴 것. 시험 전용.
// 숨김 프로모션 p4는 뺐다. 원가는 기존 기본값에 없으므로 모두 비워 둔다(추정 60%).
const rows = (groupId: string, table: string) =>
  table.trim().split('\n').map((line) => {
    const [id, name, price] = line.trim().split('|')
    return { id, groupId, name, price: Number(price) }
  })

const COLORS = rows('color', `
  c1|화이트|0
  c2|블랙|0
  c3|그레이|30000
  c4|샴페인골드|80000
  c5|우드|120000
  c6|아이보리|0
  c7|다크그레이|30000
  c8|실버|50000
  c9|브론즈|80000
  c10|로즈골드|100000
  c11|네이비|50000
  c12|올리브|50000
  c13|오크|120000
  c14|월넛|120000
  c15|웜코튼|0
  c16|아이보리쉘|0
  c17|무드베이지|0
  c18|클래식그레이|30000
  c19|내추럴오크|120000
  c20|어반브라운오크|120000
  c21|메탈차콜|50000
  c22|크림|0
  c23|매그놀리아|0`)

const GLASS = rows('glass', `
  g1|투명|60000
  g2|브론즈|80000
  g3|샤틴(불투명)|90000
  g4|아쿠아|100000
  g5|망입|110000
  g6|모루|90000
  g7|플루트|110000
  g8|그레이|80000
  g9|브론즈 사틴|100000`)

// 기존 앱은 s1만 고정 0원, 나머지는 문짝당. 그룹 단위는 하나라 문짝당으로 두고 s1은 0원(금액 같음).
const DESIGNS = rows('design', `
  s1|기본|0
  s2|세로살|50000
  s3|격자|80000
  s4|가로 분할|40000
  s5|상하 투바|30000
  s6|하부 고시|0
  s7|아치형|120000
  s8|아치 + 하부 고시|120000
  s9|세로 3살|60000
  s10|세로 다살 (5살)|90000
  s11|가로 3살|50000
  s12|가로 다살 (5살)|80000
  s13|격자 2×2|60000
  s14|격자 3×4|100000
  s15|정간살 (촘촘한 격자)|150000
  s16|큐브 격자|120000
  s17|상부 띠살|40000
  s18|하부 띠살|40000
  s19|상하 띠살|60000
  s20|상부 격자 + 통유리|90000
  s21|세로 비대칭 (1:2)|50000
  s22|삼분할 (1:2:1)|60000`)

const HANDLES = rows('handle', `
  h0|없음|0
  h1|바형 600|40000
  h2|롱바 1000|60000
  h3|매립형|30000
  h4|노브|25000`)

const EXTRAS = rows('extra', `
  e1|시공비|200000
  e2|기존 문 철거|100000
  e5|자동문 센서(적외선)|150000
  e6|자동문 리모컨|80000
  e7|전기 배선 공사|150000
  e10|자동문 터치 스위치|60000
  e8|댐퍼(소프트 클로징)|80000`)

const RAIL = rows('rail', `
  e4|하부레일 매립|30000`)

const AUTO_ONLY = ['e5', 'e6', 'e7', 'e10']
const GROUP_IDS = ['color', 'glass', 'design', 'handle', 'extra', 'rail']

const product = (id: string, name: string, price: number, leaves: number, auto: boolean) => ({
  id, name, price, leaves, auto, groupIds: GROUP_IDS, disabledOptionIds: auto ? [] : AUTO_ONLY,
})

export const LEGACY: PriceList = {
  version: 1,
  settings: { vatRatePct: 10, vatDisplay: 'exclusive', maxDiscountPct: 50, discountWarnPct: 20, costEstimatePct: 60 },
  products: [
    product('t1', '3연동', 1_200_000, 3, false),
    product('t2', '원슬라이딩', 900_000, 1, false),
    product('t3', '양개 슬라이딩', 1_100_000, 2, false),
    product('t4', '여닫이', 700_000, 1, false),
    product('t5', '폴딩', 1_300_000, 4, false),
    product('t8', '양개 여닫이', 1_000_000, 2, false),
    product('t6', '자동 3연동', 2_400_000, 3, true),
    product('t7', '자동 원슬라이딩', 1_900_000, 1, true),
  ],
  groups: [
    { id: 'color', name: '프레임 색상', select: 'single', required: true, unit: 'fixed' },
    { id: 'glass', name: '유리', select: 'multi', required: true, unit: 'fixed' },
    { id: 'design', name: '디자인', select: 'single', required: true, unit: 'per_qty', qtyBasis: 'leaves' },
    { id: 'handle', name: '손잡이', select: 'single', required: true, unit: 'per_qty', qtyBasis: 'handle_leaves' },
    { id: 'extra', name: '부가 항목', select: 'multi', required: false, unit: 'fixed' },
    { id: 'rail', name: '부가 항목(m당)', select: 'multi', required: false, unit: 'per_length' },
  ],
  options: [...COLORS, ...GLASS, ...DESIGNS, ...HANDLES, ...EXTRAS, ...RAIL],
  autoItems: [
    { id: 'k1', name: '고시 막판', price: 150_000, unit: 'fixed', when: { match: 'all', conds: [{ type: 'context_flag', flag: 'kick' }] } },
  ],
  promos: [
    { id: 'p1', name: '자동문 + 댐퍼 패키지 할인', kind: 'amount', value: 50_000,
      when: { match: 'all', conds: [{ type: 'product_flag', flag: 'auto' }, { type: 'option', optionId: 'e8' }] } },
    { id: 'p3', name: '300만 원 이상 구매 할인', kind: 'amount', value: 100_000,
      when: { match: 'all', conds: [{ type: 'subtotal_min', amount: 3_000_000 }] } },
  ],
  areas: [
    { id: 'r1', name: '서울', fee: 50_000 },
    { id: 'r2', name: '경기·인천', fee: 70_000 },
    { id: 'r3', name: '강원', fee: 120_000 },
    { id: 'r4', name: '충청·대전·세종', fee: 100_000 },
    { id: 'r5', name: '전라·광주', fee: 130_000 },
    { id: 'r6', name: '경상·대구·부산·울산', fee: 130_000 },
    { id: 'r7', name: '제주', fee: 200_000 },
    { id: 'r0', name: '출장비 없음', fee: 0 },
  ],
}
