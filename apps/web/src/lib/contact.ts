// 고객에게 가는 길과 전화
import { UI } from '../messages'
import { ask } from './ask'
import { isApp } from './platform'

// 앱은 geo:로 넘겨 설치된 지도 앱(T맵 등)이 받는다. 브라우저에는 geo:를 받는 앱이 없어 카카오맵 웹으로 연다.
export function mapHref(address: string, app = isApp): string {
  const query = encodeURIComponent(address.trim())
  return app ? `geo:0,0?q=${query}` : `https://map.kakao.com/link/search/${query}`
}

// 전화 링크의 클릭 처리. 먼저 묻고, '확인'일 때만 링크를 연다.
export async function confirmCall(event: Event, phone: string): Promise<void> {
  event.preventDefault()
  const { href } = event.currentTarget as HTMLAnchorElement
  if (await ask(UI.common.confirmCall(phone))) window.open(href, '_self')
}
