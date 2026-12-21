import { computed, ref } from 'vue'
import { NETWORK_ERROR, messageFor } from '../messages'

// 오프라인 판단. 브라우저 이벤트만 믿지 않는다(와이파이는 잡히는데 서버에 닿지 않는 경우).
const navigatorDown = ref(false)
const unreachable = ref(false)

// Node처럼 onLine이 없는 곳은 온라인으로 본다.
export function isNavigatorOffline(): boolean {
  return typeof navigator !== 'undefined' && navigator.onLine === false
}

export const offline = computed(() => navigatorDown.value || unreachable.value)

export function isNetworkError(e: unknown): boolean {
  return messageFor(e) === NETWORK_ERROR
}

// 요청 결과를 알린다. null은 성공. 네트워크가 아닌 오류는 상태를 바꾸지 않는다.
export function reportNetwork(error: unknown): void {
  if (error === null) unreachable.value = false
  else if (isNetworkError(error)) unreachable.value = true
}

export function resetConnection(): void {
  navigatorDown.value = isNavigatorOffline()
  unreachable.value = false
}

// 응답 없이 매달리는 요청을 끊긴 것으로 본다. messageFor가 'TypeError: '를 네트워크 오류로 분류한다.
export function within<T>(p: PromiseLike<T>, ms = 8000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(reject, ms, { message: 'TypeError: timeout' })
    p.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e: unknown) => {
        clearTimeout(timer)
        reject(e)
      },
    )
  })
}

navigatorDown.value = isNavigatorOffline()
if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => {
    navigatorDown.value = true
  })
  window.addEventListener('online', () => {
    navigatorDown.value = false
    unreachable.value = false
  })
}
