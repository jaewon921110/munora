import { describe, expect, it } from 'vitest'
import { mapHref } from './contact'

describe('mapHref', () => {
  it('앱에서는 geo: 주소로 넘겨 설치된 지도 앱이 받게 한다', () => {
    expect(mapHref(' 서울 중구 세종대로 110 ', true)).toBe(`geo:0,0?q=${encodeURIComponent('서울 중구 세종대로 110')}`)
  })

  it('브라우저에서는 카카오맵 웹 검색으로 연다', () => {
    expect(mapHref('A동 1/2호 #3', false)).toBe('https://map.kakao.com/link/search/A%EB%8F%99%201%2F2%ED%98%B8%20%233')
  })
})
