import { createClient } from '@supabase/supabase-js'

// 웹 앱에는 anon 키만 들어간다. 서비스 키는 어디서도 읽지 않는다.
export const supabase = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY)
