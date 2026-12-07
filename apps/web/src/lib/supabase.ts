import { createClient } from '@supabase/supabase-js'
import { captureAuthRedirectError } from './authRedirect'

// 클라이언트가 주소 해시를 읽기 전에 인증 링크 오류를 먼저 챙긴다.
captureAuthRedirectError()

// 웹 앱에는 anon 키만 들어간다. 서비스 키는 어디서도 읽지 않는다.
export const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY)
