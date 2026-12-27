<script setup lang="ts">
import { RouterLink } from 'vue-router'
import { UI } from '../messages'
</script>

<template>
  <nav class="legal-links">
    <RouterLink
      class="sub-link"
      to="/terms"
    >
      {{ UI.legal.terms }}
    </RouterLink>
    <RouterLink
      class="sub-link"
      to="/privacy"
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
