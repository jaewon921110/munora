import { onScopeDispose, ref, type Ref } from 'vue'

// 미디어 쿼리가 맞는지 따라간다. 화면을 떠나면 리스너를 뗀다.
export function useMedia(query: string): Ref<boolean> {
  const mql = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query) : null
  const matches = ref(mql?.matches ?? false)
  const onChange = (e: MediaQueryListEvent) => {
    matches.value = e.matches
  }
  mql?.addEventListener('change', onChange)
  onScopeDispose(() => mql?.removeEventListener('change', onChange))
  return matches
}
