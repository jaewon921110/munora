// 현장 주소(자유 입력)에서 지도·폴더 이름에 쓸 동과 단지를 뽑는다. 동·호수는 버린다.
export interface Place {
  // 'OO동 OO아파트' 또는 'OO동 주택'
  label: string
  // 아파트 단지. 주택이면 null
  complex: string | null
  // 지도에서 찾을 글: 시·구, 동·리·도로명. 숫자는 도로명 뒤 건물번호만
  query: string
}

const DONG = /^[가-힣]+[0-9]*(동|읍|면)$/
const APT = /(아파트|APT|apt|맨션|빌라|빌리지|타운|단지|캐슬|자이|푸르지오|힐스테이트|래미안|아이파크|더샵|편한세상|주공|오피스텔|연립|하이츠|파크)/

// 동·호·층 표기. 표기 없이 이름에 붙여 쓴 '래미안101-1002'·'래미안1002', 순서를 바꾼 '동101 호1002'도 버린다.
// 글자에 붙은 한두 자리 '동'은 행정동('역삼1동')이고, 동·리·길·산 등에 붙은 '12-3'은 지번이다.
const UNIT = /[0-9]+\s*-\s*[0-9]+\s*호|[0-9]+\s*\/\s*[0-9]+|[0-9]{3,}\s*[.·~_]\s*[0-9]{3,}|(?<![0-9])(?:(?<![가-힣])[0-9]+|[0-9]{3,})\s*동(\s*-\s*[0-9]+(\s*호)?)?|[0-9]+\s*호|[0-9]+\s*층|(?<![가-힣A-Za-z0-9])[동호]\s*[0-9]{2,}|(?<![가-힣A-Za-z0-9])(?!산)[A-Za-z가-힣]\s*-\s*[0-9]{3,4}(?![0-9-])|(?<![동리가로길읍면산하\s0-9-])[0-9]+-[0-9]+|(?<=[가-힣A-Za-z])(?<![동리가로길읍면산하번])[0-9]{3,}(?![0-9번])/g
// 지번·건물번호 낱말. 앞부분은 붙여 쓴 '역삼동123'의 '역삼동'이다.
const LOT = /^(.*?)(산|지하)?[0-9]+(-[0-9]+)?(번지)?$/
// 시·도·군·구와 줄여 쓴 시도 이름
const REGION = /(시|도|군|구)$|^(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주)$/
const ROAD = /(로|길)$/
const isDongName = (w: string) => w.endsWith('동') && DONG.test(w)

// 띄어 쓴 부번('123 - 45'), 단지 번호('3 단지'), 길 번호('228 번길')는 붙인다
const split = (s: string) => s.replace(UNIT, ' ')
  .replace(/([0-9])\s*-\s*([0-9])/g, '$1-$2')
  .replace(/(?<![0-9])([0-9]{1,2})\s+(단지|차)(?![가-힣])/g, '$1$2')
  .replace(/([0-9])\s+(번길)/g, '$1$2')
  .split(/\s+/)
  .filter(Boolean)

// 이름은 이름으로 확인되는 낱말만 남기고 처음 걸리는 곳에서 끊는다.
// 'B01'·'A'는 이름이 아니고, 'A동'·'제1동'·'지하'·'2라인'은 건물 안의 위치다('번동' 같은 법정동은 남는다).
const NAME = /^([A-Za-z]{2,}|[A-Za-z]*[가-힣][가-힣A-Za-z·&'-]*|([가-힣A-Za-z]*[가-힣]|[A-Za-z]{2,})[0-9]{1,2}(차|단지)?|[0-9]{1,2}(차|단지)|[0-9]{1,3}[가-힣]{2,})$/
const BUILDING = /^([A-Za-z가나라마바]동|제[0-9]+동|지하|지상|반지하|옥탑|[0-9]*라인|[0-9]+번지)$/
// '지하01'·'지층01'처럼 붙여 쓴 지하 호수도 이름이 아니다
const BASEMENT = /(지하|지층|지상|옥탑)[0-9]*$/
// 숫자로 끝나는 낱말은 호수일 수 있어('비01') 단지 낱말('주공2')만 이름으로 본다
const isName = (w: string) => NAME.test(w) && !BUILDING.test(w) && !BASEMENT.test(w) && (!/[0-9]$/.test(w) || APT.test(w))
// 붙여 쓴 상세주소를 뗀다. 지하·지층은 이름 뒤 어디서나, 건물 동과 '01' 같은 호수는 단지 낱말 뒤에서만
const BELOW = /(?<=[가-힣A-Za-z])(?=(?:반지하|반지층|(?<!반)지하|(?<!반)지층|지상|옥탑)[0-9]*(?![가-힣A-Za-z0-9]))/g
const AFTER_APT = new RegExp(`(?<=${APT.source})(?=(?:[A-Za-z가나다라마바]동|0[0-9]+)(?![가-힣A-Za-z0-9]))`, 'g')
// '행복빌라 (다동)'의 괄호는 법정동이 아니라 건물 동이다
const PAREN_BUILDING = new RegExp(`(${APT.source}\\s*)\\(\\s*[A-Za-z가나다라마바]동\\s*\\)`, 'g')
function nameRun(words: string[]): string[] {
  const end = words.findIndex((w, i) => !isName(w) || (i > 0 && isDongName(w)))
  return end < 0 ? words : words.slice(0, end)
}

// 지도에 보낼 첫 지명: 길 이름, 'N가', 동·리·읍·면. 숫자가 든 동('행복빌라1동')·단지 낱말·'가동'은 건물일 수 있어 뺀다.
// 한 글자 '다동'·'번동'은 시·구 뒤에서만 법정동이다('행복타워 다동'은 건물 동).
function isArea(w: string, prev: string | undefined): boolean {
  if (ROAD.test(w) || /[0-9]가$/.test(w)) return true
  if (!/[가-힣](동|리|읍|면)$/.test(w) || /[0-9]/.test(w) || APT.test(w) || /^[가나라마바]동$/.test(w)) return false
  return w.length > 2 || prev === undefined || REGION.test(prev)
}

// 지도 주소 검색에는 '시·구 → 동·리·도로명 → 건물번호' 순서에 맞는 낱말만 담는다. 상세주소는 형식이 자유로워 골라 지울 수 없다.
// 건물 이름은 라벨과 폴더 이름에만 쓰고 지도에는 보내지 않는다.
// shortcut: 지번은 호수와 가릴 수 없어 보내지 않는다(지번 주소의 핀은 동 단위). 건물번호 없이 '테헤란로 301'로 쓴 호수는
// 가리지 못한다. 상세주소 칸을 따로 받게 되면 이 판별을 없애고 지번을 되살린다.
// '101-1002'처럼 부번이 세 자리 이상이면 동·호일 수 있어 건물번호로 보지 않는다(그런 건물번호의 핀은 도로 단위).
const UNIT_LIKE = /[0-9]-[0-9]{3,}(번지)?$/
function addressOf(words: string[]): string {
  const kept: string[] = []
  // 마지막으로 담은 동·리·도로명
  let area = ''
  for (const [i, w] of words.entries()) {
    if (w === ',') {
      if (area !== '') break
      continue
    }
    const next = words[i + 1] ?? ''
    const lot = LOT.exec(w)
    if (lot) {
      const stem = lot[1] ?? ''
      if (stem === '') {
        // 띄어 쓴 번호는 도로명(또는 '도로명 지하') 바로 뒤일 때만 건물번호다
        const before = kept.at(-1) === '지하' ? kept.at(-2) : kept.at(-1)
        if (UNIT_LIKE.test(w)) {
          if (kept.at(-1) === '지하') kept.pop()
        } else if (lot[2] !== '산' && before !== undefined && ROAD.test(before)) kept.push(w)
      } else if (ROAD.test(stem)) kept.push((area = UNIT_LIKE.test(w) ? stem : w))
      // 붙여 쓴 '역삼동123'은 동 이름까지만
      else if (isArea(stem, kept.at(-1))) kept.push((area = stem))
      break
    }
    if (w === '지하' && ROAD.test(area) && LOT.test(next)) kept.push(w)
    // '역삼1동 테헤란로 5'의 행정동은 건너뛰고 도로명을 읽는다
    else if (area === '' && /[0-9]동$/.test(w) && ROAD.test(next)) continue
    // 이어지는 낱말은 도로명이거나 읍·면 뒤의 리뿐이다
    else if (area === '' ? isArea(w, kept.at(-1)) : ROAD.test(w) || /[0-9]가$/.test(w) || (/(읍|면)$/.test(area) && w.endsWith('리') && !/[0-9]/.test(w))) kept.push((area = w))
    // 시·구, 시도 없이 쓴 첫 낱말('강남 역삼동'), '마린시티 2로'의 앞 낱말
    else if ((area === '' && (REGION.test(w) || (i === 0 && /^[가-힣]+$/.test(w) && !APT.test(w)))) || /^[0-9]+(로|길)$/.test(next)) kept.push(w)
    else break
  }
  // 지명이 하나도 없으면 시·구만 남긴다('행복빌라 301'의 앞 낱말을 보내지 않는다)
  return (area === '' ? kept.filter((w) => REGION.test(w)) : kept).join(' ')
}

export function placeOf(address: string): Place {
  // 전각 숫자·기호는 반각으로 바꾸고 대시를 통일한다
  const plain = address
    .replace(/[\uFF01-\uFF5E]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(BELOW, ' ')
    .replace(PAREN_BUILDING, '$1')
    .replace(AFTER_APT, ' ')
    // '강남구 역삼 1동 123-45'는 붙인다. 부번까지 있을 때만: '행복타워 1동 101-1002'의 호수는 세 자리 이상이다
    .replace(/([가-힣]+[구시군]\s+)([가-힣]{2,4})\s+([0-9]{1,2}동)(?=\s+[0-9]{1,4}-[0-9]{1,2}(?![0-9]))/, (all, region: string, name: string, dong: string) => (APT.test(name) ? all : region + name + dong))
  const paren = [...plain.matchAll(/\(([^)]*)\)/g)]
    .flatMap((m) => (m[1] ?? '').split(',').map((s) => split(s).join(' ')))
    .filter(Boolean)
  // 쉼표는 번지와 상세주소의 경계라 낱말로 남겨 둔다
  const body = plain.replace(/\([^)]*\)/g, ' ').replace(/,/g, ' , ')
  const words = split(body).filter((w) => w !== ',')
  // 동·호·층 표기가 처음 나오는 곳부터는 주소 검색에 쓰지 않는다('101동 1002'의 1002는 번지가 아니다)
  // shortcut: '역삼 1동 123'은 123이 번지인지 호수인지 알 수 없어 '역삼'도 쓰지 않는다(없는 동 이름을 만들지 않는다)
  const cut = body.search(new RegExp(UNIT.source))
  const query = addressOf(split(cut < 0 ? body : body.slice(0, cut)))
  const isDong = (w: string) => DONG.test(w) && !BUILDING.test(w)
  // 기본주소 밖의 두 글자 '다동'은 건물 동이다
  const dong = paren.find(isDong) ?? query.split(' ').find(isDong) ?? words.find((w) => w.length > 2 && isDong(w))
    ?? [...words].reverse().find((w) => /^[가-힣]+(구|시|군)$/.test(w)) ?? ''

  // 도로명 주소의 괄호 둘째 칸은 건물 이름이다
  let complex = paren.filter((w) => w !== dong && !DONG.test(w)).map((w) => nameRun(w.split(' ')).join(' ')).find(Boolean) ?? null
  if (complex === null) {
    const at = words.findIndex((w) => APT.test(w))
    const first = words[at]
    if (first !== undefined && isName(first)) {
      const name = [first]
      for (const next of words.slice(at + 1)) {
        if (!isName(next) || DONG.test(next)) break
        name.push(next)
      }
      // '행복마을 아파트'처럼 이름이 앞 낱말에 있는 경우
      const before = words[at - 1]
      if (/^(아파트|APT|apt|빌라|맨션)$/.test(first) && before !== undefined && before !== dong && isName(before)) name.unshift(before)
      complex = name.join(' ')
    }
  }
  return { label: [dong, complex ?? '주택'].filter(Boolean).join(' '), complex, query }
}

// 내려받기 폴더 이름: 완료일_동단지_문종류
export function folderName(doneOn: string, label: string, doorTypes: string[]): string {
  return [doneOn, label.replace(/\s+/g, ''), doorTypes.join('+').replace(/\s+/g, '')]
    .filter(Boolean)
    .join('_')
    .replace(/[\\/:*?"<>|]/g, '')
    .slice(0, 100)
}
