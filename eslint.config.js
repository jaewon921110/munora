import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import pluginVue from 'eslint-plugin-vue'

export default tseslint.config(
  {
    // playwright-report·test-results는 E2E 실행이 만드는 산출물(번들 JS 포함)이라 린트하지 않는다
    ignores: ['**/dist/**', '**/node_modules/**', '_legacy-jungmun/**', 'playwright-report/**', 'test-results/**', 'apps/web/android/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  ...pluginVue.configs['flat/recommended'],
  {
    files: ['**/*.vue'],
    languageOptions: {
      parserOptions: {
        parser: tseslint.parser,
      },
    },
    // .vue 파일은 모두 lang="ts"이고, 브라우저 전역(window, navigator)과 DOM 타입 이름을 쓴다.
    // no-undef는 이 이름들을 모른다. 전역 목록을 주려면 globals 패키지가 필요하므로(새 의존성) 끈다.
    // 미정의 이름은 타입 검사(vue-tsc)가 잡는다. tseslint가 .ts에 하는 것과 같은 설정이다.
    rules: {
      'no-undef': 'off',
    },
  },
  {
    rules: {
      'vue/no-v-html': 'error',
    },
  },
  {
    // Supabase Edge Function(Deno)이 이 패키지 소스를 상대 경로로 직접 가져온다.
    // Deno는 상대 import에 확장자(.ts)가 필요하다. ?raw 가져오기(시험용 SQL 읽기)는 Vite 전용이라 예외다.
    files: ['packages/pricing/src/**/*.ts', 'packages/schema/src/**/*.ts', 'supabase/functions/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', {
        patterns: [{
          regex: '^\\.{1,2}/(?!.*\\.ts$)(?!.*\\?raw$)',
          message: 'Deno용: 상대 import는 .ts로 끝나야 한다',
        }],
      }],
    },
  },
)
