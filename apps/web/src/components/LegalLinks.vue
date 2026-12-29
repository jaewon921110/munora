<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { isApp } from '../lib/platform'
import { UI } from '../messages'

// 웹에서는 새 탭으로 연다(적던 이름·서명이 남게). 앱은 새 탭이 바깥 브라우저라 그대로 옮긴다
const target = isApp ? undefined : '_blank'
</script>

<template>
  <nav class="legal-links">
    <RouterLink
      class="sub-link"
      to="/terms"
      :target="target"
    >
      {{ UI.legal.terms }}
    </RouterLink>
    <RouterLink
      class="sub-link"
      to="/privacy"
      :target="target"
    >
      {{ UI.legal.privacy }}
    </RouterLink>
  </nav>
</template>

<style scoped>
.legal-links {
  display: flex;
  justify-content: center;
  gap: 20px;
  font-size: 14px;
}
</style>
