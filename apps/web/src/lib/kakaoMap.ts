// 카카오맵. 주소를 좌표로 바꾼 결과는 DB에 저장할 수 없으므로 볼 때마다 찾고 화면이 열린 동안만 기억한다.
// 키(VITE_KAKAO_MAP_KEY)가 없으면 지도를 그리지 않고 목록만 보인다.
import type { Place } from './place'

export const mapKey: string = import.meta.env.VITE_KAKAO_MAP_KEY ?? ''

export interface Point {
  lat: string
  lng: string
}

type Found = (result: { x: string; y: string }[], status: string) => void

export interface KakaoMaps {
  load(done: () => void): void
  LatLng: new (lat: number, lng: number) => object
  LatLngBounds: new () => { extend(p: object): void }
  Map: new (el: HTMLElement, options: { center: object; level: number }) => { setBounds(b: object): void; setCenter(p: object): void }
  Marker: new (options: { map: object; position: object; title: string }) => { setMap(map: object | null): void }
  CustomOverlay: new (options: { map: object; position: object; content: HTMLElement; yAnchor: number; clickable: boolean }) => { setMap(map: null): void }
  event: { addListener(target: object, type: string, handler: () => void): void }
  services: {
    Geocoder: new () => { addressSearch(q: string, done: Found): void }
  }
}

declare global {
  interface Window {
    kakao?: { maps: KakaoMaps }
  }
}

let loading: Promise<KakaoMaps> | null = null

export function loadMaps(): Promise<KakaoMaps> {
  loading ??= new Promise<KakaoMaps>((resolve, reject) => {
    const fail = () => {
      loading = null
      reject(new Error('map_load_failed'))
    }
    const script = document.createElement('script')
    script.src = `https://dapi.kakao.com/v2/maps/sdk.js?appkey=${encodeURIComponent(mapKey)}&libraries=services&autoload=false`
    script.onload = () => {
      const maps = window.kakao?.maps
      if (maps) maps.load(() => resolve(maps))
      else fail()
    }
    script.onerror = () => {
      script.remove()
      fail()
    }
    document.head.append(script)
  })
  return loading
}

const found = new Map<string, Point | null>()

// 주소로만 찾는다. 건물 이름은 호수 같은 상세주소가 섞일 수 있어 지도에 보내지 않는다.
// shortcut: 번호를 보내지 않아 핀이 동·도로 단위라 겹친다. 상세주소 칸을 따로 받으면 번호와 건물 검색을 되살릴 수 있다.
export async function locate(maps: KakaoMaps, place: Place): Promise<Point | null> {
  const { query } = place
  if (!query) return null
  const known = found.get(query)
  if (known !== undefined) return known
  return new Promise((resolve) =>
    new maps.services.Geocoder().addressSearch(query, (result, status) => {
      const first = status === 'OK' ? result[0] : undefined
      const point = first ? { lat: first.y, lng: first.x } : null
      // 일시 오류는 기억하지 않아 다음에 다시 묻는다
      if (status !== 'ERROR') found.set(query, point)
      resolve(point)
    }),
  )
}
