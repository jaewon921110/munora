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
    // 타입 검사(vue-tsc)가 미정의 이름을 잡는다. tseslint가 .ts에 하는 것과 같은 설정이다.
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
