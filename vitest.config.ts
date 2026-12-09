import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

// 루트에는 @supabase/supabase-js가 없다(웹 앱의 의존성이다). 통합 시험이 웹과 같은 패키지를 쓰도록 별칭만 건넨다. 새 의존성은 없다.
export default defineConfig({
  resolve: {
    alias: {
      '@supabase/supabase-js': fileURLToPath(new URL('./apps/web/node_modules/@supabase/supabase-js', import.meta.url)),
    },
  },
})
