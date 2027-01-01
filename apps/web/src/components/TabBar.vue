<script setup lang="ts">
import { computed } from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import { UI } from '../messages'

const route = useRoute()

const TABS = [
  { to: '/', wide: true, label: UI.common.home, names: ['home'], icon: 'M3 11l9-7 9 7v9H3z' },
  // 앞의 두 칸을 1.5배로 벌려 가운데 '새 상담' 단추가 화면 한가운데에 오게 한다(2칸 : 3칸)
  { to: '/consults', wide: true, label: UI.tabs.customers, names: ['consults', 'consult'], icon: 'M12 4a4 4 0 100 8 4 4 0 000-8zM4 21c1-6 15-6 16 0' },
  { to: '/consults?new=1', label: UI.consults.newConsult, names: [] as string[], icon: 'M12 5v14M5 12h14', big: true },
  { to: '/schedule', label: UI.home.schedule, names: ['schedule'], icon: 'M4 6h16v15H4zM4 11h16M8 3v5M16 3v5' },
  { to: '/cases', label: UI.tabs.cases, names: ['cases'], icon: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4' },
  { to: '/more', label: UI.tabs.more, names: ['more', 'members', 'pricing', 'company', 'profile', 'vendors', 'vendor', 'settlement'], icon: 'M4 7h16M4 12h16M4 17h16' },
]

const current = computed(() => String(route.name ?? ''))
</script>

<template>
  <nav
    class="tabs"
    :aria-label="UI.home.menu"
  >
    <RouterLink
      v-for="t in TABS"
      :key="t.to"
      :to="t.to"
      :replace="t.big === true && current === 'consults'"
      class="tab"
      :class="{ on: t.names.includes(current), big: t.big, wide: t.wide }"
      :aria-current="t.names.includes(current) ? 'page' : undefined"
    >
      <span class="icon">
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
        ><path :d="t.icon" /></svg>
      </span>
      {{ t.label }}
    </RouterLink>
  </nav>
</template>

<style scoped>
.tabs {
  position: fixed;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 15;
  display: flex;
  justify-content: center;
  padding: 4px 8px calc(8px + env(safe-area-inset-bottom));
  background: var(--card);
  border-top: 1px solid var(--line);
}

.tab {
  display: flex;
  flex: 1;
  max-width: 120px;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 2px;
  min-height: 52px;
  color: var(--mut);
  font-size: 12px;
  white-space: nowrap;
  text-decoration: none;
}

.tab.wide {
  flex: 1.5;
  max-width: 180px;
}

.tab.on {
  color: var(--main);
  font-weight: 700;
}

.icon {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 28px;
}

svg {
  width: 24px;
  height: 24px;
  fill: none;
  stroke: currentColor;
  stroke-width: 2;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.big .icon {
  width: 52px;
  height: 52px;
  margin-top: -24px;
  border-radius: 20px;
  background: var(--main);
  color: #fff;
}
</style>
