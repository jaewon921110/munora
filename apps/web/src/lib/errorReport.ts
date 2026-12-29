import type { App } from 'vue'
import type { Router } from 'vue-router'
import { supabase } from './supabase'

// 화면에서 못 잡은 오류를 DB에 남긴다(0036). 개인정보로 보이는 것은 DB 함수가 지운다.
export function installErrorReport(app: App, router: Router): void {
  const sent = new Set<string>()
  function report(error: unknown) {
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error)
    // 같은 오류는 한 번, 화면을 새로 읽기 전까지 5건까지만
    if (sent.size >= 5 || sent.has(message)) return
    sent.add(message)
    // 실제 주소에는 승인·초대 토큰이 있어 경로 틀(/invite/:token)만 보낸다
    const route = router.currentRoute.value.matched.at(-1)?.path ?? ''
    void supabase
      .rpc('client_error_log', { p_message: message, p_route: route, p_agent: navigator.userAgent })
      .then(undefined, () => {})
  }

  app.config.errorHandler = (error) => {
    console.error(error)
    report(error)
  }
  window.addEventListener('error', (event) => report(event.error ?? event.message))
  window.addEventListener('unhandledrejection', (event) => report(event.reason))
  router.onError(report)
}
