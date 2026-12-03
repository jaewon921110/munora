import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  // 루트 .env.local만 읽는다. VITE_ 접두사가 없는 값은 번들에 들어가지 않는다.
  envDir: '../..',
  plugins: [vue()],
})
