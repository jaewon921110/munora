<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { isApp, printHtml } from '../../lib/platform'
import { UI } from '../../messages'

// 견적 문서를 격리된 iframe에 넣는다. 스크립트는 막고(allow-scripts 없음), 인쇄 창만 허용한다.
// html이 바뀌면 srcdoc이 바뀌어 load가 다시 일어나고, 그때 높이를 다시 맞춘다
const props = defineProps<{ html: string; title: string }>()
const frame = ref<HTMLIFrameElement | null>(null)

// 높이를 문서 높이에 맞춘다. 먼저 0으로 줄여야 줄어든 내용(회전 뒤 등)도 맞게 잰다.
function fit(): void {
  const el = frame.value
  const doc = el?.contentDocument
  if (!el || !doc) return
  el.style.height = '0px'
  el.style.height = `${doc.documentElement.scrollHeight}px`
}

// 문서만 인쇄한다: 웹은 iframe 창의 print()를 부르고, 앱은 문서 HTML을 안드로이드 인쇄로 넘긴다
function print(): void {
  if (isApp) {
    void printHtml(props.html, props.title).catch(() => window.alert(UI.common.printFailed))
    return
  }
  const win = frame.value?.contentWindow
  if (!win) return
  win.focus()
  win.print()
}

onMounted(() => window.addEventListener('resize', fit))
onBeforeUnmount(() => window.removeEventListener('resize', fit))

defineExpose({ print })
</script>

<template>
  <iframe
    ref="frame"
    class="doc-frame"
    :srcdoc="html"
    :title="title"
    sandbox="allow-same-origin allow-modals"
    @load="fit"
  />
</template>

<style scoped>
.doc-frame {
  display: block;
  box-sizing: border-box;
  width: 100%;
  max-width: 794px;
  height: 0;
  margin: 0 auto;
  border: 0;
  background: var(--card);
}
</style>
