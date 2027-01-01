// 적던 입력을 잃지 않게 하는 두 가지.
import { onBeforeUnmount, onMounted } from 'vue'

// 새로고침·탭 닫기 전에 브라우저가 묻게 한다
export function warnOnUnload(dirty: () => boolean): void {
  function onBeforeUnload(e: BeforeUnloadEvent): void {
    if (!dirty()) return
    e.preventDefault()
    e.returnValue = ''
  }
  onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
  onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload))
}

// 로그아웃·세션 만료로 화면이 닫히면 묻고 막을 수 없다. 적던 것을 메모리에만 두고(기기에 저장하지 않는다)
// 같은 사람이 같은 업체에서 다시 열면 한 번 돌려준다. owner는 '사용자|업체'.
// 저장 요청을 보낸 적이 있는 입력은 남기지 않는다. 이미 저장됐을 수 있어 돌려주면 두 번 저장된다.
const kept = new Map<string, unknown>()

export function keep(form: string, owner: string, value: unknown): void {
  kept.set(`${form}|${owner}`, value)
}

export function take<T>(form: string, owner: string): T | undefined {
  const key = `${form}|${owner}`
  const value = kept.get(key) as T | undefined
  kept.delete(key)
  return value
}
