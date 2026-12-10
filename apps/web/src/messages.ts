import { isAuthRetryableFetchError } from '@supabase/supabase-js'
import type { Role } from '@munora/schema'

export const DEFAULT_ERROR = '처리하지 못했습니다. 잠시 후 다시 시도해 주세요.'
export const NETWORK_ERROR = '네트워크 연결을 확인한 뒤 다시 시도해 주세요.'

// 키는 RPC 원문 메시지(예: 'invalid invite') 또는 supabase 오류 코드. 원문은 화면에 보이지 않는다.
export const ERROR_MESSAGES: Record<string, string> = {
  'invalid invite': '초대가 만료됐거나 이미 사용됐거나 다른 이메일로 보낸 초대입니다.',
  'already member': '이미 다른 업체에 속해 있습니다.',
  forbidden: '이 작업을 할 권한이 없습니다.',
  'bad role': '선택한 역할이 올바르지 않습니다.',
  'invalid role': '선택한 역할이 올바르지 않습니다.',
  'too many pending invitations': '대기 중인 초대가 50건입니다. 필요 없는 초대를 취소해 주세요.',
  'last owner': '마지막 사장은 역할을 바꾸거나 뺄 수 없습니다.',
  'invalid email': '이메일 주소 형식이 올바르지 않습니다.',
  email_address_invalid: '이메일 주소 형식이 올바르지 않습니다.',
  invalid_credentials: '이메일 또는 비밀번호가 올바르지 않습니다.',
  user_already_exists: "이미 가입된 이메일입니다. '기존 계정'으로 로그인해 주세요.",
  email_exists: "이미 가입된 이메일입니다. '기존 계정'으로 로그인해 주세요.",
  weak_password: '비밀번호는 6자 이상이어야 합니다.',
  // 가격 설정 (DB 제약·트리거가 올리는 원문 메시지 또는 SQLSTATE 코드)
  'percent over 100': '비율 항목(판매가·원가)은 100을 넘을 수 없습니다.',
  'percent promos over 100': '정률 할인을 모두 더하면 100%를 넘습니다.',
  'required group empty': '필수 옵션 그룹에 이 상품에서 고를 수 있는 옵션이 없습니다.',
  'condition option missing': '조건에 쓴 옵션이 숨겨졌거나 지워졌습니다.',
  '23514': '입력값이 허용 범위를 벗어났습니다.',
  '23503': '연결된 항목이 없어졌습니다. 새로고침해 주세요.',
  '23505': '이미 있는 항목입니다.',
  '42501': '이 작업을 할 권한이 없습니다.',
  // 상담·견적 (서버 RPC 원문 메시지 또는 화면이 직접 쓰는 키)
  conflict: '다른 사람이 먼저 고쳤습니다. 새로 불러와 주세요.',
  consult_closed: '종료된 상담입니다. 재개한 뒤 다시 시도해 주세요.',
  quote_signed: '서명된 견적은 고칠 수 없습니다.',
  not_found: '대상을 찾을 수 없습니다. 지워졌거나 볼 권한이 없습니다.',
  invalid_input: '입력값을 확인해 주세요.',
}

// 인증 링크 오류(주소 해시의 error_code)별 안내. 원문 설명은 쓰지 않는다.
export const AUTH_REDIRECT_MESSAGES: Record<string, string> = {
  otp_expired: '확인 링크가 만료됐거나 이미 사용됐습니다. 이미 확인했다면 로그인해 주세요.',
}
export const AUTH_REDIRECT_DEFAULT = '인증 링크를 처리하지 못했습니다. 다시 로그인해 주세요.'

export const ROLE_LABELS: Record<Role, string> = {
  owner: '사장',
  admin: '관리자',
  counselor: '영업팀',
  staff: '시공팀',
}

export function messageFor(error: unknown): string {
  if (isAuthRetryableFetchError(error)) return NETWORK_ERROR
  if (typeof error === 'object' && error !== null) {
    const { code, message } = error as { code?: unknown; message?: unknown }
    if (typeof code === 'string' && Object.hasOwn(ERROR_MESSAGES, code)) return ERROR_MESSAGES[code]
    if (typeof message === 'string' && Object.hasOwn(ERROR_MESSAGES, message)) return ERROR_MESSAGES[message]
    // postgrest-js는 연결 실패를 'TypeError: fetch failed' 같은 원문으로 돌려준다
    if (typeof message === 'string' && /^(TypeError|FetchError): /.test(message)) return NETWORK_ERROR
  }
  return DEFAULT_ERROR
}

// 스토어는 이미 안내 문구로 바꾼 Error만 던진다. 화면은 그 메시지를 그대로 보여 준다.
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : DEFAULT_ERROR
}

export const INVITE_LIMIT = 50

// 화면 문구 (페이지 마크업은 .vue에 두고, 글자만 여기서 가져간다). 문구를 바꿀 때는 이 객체만 고친다.
export const UI = {
  titles: {
    home: '홈 | MUNORA',
    login: '로그인 | MUNORA',
    invite: '초대 수락 | MUNORA',
    noMembership: '소속 없음 | MUNORA',
    members: '구성원 관리 | MUNORA',
    pricing: '가격 설정 | MUNORA',
    consults: '상담 | MUNORA',
    consult: '상담 상세 | MUNORA',
    quote: '견적 | MUNORA',
    company: '업체 정보 | MUNORA',
    profile: '내 이름 | MUNORA',
  },
  common: {
    email: '이메일',
    password: '비밀번호',
    processing: '처리 중…',
    logout: '로그아웃',
  },
  home: {
    myRolePrefix: '내 역할: ',
    manageMembers: '구성원 관리',
    pricing: '가격 설정',
    consults: '상담',
    company: '업체 정보',
    profile: '내 이름 바꾸기',
  },
  profile: {
    heading: '내 이름',
    label: '이름',
    hint: '상담 담당자로 보이는 이름입니다.',
    maxLength: 30,
    save: '저장',
    saving: '저장 중…',
  },
  consults: {
    heading: '상담',
    // 이름을 아직 정하지 않은 구성원의 표시 이름(역할 이름을 붙인다)
    unnamed: (role: string) => `이름 미등록 · ${role}`,
    noPriceList: '적용된 가격표가 없습니다. 가격 설정에서 먼저 적용해 주세요.',
  },
  consult: {
    heading: '상담 상세',
  },
  quote: {
    heading: '견적',
    // 견적 입력 검사 문제(lib/quote.ts의 Issue.message)
    issues: {
      label: '문 위치 이름은 1~40자로 입력해 주세요.',
      width: (min: number, max: number) => `폭 ${min}~${max} mm 사이 정수로 입력해 주세요.`,
      height: (min: number, max: number) => `높이 ${min}~${max} mm 사이 정수로 입력해 주세요.`,
      product: '가격표에 없는 상품입니다. 상품을 다시 골라 주세요.',
      required: (name: string) => `${name} 옵션을 하나 이상 골라 주세요.`,
      option: '고른 옵션을 이 상품에서 쓸 수 없습니다. 옵션을 다시 골라 주세요.',
      tooMany: (name: string) => `${name} 옵션은 한 개만 고를 수 있습니다.`,
      limit: {
        doors: (max: number) => `문은 ${max}개까지 넣을 수 있습니다.`,
        custom: (max: number) => `직접 입력 항목은 ${max}개까지 넣을 수 있습니다.`,
      },
      custom: '직접 입력 항목은 이름(1~60자)과 수량(1 이상)을 채워 주세요.',
      area: '가격표에 없는 출장 지역입니다. 지역을 다시 골라 주세요.',
      engine: '금액을 계산하지 못했습니다. 입력을 확인해 주세요.',
    },
  },
  company: {
    heading: '업체 정보',
  },
  members: {
    heading: '구성원 관리',
    home: '홈',
    tabGroup: '구성원과 초대 전환',
    tabMembers: '구성원',
    tabInvites: '초대',
    me: '(나)',
    loading: '불러오는 중…',
    emptyMembers: '구성원이 없습니다.',
    emptyInvites: '대기 중인 초대가 없습니다',
    suspended: '중지된 업체입니다. 지금은 조회만 할 수 있습니다.',
    roleLabel: '역할',
    inviteSubmit: '초대 만들기',
    linkLabel: '초대 링크 (지금만 볼 수 있음)',
    copy: '복사',
    copied: '초대 링크를 복사했습니다.',
    copyFailed: '복사하지 못했습니다. 링크를 선택해 직접 복사해 주세요.',
    remove: '제거',
    revoke: '취소',
    roleChanged: '역할을 바꿨습니다.',
    removed: '구성원을 제거했습니다.',
    inviteCreated: '초대를 만들었습니다. 링크는 지금만 볼 수 있습니다.',
    revoked: '초대를 취소했습니다.',
    roleApply: '변경',
    roleApplyLabel: (name: string) => `${name} 역할 변경`,
    roleSelectLabel: (name: string) => `${name} 역할`,
    removeLabel: (name: string) => `${name} 제거`,
    revokeLabel: (email: string) => `${email} 초대 취소`,
    pendingCount: (n: number) => `대기 중 ${n} / ${INVITE_LIMIT}`,
    expiresUntil: (iso: string) => {
      const d = new Date(iso)
      return `${d.getMonth() + 1}월 ${d.getDate()}일까지`
    },
    confirmRole: (name: string, role: string) => `${name}님의 역할을 ${role}(으)로 바꿀까요?`,
    confirmRemove: (name: string) => `${name}님을 제거할까요? 대기 중인 초대도 모두 취소됩니다.`,
    confirmRevoke: (email: string) => `${email} 초대를 취소할까요?`,
  },
  pricing: {
    heading: '가격 설정',
    suspended: '중지된 업체입니다. 지금은 조회만 할 수 있습니다.',
    loading: '불러오는 중…',
    tabGroup: '가격 설정 항목',
    tabs: { products: '상품', groups: '옵션', rules: '프로모션', areas: '지역', settings: '설정' },
    pending: (n: number) => `적용하지 않은 변경 ${n}건`,
    pendingUnknown: '적용하지 않은 변경 수를 확인하지 못했습니다.',
    publish: '적용',
    confirmPublish: (n: number) => `변경 ${n}건을 적용할까요? 적용한 뒤 만드는 견적부터 새 가격이 쓰입니다.`,
    confirmPublishUnknown: '변경 사항을 적용할까요? 적용한 뒤 만드는 견적부터 새 가격이 쓰입니다.',
    published: (seq: number) => `가격표 ${seq}번을 적용했습니다.`,
    publishedNoSeq: '가격표를 적용했습니다.',
    saved: '저장됨',
    saving: '저장 중',
    saveFailed: '저장 실패',
    saveDone: '저장했습니다.',
    estimate: '추정',
    estimateHint: '비워 두면 업체 설정의 원가 추정 비율을 씁니다',
    changedSr: '(적용 전 변경)',
    unitWon: '원',
    unitPct: '%',
    moneyInvalidWon: '0 이상 1조 이하의 정수',
    moneyInvalidPct: '0~100 정수',
    nameInvalid: '이름은 1~60자로 입력해 주세요.',
    leavesInvalid: '1 이상의 정수로 입력해 주세요.',
    emptyProducts: '상품이 없습니다. 첫 상품을 추가하세요.',
    addProduct: '상품 추가',
    newProductName: '새 상품',
    deleteRow: '삭제',
    confirmDelete: (name: string) => `${name}을(를) 지울까요? 이미 만든 견적에는 영향이 없습니다. 다시 쓸 수 있게 두려면 숨김을 쓰세요.`,
    moveUp: '▲',
    moveDown: '▼',
    moveUpLabel: (name: string) => `${name} 위로 옮기기`,
    moveDownLabel: (name: string) => `${name} 아래로 옮기기`,
    expand: '옵션 연결',
    expandLabel: (name: string) => `${name} 옵션 연결 펼치기`,
    groupsLegend: '연결된 옵션 그룹',
    linkLabel: (product: string, group: string) => `${product} ${group} 연결`,
    useInProduct: '이 상품에서 쓰기',
    useLabel: (product: string, option: string) => `${product} ${option} 이 상품에서 쓰기`,
    noGroups: '연결할 옵션 그룹이 없습니다.',
    hiddenSuffix: '(숨김)',
    colOrder: '순서',
    colName: '이름',
    colPrice: '판매가',
    colCost: '원가',
    colLeaves: '문짝 수',
    colAuto: '자동',
    colHidden: '숨김',
    colStatus: '상태',
    colDelete: '삭제',
    colExpand: '옵션',
    auto: '자동 항목',
    hidden: '숨김',
    emptyGroups: '옵션 그룹이 없습니다. 첫 옵션 그룹을 추가하세요.',
    addGroup: '옵션 그룹 추가',
    newGroupName: '새 옵션 그룹',
    newOptionName: '새 옵션',
    addOption: '옵션 추가',
    noOptions: '옵션이 없습니다. 옵션 추가를 누르세요.',
    groupDeleteExtra: (n: number) => ` 옵션 ${n}개와 상품 연결도 함께 지워집니다.`,
    colRule: '규칙 종류',
    colBasis: '수량 기준',
    colMode: '선택 방식',
    colRequired: '필수',
    rules: { fixed: '고정', per_qty: '수량당', per_length: 'm당', percent: '비율' },
    basis: { leaves: '문짝 수', handle_leaves: '손잡이 단 문짝', panes: '유리 수' },
    modes: { single: '하나', multi: '여러 개' },
    linkedProducts: '연결된 상품',
    noLinkedProducts: '연결된 상품이 없습니다. 상품 탭에서 연결하세요.',
    moreFields: '자세히',
    moreLabel: (name: string) => `${name} 자세히 펼치기`,
    colKind: '종류',
    colValue: '값',
    colCond: '조건',
    promoKinds: { amount: '정액', percent: '정률' },
    promoSection: '할인',
    autoSection: '자동 추가 항목',
    emptyPromos: '할인이 없습니다. 첫 할인을 추가하세요.',
    emptyAutos: '자동 추가 항목이 없습니다. 첫 항목을 추가하세요.',
    addPromo: '할인 추가',
    addAuto: '자동 항목 추가',
    newPromoName: '새 할인',
    newAutoName: '새 자동 항목',
    autoHint: '현장 표시는 견적 화면에서 고르는 표시 이름입니다(예: kick).',
    condLegend: '조건',
    condEmpty: '조건이 없으면 모든 견적에 적용됩니다.',
    condMatch: '조건 일치 방식',
    condMatchAll: '모두 충족',
    condMatchAny: '하나라도 충족',
    condAdd: '조건 추가',
    condAlways: '항상 적용',
    condSummary: (n: number) => `조건 ${n}개`,
    condTypes: { always: '항상', option: '옵션 선택됨', product_flag: '자동 상품', context_flag: '현장 표시', subtotal_min: '소계 이상' },
    condTypeLabel: (name: string, n: number) => `${name} 조건 ${n} 종류`,
    condValueLabel: (name: string, n: number) => `${name} 조건 ${n} 값`,
    condDeleteLabel: (name: string, n: number) => `${name} 조건 ${n} 삭제`,
    condPickOption: '옵션을 고르세요',
    condOptionLabel: (group: string, option: string) => `${group} · ${option}`,
    condMissingOption: '(숨겼거나 지운 옵션)',
    condErrOption: '옵션을 고르세요.',
    condErrMissingOption: '숨겼거나 지운 옵션입니다. 다른 옵션을 고르세요.',
    condErrFlag: '현장 표시 이름을 입력하세요.',
    condErrNotHere: '소계 이상 조건은 이 자리에서 쓸 수 없습니다.',
    colFee: '출장비(원)',
    colKeywords: '키워드',
    emptyAreas: '지역이 없습니다. 첫 지역을 추가하세요.',
    addArea: '지역 추가',
    newAreaName: '새 지역',
    settingsVatRate: '부가세율(%)',
    settingsVatDisplay: '부가세 표시',
    vatExclusive: '별도',
    vatInclusive: '포함',
    settingsMaxDiscount: '상담자 할인율 상한(%)',
    settingsDiscountWarn: '할인 경고 기준(%)',
    settingsCostEstimate: '원가 추정 비율(%)',
  },
  login: {
    heading: '로그인',
    submit: '로그인',
  },
  noMembership: {
    heading: '소속 업체가 없습니다',
    retry: '다시 시도',
    askInvite: '관리자에게 초대 링크를 요청하세요.',
  },
  invite: {
    heading: '초대 수락',
    hint: '초대받은 이메일로 진행하세요. 초대 링크는 한 번만 쓸 수 있습니다.',
    signedInSuffix: ' 계정으로 로그인했습니다.',
    accept: '초대 수락',
    useOtherAccount: '다른 계정 사용',
    accountGroup: '계정 선택',
    signup: '새로 가입',
    signin: '기존 계정',
    minPasswordHint: '6자 이상',
    submitSignup: '가입하고 참여',
    submitSignin: '로그인하고 참여',
    confirmMailNotice:
      "확인 메일을 보냈습니다. 이메일을 확인한 뒤 이 초대 링크를 다시 열어 주세요. 메일이 오지 않으면 '기존 계정'으로 로그인해 보세요.",
    checking: '초대를 확인하는 중…',
    unusable:
      '이 초대는 사용할 수 없습니다. 이미 사용됐거나 만료·취소된 초대입니다. 초대한 사람에게 새 링크를 요청해 주세요.',
    toLogin: '로그인 화면으로',
    toHome: '홈으로',
  },
} as const
