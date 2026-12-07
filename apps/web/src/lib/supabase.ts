import { createClient } from '@supabase/supabase-js'
import { captureAuthRedirectError } from './authRedirect'

// 클라이언트가 주소 해시를 읽기 전에 인증 링크 오류를 먼저 챙긴다.
captureAuthRedirectError()

export const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY)
