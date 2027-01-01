<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { UI } from '../messages'
// 설치한 앱에는 주소창과 뒤로 가기 버튼이 없어, 화면마다 홈으로 가는 링크가 필요하다
</script>

<template>
  <RouterLink
    class="home-link"
    to="/"
  >
    <span aria-hidden="true">←</span>{{ UI.common.home }}
  </RouterLink>
</template>

<style scoped>
.home-link {
  display: inline-flex;
  align-self: flex-start;
  align-items: center;
  gap: 4px;
  min-width: 44px;
  min-height: 44px;
  color: var(--ink);
}
</style>
