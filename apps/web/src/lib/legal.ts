// 이용약관·개인정보 처리방침 초안. 법률 검토 전이며, 문구를 바꾸면 TERMS_VERSION을 올린다.
export const TERMS_VERSION = '2026-12-28'

// 하나라도 비면 화면이 "초안"이라고 알린다.
export const OPERATOR = { name: '아네모네(Anemone)', email: 'anemone-door@naver.com', officer: '아네모네(Anemone)' }

const who = (value: string) => value || '[입력 필요]'

export interface LegalDoc {
  title: string
  sections: { heading: string; lines: string[] }[]
}

export const TERMS: LegalDoc = {
  title: '이용약관',
  sections: [
    { heading: '1. 목적', lines: [`이 약관은 ${who(OPERATOR.name)}(이하 "운영자")가 제공하는 MUNORA(문·중문 업체용 상담·견적·계약·정산 서비스)의 이용 조건을 정합니다.`] },
    { heading: '2. 계정', lines: ['이용자는 업체의 초대를 받아 가입합니다. 계정과 비밀번호는 본인이 관리하며 다른 사람과 함께 쓰지 않습니다.'] },
    { heading: '3. 업체의 책임', lines: [
      '업체는 고객의 이름·연락처·주소·현장 사진·서명을 입력할 때 필요한 안내와 동의를 직접 챙깁니다.',
      '견적 금액, 계약 내용, 시공과 그 결과에 대한 책임은 업체에 있습니다.',
    ] },
    { heading: '4. 서비스의 한계', lines: [
      '문 합성 그림은 참고용 예시이며 실제 색·크기·모양과 다를 수 있습니다.',
      '점검, 장애, 통신 문제로 서비스를 잠시 쓰지 못할 수 있습니다. 중요한 계약 문서는 인쇄하거나 따로 보관해 주세요.',
    ] },
    { heading: '5. 해지와 자료', lines: ['업체는 언제든 이용을 그만둘 수 있습니다. 자료를 돌려받거나 지우려면 운영자에게 요청합니다. 법령에 따라 보존해야 하는 자료는 정해진 기간 동안 남깁니다.'] },
    { heading: '6. 문의', lines: [who(OPERATOR.email)] },
  ],
}

export const PRIVACY: LegalDoc = {
  title: '개인정보 처리방침',
  sections: [
    { heading: '1. 역할', lines: [
      '계정 정보는 운영자가 개인정보처리자로서 다룹니다.',
      '고객 정보는 상담한 업체가 개인정보처리자이고, 운영자는 업체의 위탁을 받아 처리합니다. 고객 정보의 열람·정정·삭제는 해당 업체에 요청할 수 있습니다.',
    ] },
    { heading: '2. 처리하는 항목', lines: [
      '계정: 이메일, 비밀번호(암호화해 저장), 표시 이름',
      '업체: 상호, 대표자, 사업자등록번호, 주소, 전화번호',
      '고객: 이름, 연락처, 현장 주소, 상담 메모, 현장 사진, 견적·계약 내용, 서명',
      '자동 기록: 업무 변경 기록, 접속에 필요한 기술 정보',
    ] },
    { heading: '3. 목적', lines: ['상담·견적·계약·시공 일정·정산을 처리하고, 계정을 확인하며, 오류와 부정 사용을 막기 위해서만 씁니다.'] },
    { heading: '4. 보관 기간', lines: ['업체의 이용이 끝날 때까지 보관합니다. 법령이 보존 기간을 정한 자료는 그 기간 동안 보관한 뒤 지웁니다.'] },
    { heading: '5. 처리 위탁과 국외 이전', lines: [
      'Supabase Inc.: 데이터베이스·로그인·사진 저장. 싱가포르(AWS ap-southeast-1)에 저장합니다.',
      'Cloudflare, Inc.: 웹 화면 제공. 가까운 지역의 서버를 거칩니다.',
      '서비스를 쓰는 동안 통신망을 통해 전송합니다. 이전을 원하지 않으면 서비스를 이용할 수 없습니다.',
    ] },
    { heading: '6. 안전 조치', lines: ['통신 구간을 암호화하고, 업체별로 자료를 나누며, 역할에 따라 볼 수 있는 범위를 제한합니다.'] },
    { heading: '7. 내 기기에 저장하는 것', lines: ['로그인 상태와, 인터넷이 끊겼을 때 잃지 않기 위한 견적 초안을 기기에 저장합니다. 광고·추적용 쿠키는 쓰지 않습니다.'] },
    { heading: '8. 권리와 문의', lines: [
      '열람·정정·삭제·처리정지를 요청할 수 있습니다.',
      `개인정보 보호책임자: ${who(OPERATOR.officer)} (${who(OPERATOR.email)})`,
    ] },
  ],
}

export const isDraft = !OPERATOR.name || !OPERATOR.email || !OPERATOR.officer
