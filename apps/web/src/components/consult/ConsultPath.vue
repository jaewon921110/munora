<script setup lang="ts">
import { computed } from 'vue'
import { UI } from '../../messages'
import { pathStep } from '../../lib/consultPath'
import type { Consult } from '../../stores/consults'

// 상담 → 견적 → 계약 → 시공. 손님이 어디까지 왔는지 한눈에 보인다.
const props = defineProps<{ status: Consult['status']; quoted: boolean }>()
const step = computed(() => pathStep(props.status, props.quoted))
</script>

<template>
  <!-- 종료한 상담에는 길이 없다 -->
  <span
    v-if="step !== null"
    class="path"
    role="img"
    :aria-label="UI.path.label(UI.path.steps[Math.min(step, 3)] ?? '', step === 4)"
  >
    <span
      v-for="(name, i) in UI.path.steps"
      :key="name"
      :class="{ done: i < step, now: i === step }"
      aria-hidden="true"
    >{{ name }}</span>
  </span>
</template>

<style scoped>
.path {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  margin: 8px 0 4px;
  color: var(--mut);
  font-size: 12px;
  font-weight: 400;
  text-align: center;
}

.path > span {
  position: relative;
  padding-top: 18px;
}

.path > span::before {
  content: "";
  position: absolute;
  z-index: 1;
  top: 2px;
  left: calc(50% - 6px);
  box-sizing: border-box;
  width: 12px;
  height: 14px;
  border-radius: 6px 6px 2px 2px;
  background: var(--line);
}

.path > span::after {
  content: "";
  position: absolute;
  top: 8px;
  left: -50%;
  width: 100%;
  height: 3px;
  background: var(--line);
}

.path > span:first-child::after {
  display: none;
}

.path > .done::before,
.path > .done::after,
.path > .now::after {
  background: var(--main);
}

.path > .now {
  color: var(--ink);
  font-weight: 700;
}

.path > .now::before {
  border: 3px solid var(--main);
  background: var(--card);
}
</style>
