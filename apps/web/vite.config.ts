import vue from '@vitejs/plugin-vue'
import { readFileSync } from 'node:fs'
import { defineConfig, loadEnv, type Plugin } from 'vite'

// 앱에는 Pages의 _headers가 적용되지 않으므로 같은 CSP를 문서에 넣는다. meta에서는 frame-ancestors를 쓸 수 없다.
function appCsp(): Plugin {
  return {
    name: 'munora-app-csp',
    transformIndexHtml() {
      const headers = readFileSync(new URL('./public/_headers', import.meta.url), 'utf8')
      const csp = /Content-Security-Policy: (.+)/.exec(headers)?.[1]
      if (csp === undefined) throw new Error('public/_headers에 CSP가 없습니다')
      const content = csp.split(';').filter((d) => !d.trim().startsWith('frame-ancestors')).join(';')
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content }, injectTo: 'head-prepend' }]
    },
  }
}

export default defineConfig(({ mode }) => {
  const android = mode === 'android'
  if (android) {
    // 값이 빠진 채로 만든 앱은 실행해야 고장이 드러나므로 빌드에서 막는다
    const env = loadEnv(mode, '../..')
    for (const name of ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_PUBLIC_WEB_URL']) {
      if (!env[name]) throw new Error(`앱 빌드에 ${name}이 필요합니다`)
    }
    // 루트 .env.local의 로컬 값이 그대로 담기면 폰에서는 로그인할 수 없다
    if (!/^https:\/\/(?!localhost|127\.|10\.|192\.168\.)/.test(env.VITE_SUPABASE_URL ?? '')) {
      throw new Error('앱 빌드의 VITE_SUPABASE_URL은 원격 https 주소여야 합니다')
    }
  }
  return {
    // 루트 .env.local만 읽는다. VITE_ 접두사가 없는 값은 번들에 들어가지 않는다.
    envDir: '../..',
    // 작은 글꼴 조각이 data: 주소로 묶이면 CSP(default-src self)가 막는다
    build: { assetsInlineLimit: (file: string) => (file.endsWith('.woff2') ? false : undefined) },
    plugins: [vue(), ...(android ? [appCsp()] : [])],
  }
})
