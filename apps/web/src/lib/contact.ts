// 고객에게 가는 길과 전화
import { UI } from '../messages'
import { isApp } from './platform'

// 앱은 geo:로 넘겨 설치된 지도 앱(T맵 등)이 받는다. 브라우저에는 geo:를 받는 앱이 없어 카카오맵 웹으로 연다.
export function mapHref(address: string, app = isApp): string {
  const query = encodeURIComponent(address.trim())
  return app ? `geo:0,0?q=${query}` : `https://map.kakao.com/link/search/${query}`
}

// 전화 링크의 클릭 처리. 아니라고 하면 링크를 따라가지 않는다.
export function confirmCall(event: Event, phone: string): void {
  if (!window.confirm(UI.common.confirmCall(phone))) event.preventDefault()
}
