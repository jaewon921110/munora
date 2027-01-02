import { onScopeDispose, ref, type Ref } from 'vue'

// 미디어 쿼리가 맞는지 따라간다. 화면을 떠나면 리스너를 뗀다.
export function useMedia(query: string): Ref<boolean> {
  const mql = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query) : null
  const matches = ref(mql?.matches ?? false)
  const onChange = () => {
    if (mql === null) return
    const el = globalThis.document?.activeElement as HTMLInputElement | null | undefined
    if (el?.type === 'text' || el?.type === 'textarea') {
      // 입력 중에 배치를 바꾸면 칸이 새로 만들어져 적던 글자가 사라진다. 칸을 벗어난 뒤에 바꾼다.
      el.addEventListener('blur', () => setTimeout(onChange, 0), { once: true })
      return
    }
    matches.value = mql.matches
  }
  mql?.addEventListener('change', onChange)
  onScopeDispose(() => mql?.removeEventListener('change', onChange))
  return matches
}
