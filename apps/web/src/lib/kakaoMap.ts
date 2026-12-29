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
  Marker: new (options: { map: object; position: object; title: string }) => object
  event: { addListener(target: object, type: string, handler: () => void): void }
  services: {
    Geocoder: new () => { addressSearch(q: string, done: Found): void }
    Places: new () => { keywordSearch(q: string, done: Found): void }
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

// 아파트는 단지 이름으로, 안 나오면 주소로 찾는다. 주택은 주소로 찾는다.
export async function locate(maps: KakaoMaps, place: Place): Promise<Point | null> {
  const known = found.get(place.query)
  if (known !== undefined) return known
  const ask = (run: (done: Found) => void) =>
    new Promise<Point | null>((resolve) =>
      run((result, status) => {
        const first = status === 'OK' ? result[0] : undefined
        resolve(first ? { lat: first.y, lng: first.x } : null)
      }),
    )
  const byName = place.complex === null ? null : await ask((done) => new maps.services.Places().keywordSearch(`${place.query.split(' ').slice(0, 2).join(' ')} ${place.label}`, done))
  const point = byName ?? (place.query ? await ask((done) => new maps.services.Geocoder().addressSearch(place.query, done)) : null)
  found.set(place.query, point)
  return point
}
