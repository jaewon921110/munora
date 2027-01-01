import vue from '@vitejs/plugin-vue'
import { existsSync, readFileSync } from 'node:fs'
import { defineConfig, loadEnv, type Plugin } from 'vite'

function deployedCsp(): string {
  const headers = readFileSync(new URL('./public/_headers', import.meta.url), 'utf8')
  const csp = /Content-Security-Policy: (.+)/.exec(headers)?.[1]
  if (csp === undefined) throw new Error('public/_headers에 CSP가 없습니다')
  return csp.trim()
}

// 폰과 고객이 닿을 수 있는 https 오리진(경로·쿼리 없음)인지 본다. 여기에 /approve 따위를 붙여 링크를 만든다. 점 없는 이름(localhost 등), 내부·시험용 예약 이름, IP 주소는 아니다.
function isPublicHttps(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  const host = url.hostname.replace(/\.$/, '')
  return url.protocol === 'https:' && url.pathname === '/' && !/[?#@]/.test(value) && host.includes('.') && !/\.(localhost|local|internal|invalid|test|example|home\.arpa)$/.test(host) && !/^[\d.]+$/.test(host) && !host.startsWith('[')
}

// 앱에는 Pages의 _headers가 적용되지 않으므로 같은 CSP를 문서에 넣는다. meta에서는 frame-ancestors를 쓸 수 없다.
function appCsp(): Plugin {
  return {
    name: 'munora-app-csp',
    transformIndexHtml() {
      const content = deployedCsp().split(';').filter((d) => !d.trim().startsWith('frame-ancestors')).join(';')
      return [{ tag: 'meta', attrs: { 'http-equiv': 'Content-Security-Policy', content }, injectTo: 'head-prepend' }]
    },
  }
}

export default defineConfig(({ mode }) => {
  const android = mode === 'android'
  const env = loadEnv(mode, '../..')
  // vite preview(E2E)도 배포와 같은 CSP로 돌린다. 로컬 Supabase 주소만 더 허용한다.
  const api = URL.canParse(env.VITE_SUPABASE_URL ?? '') ? new URL(env.VITE_SUPABASE_URL).origin : ''
  const previewCsp = deployedCsp().replaceAll('https://*.supabase.co', `https://*.supabase.co ${api}`)
  if (android) {
    // 값이 빠진 채로 만든 앱은 실행해야 고장이 드러나므로 빌드에서 막는다
    for (const name of ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY', 'VITE_PUBLIC_WEB_URL']) {
      if (!env[name]) throw new Error(`앱 빌드에 ${name}이 필요합니다`)
    }
    // 루트 .env.local의 로컬 값이 그대로 담기면 폰에서는 로그인할 수 없고, 고객에게 보낸 링크도 열리지 않는다
    for (const name of ['VITE_SUPABASE_URL', 'VITE_PUBLIC_WEB_URL']) {
      if (!isPublicHttps(env[name] ?? '')) {
        throw new Error(`앱 빌드의 ${name}은 원격 https 주소여야 합니다`)
      }
    }
  }
  return {
    // 일정 알림은 Firebase 설정 파일이 있는 안드로이드 빌드에서만 켠다
    define: { 'import.meta.env.VITE_PUSH': JSON.stringify(android && existsSync(new URL('./android/app/google-services.json', import.meta.url)) ? '1' : '') },
    // 루트 .env.local만 읽는다. VITE_ 접두사가 없는 값은 번들에 들어가지 않는다.
    envDir: '../..',
    preview: { headers: { 'Content-Security-Policy': previewCsp } },
    // 작은 글꼴 조각이 data: 주소로 묶이면 CSP(default-src self)가 막는다
    build: { assetsInlineLimit: (file: string) => (file.endsWith('.woff2') ? false : undefined) },
    plugins: [vue(), ...(android ? [appCsp()] : [])],
  }
})
