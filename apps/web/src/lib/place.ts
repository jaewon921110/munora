// 현장 주소(자유 입력)에서 지도·폴더 이름에 쓸 동과 단지를 뽑는다. 동·호수는 버린다.
export interface Place {
  // 'OO동 OO아파트' 또는 'OO동 주택'
  label: string
  // 아파트 단지. 주택이면 null
  complex: string | null
  // 지도에서 찾을 글: 동·호수·층을 뺀 주소
  query: string
}

const DONG = /^[가-힣]+[0-9]*(동|읍|면)$/
const APT = /(아파트|APT|apt|맨션|빌라|빌리지|타운|단지|캐슬|자이|푸르지오|힐스테이트|래미안|아이파크|더샵|편한세상|주공|오피스텔|연립|하이츠|파크)/

export function placeOf(address: string): Place {
  const paren = [...address.matchAll(/\(([^)]*)\)/g)].flatMap((m) => (m[1] ?? '').split(',').map((s) => s.trim()))
  const query = address
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[0-9]+\s*동(\s*[0-9]+\s*호)?|[0-9]+\s*호|[0-9]+\s*층/g, ' ')
    .replace(/,/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const words = query.split(' ').filter(Boolean)
  const dong = paren.find((w) => DONG.test(w)) ?? words.find((w) => DONG.test(w))
    ?? [...words].reverse().find((w) => /^[가-힣]+(구|시|군)$/.test(w)) ?? ''

  // 도로명 주소의 괄호 둘째 칸은 건물 이름이다
  let complex = paren.find((w) => w !== '' && w !== dong && !DONG.test(w)) ?? null
  if (complex === null) {
    const at = words.findIndex((w) => APT.test(w))
    const first = words[at]
    if (first !== undefined) {
      const name = [first]
      for (const next of words.slice(at + 1)) {
        if (!/^[가-힣A-Za-z]+[0-9]*(차|단지)?$/.test(next) || DONG.test(next)) break
        name.push(next)
      }
      // '행복마을 아파트'처럼 이름이 앞 낱말에 있는 경우
      const before = words[at - 1]
      if (/^(아파트|APT|apt|빌라|맨션)$/.test(first) && before !== undefined && before !== dong) name.unshift(before)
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
