import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import pluginVue from 'eslint-plugin-vue'

export default tseslint.config(
  {
    ignores: ['**/dist/**', '**/node_modules/**', '_legacy-jungmun/**'],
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
)
