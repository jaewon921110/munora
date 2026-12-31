import { describe, expect, it } from 'vitest'
import { locate, type KakaoMaps } from './kakaoMap'
import { folderName, placeOf } from './place'
import { crc32, zip } from './zip'

describe('placeOf', () => {
  it('지번 주소에서 동과 단지를 뽑고 동·호수는 버린다', () => {
    const p = placeOf('서울 강남구 역삼동 123 래미안 아파트 101동 1002호')
    expect(p.label.startsWith('역삼동 ')).toBe(true)
    expect(p.label).toContain('래미안')
    expect(p.query).not.toMatch(/101동|1002호/)
  })
  it('도로명 주소는 괄호의 동과 건물 이름을 쓴다', () => {
    expect(placeOf('서울 강남구 테헤란로 123, 101동 1002호 (역삼동, 행복아파트)').label).toBe('역삼동 행복아파트')
  })
  it('단지가 없으면 주택이고, 동 번호를 동 이름으로 보지 않는다', () => {
    expect(placeOf('경기 성남시 분당구 정자동 12-3 2층')).toMatchObject({ label: '정자동 주택', complex: null })
  })
})

describe('상세주소', () => {
  it('동·호 표기 없는 상세주소는 지도 검색어에 남기지 않고 지번·건물번호는 남긴다', () => {
    // 지도에는 도로명 뒤 건물번호까지만 쓴다. 지번은 쓰지 않는다
    expect(placeOf('서울 강남구 역삼동 123-45 래미안 101-1002').query).toBe('서울 강남구 역삼동')
    expect(placeOf('서울 강남구 역삼동 래미안 101-1002').query).toBe('서울 강남구 역삼동')
    expect(placeOf('서울 강남구 테헤란로 123, 101-1002').query).toBe('서울 강남구 테헤란로 123')
    expect(placeOf('서울 강남구 테헤란로 12길 5 1002').query).toBe('서울 강남구 테헤란로 12길 5')
    expect(placeOf('서울 강남구 역삼동 123-45 101-1002호').query).toBe('서울 강남구 역삼동')
    expect(placeOf('경기 성남시 분당구 정자동 12-3').query).toBe('경기 성남시 분당구 정자동')
    expect(placeOf('경기 양평군 서종면 문호리 산 12-3').query).toBe('경기 양평군 서종면 문호리')
  })
  it.each([
    ['서울 강남구 역삼1동 123-45', '서울 강남구'],
    ['경기 양평군 서종면 문호리 산12-3', '경기 양평군 서종면 문호리'],
    ['서울 중구 세종대로 지하 101', '서울 중구 세종대로 지하 101'],
    ['제주 제주시 애월읍123-4', '제주 제주시 애월읍'],
  ])('%s 뒤에 상세주소가 붙어도 지도 검색어는 같다', (address, query) => {
    expect(placeOf(`${address} 101동 1002호`).query).toBe(query)
    expect(placeOf(`${address}, 101-1002`).query).toBe(query)
  })
  it.each(['행복아파트 101-1002', '행복아파트 1002', '행복아파트 101동-1002', '행복아파트 101 - 1002'])('괄호 안의 %s은 단지 이름만 남긴다', (inside) => {
    const place = placeOf(`서울 강남구 테헤란로 123 (역삼동, ${inside})`)
    expect(place.complex).toBe('행복아파트')
    expect(place.label).toBe('역삼동 행복아파트')
  })
  it.each(['101동-1002', '101동 - 1002', 'A-1002', '가-1002', '101 - 1002'])('지번과 그 뒤의 %s은 버린다', (unit) => {
    expect(placeOf(`서울 강남구 역삼동 123-45 ${unit}`).query).toBe('서울 강남구 역삼동')
  })
  it('띄어 쓴 부번은 지키고 붙여 쓴다', () => {
    expect(placeOf('서울 강남구 테헤란로 123 - 45').query).toBe('서울 강남구 테헤란로 123-45')
    expect(placeOf('서울 강남구 테헤란로 123 - 101동 1002호').query).toBe('서울 강남구 테헤란로 123')
  })
  it.each([
    ['서울 강남구 역삼동, 101-1002', '서울 강남구 역삼동'],
    ['서울 강남구 테헤란로 123 A동 1002', '서울 강남구 테헤란로 123'],
    ['서울 강남구 테헤란로 123 101–1002', '서울 강남구 테헤란로 123'],
    ['서울 강남구 테헤란로 123 지하 1', '서울 강남구 테헤란로 123'],
    ['서울 강남구 역삼동 123-45 래미안1002', '서울 강남구 역삼동'],
    ['서울 강남구 역삼동 123번지 101-1002', '서울 강남구 역삼동'],
    ['서울 강남구 을지로 3가 100 101-1002', '서울 강남구 을지로 3가'],
    ['경기 성남시 분당구 판교로 228 번길 15 101호', '경기 성남시 분당구 판교로 228번길 15'],
    ['서울 강남구 대치동 은마아파트 3 단지', '서울 강남구 대치동'],
    ['서울 강남구 역삼동 101동 1002', '서울 강남구 역삼동'],
    ['서울 강남구 역삼동 래미안 101동 1002', '서울 강남구 역삼동'],
    ['서울 강남구 테헤란로 123 101/1002', '서울 강남구 테헤란로 123'],
    ['서울 종로구 종로5·6가 100', '서울 종로구 종로5·6가'],
    // 도로명 뒤에 바로 쓴 '101-1002'는 동·호일 수 있다(부번 세 자리부터 보내지 않는다)
    ['서울 강남구 테헤란로 101-1002', '서울 강남구 테헤란로'],
    ['서울 강남구 테헤란로101-1002', '서울 강남구 테헤란로'],
    ['서울 강남구 테헤란로 101 - 1002', '서울 강남구 테헤란로'],
    ['서울 중구 세종대로 지하 101-1002', '서울 중구 세종대로'],
    ['서울 강남구 테헤란로 12-34', '서울 강남구 테헤란로 12-34'],
  ])('%s의 지도 검색어', (address, query) => {
    expect(placeOf(address).query).toBe(query)
  })
  it('단지 이름에 붙거나 순서가 바뀐 호수는 라벨에도 남기지 않는다', () => {
    expect(placeOf('서울 강남구 테헤란로 1 (역삼동, 래미안1002)').complex).toBe('래미안')
    expect(placeOf('서울 강남구 역삼동 1 래미안1002').complex).toBe('래미안')
    expect(placeOf('서울 강남구 역삼동 1 행복빌라 동101 호1002').complex).toBe('행복빌라')
  })
  it.each(['101/1002', '101.1002', '#1002', '101,1002'])('%s 형태의 호수는 라벨에 남기지 않는다', (unit) => {
    for (const address of [`서울 강남구 테헤란로 1 (역삼동, 행복빌라 ${unit})`, `서울 강남구 역삼동 1 행복빌라 ${unit}`]) {
      const place = placeOf(address)
      expect(place.complex).toBe('행복빌라')
      expect(`${place.label} ${place.query}`).not.toContain('1002')
    }
  })
  it.each(['A동 301호', '지하 B01', '１０１동 １００２호', '나동 B02', '옥탑', 'B동'])('%s 같은 상세주소는 단지 이름에 남기지 않는다', (detail) => {
    for (const address of [`서울 강남구 테헤란로 123 (역삼동, 행복빌라 ${detail})`, `서울 강남구 테헤란로 123 행복빌라 ${detail}`, `서울 강남구 역삼동 행복빌라 ${detail}`]) {
      const place = placeOf(address)
      expect(place.complex).toBe('행복빌라')
      expect(place.label).toBe('역삼동 행복빌라'.replace('역삼동 ', address.includes('역삼동') ? '역삼동 ' : '강남구 '))
      expect(place.query).not.toMatch(/B0|301|1002|１|옥탑|지하|[A나B]동/)
    }
  })
  it.each(['e편한세상', 'SK뷰', '현대2차', '래미안 퍼스티지', '힐스테이트 2단지'])('%s 단지 이름은 그대로 둔다', (name) => {
    expect(placeOf(`서울 강남구 테헤란로 123 (역삼동, ${name})`).complex).toBe(name.replace(' 2단지', ' 2단지'))
  })
  it.each([
    ['서울 강남구 역삼동 행복빌라 다동 301', '서울 강남구 역삼동'],
    ['서울 강남구 역삼동 행복빌라 제1동 301', '서울 강남구 역삼동'],
    ['서울 강남구 행복빌라 다동 301', '서울 강남구'],
    ['서울 강남구 행복타워 다동 301', '서울 강남구'],
    ['경기 양평군 서종면 문호리 행복주택 다동 301', '경기 양평군 서종면 문호리'],
    ['서울 강남구 역삼동 지하101', '서울 강남구 역삼동'],
    ['서울 종로구 세종대로 지하101', '서울 종로구 세종대로 지하101'],
    ['서울 강남구 역삼동 상가 101', '서울 강남구 역삼동'],
    ['서울 강남구 역삼동 갤러리 301', '서울 강남구 역삼동'],
    ['서울 강남구 역삼동 관리동 301', '서울 강남구 역삼동'],
    ['강남 역삼동 123-45', '강남 역삼동'],
    ['부산 해운대구 우동 마린시티 2로 33', '부산 해운대구 우동 마린시티 2로 33'],
    ['경기 양평군 서종면 문호리 123', '경기 양평군 서종면 문호리'],
    ['서울 강남구 역삼동 지하 101', '서울 강남구 역삼동'],
    ['서울 중구 다동 123-4', '서울 중구 다동'],
    ['서울 종로구 세종대로 지하 101', '서울 종로구 세종대로 지하 101'],
  ])('건물 동·지하 호수를 지번으로 읽지 않는다: %s', (address, query) => {
    expect(placeOf(address).query).toBe(query)
  })
  it('괄호 속 건물 동은 단지 이름에 남기지 않는다', () => {
    expect(placeOf('서울 강남구 테헤란로 126 (역삼동, 행복빌라 다동 301호)').complex).toBe('행복빌라')
  })
  it.each([
    ['서울 강남구 역삼 1동 123-45', '서울 강남구'],
    ['서울 강남구 행복타워 1동 101-1002', '서울 강남구'],
    ['서울 강남구 래미안 1동 1-12', '서울 강남구'],
  ])('행정동 번호가 든 이름은 보내지 않는다: %s', (address, query) => {
    expect(placeOf(address).query).toBe(query)
  })
  it('건물 동·라인 표기는 라벨에 남기지 않는다', () => {
    expect(placeOf('서울 강남구 테헤란로 126 행복빌라 제1동 301').label).toBe('강남구 행복빌라')
    expect(placeOf('서울 강남구 테헤란로 126 행복빌라 2라인').complex).toBe('행복빌라')
    expect(placeOf('서울 강남구 테헤란로 126 (역삼동, 101타워)').label).toBe('역삼동 101타워')
  })
  it('숫자로 시작하는 건물 이름은 남긴다', () => {
    expect(placeOf('서울 영등포구 63로 50 (여의도동, 63빌딩)').label).toBe('여의도동 63빌딩')
  })
  it('한 글자 법정동은 건물 동으로 보지 않는다', () => {
    expect(placeOf('서울 강북구 번동 123-4').query).toBe('서울 강북구 번동')
    expect(placeOf('서울 강북구 번동 행복빌라').query).toBe('서울 강북구 번동')
  })
  it('번지 뒤의 단지 번호는 단지 이름에 남긴다', () => {
    expect(placeOf('서울 강남구 테헤란로 123 행복아파트 3 단지').complex).toBe('행복아파트 3단지')
  })
  it('괄호와 단지 이름에 붙은 동·호도 버린다', () => {
    expect(placeOf('서울 강남구 테헤란로 1 (역삼동, 행복아파트 101동 1002호)').complex).toBe('행복아파트')
    expect(placeOf('서울 강남구 테헤란로 1 (101-1002)').label).not.toMatch(/101|1002/)
    expect(placeOf('서울 강남구 역삼동 1 래미안101-1002').query).not.toContain('1002')
  })
})

describe('folderName', () => {
  it('일자_동단지_문종류', () => {
    expect(folderName('2026-12-29', '역삼동 행복아파트', ['3연동'])).toBe('2026-12-29_역삼동행복아파트_3연동')
    expect(folderName('2026-12-29', '정자동 주택', [])).toBe('2026-12-29_정자동주택')
    expect(folderName('2026-12-29', 'a/b', ['x:y'])).toBe('2026-12-29_ab_xy')
  })
})

describe('zip', () => {
  it('CRC32와 ZIP 끝 표시', async () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
    const bytes = new Uint8Array(await zip([{ name: '폴더/1.jpg', data: new Uint8Array([1, 2, 3]) }]).arrayBuffer())
    const view = new DataView(bytes.buffer)
    expect(view.getUint32(0, true)).toBe(0x04034b50)
    expect(view.getUint32(bytes.length - 22, true)).toBe(0x06054b50)
    expect(view.getUint16(bytes.length - 12, true)).toBe(1)
  })
})

describe('7차 지적', () => {
  it.each(['지하01', '반지하02', '지하 3'])('단지 이름과 라벨에 %s를 남기지 않는다', (unit) => {
    const place = placeOf(`서울 강남구 테헤란로 126 행복빌라 ${unit}`)
    expect(place.complex).toBe('행복빌라')
    expect(place.label).not.toContain('지하')
  })
  it('이름에 붙여 쓴 지하 호수는 단지 이름으로 보지 않는다', () => {
    expect(placeOf('서울 강남구 테헤란로 126 행복빌라지하01').label).not.toContain('지하')
  })
  it('건물 동은 지역 라벨에 쓰지 않고 법정동은 쓴다', () => {
    expect(placeOf('서울 강남구 테헤란로 126 행복빌라 다동 301').label).toBe('강남구 행복빌라')
    expect(placeOf('서울 중구 다동 123 행복빌라').label).toBe('다동 행복빌라')
    expect(placeOf('서울 강남구 테헤란로 126 역삼동 행복빌라').label).toBe('역삼동 행복빌라')
  })
  it.each(['서울 강남구 역삼 1동 123', '서울 강남구 현대 1동 301', '서울 강남구 역삼 1동'])('%s에서 없는 동 이름을 만들지 않는다', (address) => {
    expect(placeOf(address)).toMatchObject({ query: '서울 강남구', label: '강남구 주택' })
  })
  it('긴 건물 이름 뒤의 동·호는 행정동으로 보지 않는다', () => {
    expect(placeOf('서울 강남구 행복타워 1동 101').query).toBe('서울 강남구')
  })
})

describe('8차 지적', () => {
  it.each(['지층01', '반지층01', '지층1', '지층', '반지층 2', '비01'])('단지 이름과 라벨에 %s를 남기지 않는다', (unit) => {
    expect(placeOf(`서울 강남구 테헤란로 126 행복빌라 ${unit}`)).toMatchObject({ complex: '행복빌라', label: '강남구 행복빌라' })
  })
  it.each(['행복빌라지하01', '행복빌라반지하01', '행복빌라지층01', '행복빌라01', '행복빌라다동', '행복빌라B동', '행복빌라(다동)', '행복빌라 (다동)'])(
    '%s에서 상세주소만 떼고 단지 이름은 남긴다',
    (written) => {
      expect(placeOf(`서울 강남구 테헤란로 126 ${written}`)).toEqual({ complex: '행복빌라', label: '강남구 행복빌라', query: '서울 강남구 테헤란로 126' })
    },
  )
  it('숫자가 든 단지 이름, 괄호 속 법정동, 지하 건물번호는 그대로 읽는다', () => {
    expect(placeOf('서울 강남구 테헤란로 1 주공2 101동').complex).toBe('주공2')
    expect(placeOf('서울 중구 무교로 21 (다동)').label).toBe('다동 주택')
    expect(placeOf('서울 종로구 세종대로지하101').query).toBe('서울 종로구 세종대로 지하101')
  })
})

describe('지도 검색', () => {
  // 주소 검색만 흉내낸다. 단지 검색(Places)을 부르면 실패한다
  function fakeMaps(statuses: string[]) {
    const asked: string[] = []
    const maps = {
      services: {
        Geocoder: class {
          addressSearch(q: string, done: (r: { x: string; y: string }[], s: string) => void) {
            asked.push(q)
            const status = statuses.shift() ?? 'OK'
            done(status === 'OK' ? [{ x: '1', y: '2' }] : [], status)
          }
        },
      },
    } as unknown as KakaoMaps
    return { maps, asked }
  }

  it('건물 이름은 지도에 보내지 않고 주소로만 찾는다', async () => {
    const { maps, asked } = fakeMaps([])
    const place = placeOf('서울 강남구 테헤란로 7 행복빌라 301')
    expect(await locate(maps, place)).toEqual({ lat: '2', lng: '1' })
    expect(asked).toEqual(['서울 강남구 테헤란로 7'])
  })
  it('일시 오류는 기억하지 않고 결과 없음은 기억한다', async () => {
    const { maps, asked } = fakeMaps(['ERROR', 'ZERO_RESULT'])
    const place = placeOf('서울 강남구 테헤란로 8')
    expect(await locate(maps, place)).toBeNull()
    expect(await locate(maps, place)).toBeNull()
    expect(await locate(maps, place)).toBeNull()
    expect(asked).toHaveLength(2)
  })
})

describe('9차 지적: 지도에는 도로명 뒤 건물번호만 숫자로 보낸다', () => {
  it.each([
    ['서울 강남구 행복빌라1동 301', '서울 강남구'],
    ['서울 강남구 행복빌라1동 301호', '서울 강남구'],
    ['서울 강남구 행복빌라동 301', '서울 강남구'],
    ['서울 강남구 행복타워1동 101', '서울 강남구'],
    ['서울 강남구 현대 1동 101-2', '서울 강남구'],
    ['행복빌라 301', ''],
    ['현대 301', ''],
    ['서울 강남구 역삼동 123-45', '서울 강남구 역삼동'],
    ['서울 강남구 역삼동123', '서울 강남구 역삼동'],
    ['경기 양평군 서종면 문호리 산 12-3', '경기 양평군 서종면 문호리'],
    ['경기 양평군 서종면 문호1리 12', '경기 양평군 서종면'],
  ])('%s', (address, query) => {
    expect(placeOf(address).query).toBe(query)
  })
  it.each([
    ['서울 강남구 테헤란로 126 행복빌라 301', '서울 강남구 테헤란로 126'],
    ['서울 강남구 테헤란로126 301호', '서울 강남구 테헤란로126'],
    ['서울 구로구 디지털단지로 5', '서울 구로구 디지털단지로 5'],
    ['서울 종로구 세종대로 지하 101', '서울 종로구 세종대로 지하 101'],
    ['서울 강남구 역삼1동 테헤란로 5', '서울 강남구 테헤란로 5'],
  ])('도로명 주소의 건물번호는 남긴다: %s', (address, query) => {
    expect(placeOf(address).query).toBe(query)
  })
  it('어떤 조합에서도 숫자는 길·가 이름이거나 도로명 바로 뒤의 건물번호다', () => {
    const heads = ['', '서울 강남구 ', '경기 양평군 서종면 ']
    const mids = ['행복빌라', '행복빌라1동', '현대 1동', '역삼동', '역삼1동', '문호리', '문호1리', '을지로 3가', '현대', '행복타워101', '테헤란로', '산', '']
    const tails = ['301', '301호', '101-1002', '123-45', '산 12', '지하 101', '101', '1002번지', '1동 301', '']
    const bad: string[] = []
    for (const head of heads) for (const mid of mids) for (const tail of tails) {
      const address = `${head}${mid} ${tail}`.trim()
      const words = placeOf(address).query.split(' ').filter(Boolean)
      words.forEach((w, i) => {
        if (!/[0-9]/.test(w) || /(로|길|가)$/.test(w) || /(로|길)(지하)?[0-9]/.test(w)) return
        const prev = words[i - 1] === '지하' ? words[i - 2] : words[i - 1]
        if (!/(로|길)$/.test(prev ?? '')) bad.push(`${address} => ${words.join(' ')}`)
      })
    }
    expect(bad).toEqual([])
  })
})
