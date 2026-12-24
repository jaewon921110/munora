import { createClient } from '@supabase/supabase-js'
import { captureAuthRedirectError } from './authRedirect'

// 라우터가 주소를 바꾸기 전에 인증 링크 오류를 챙기고, 해시에 실려 온 토큰은 지운다.
captureAuthRedirectError()

// 웹 앱에는 anon 키만 들어간다. 서비스 키는 어디서도 읽지 않는다.
// detectSessionInUrl: 주소의 토큰으로는 로그인하지 않는다. 가입 확인 메일을 누른 뒤에는 비밀번호로 로그인한다.
export const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY, {
  auth: { detectSessionInUrl: false },
})
