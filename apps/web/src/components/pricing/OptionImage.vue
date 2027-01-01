<script setup lang="ts">
import { computed, ref } from 'vue'
import { ask } from '../../lib/ask'
import { optionImages, removeOptionImage, saveOptionImage } from '../../lib/optionImages'
import { UI } from '../../messages'
import { useSession } from '../../stores/session'

const props = defineProps<{ optionId: string; name: string; disabled: boolean }>()

const session = useSession()
const url = computed(() => optionImages.value[props.optionId])
const busy = ref(false)
const failed = ref(false)

async function run(work: (tenantId: string) => Promise<void>): Promise<void> {
  const tenantId = session.membership?.tenantId
  if (!tenantId) return
  busy.value = true
  failed.value = false
  try {
    await work(tenantId)
  } catch {
    failed.value = true
  } finally {
    busy.value = false
  }
}
async function onPick(e: Event): Promise<void> {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) await run((tenantId) => saveOptionImage(tenantId, props.optionId, file))
}
async function remove(): Promise<void> {
  if (!(await ask(UI.pricing.confirmDelete(UI.pricing.optionImage(props.name))))) return
  await run((tenantId) => removeOptionImage(tenantId, props.optionId))
}
</script>

<template>
  <span class="option-image">
    <img
      v-if="url"
      :src="url"
      :alt="UI.pricing.optionImage(name)"
    >
    <label
      class="pick"
      :aria-busy="busy"
    >
      <span>{{ url ? UI.pricing.imageChange : UI.pricing.imageAdd }}</span>
      <input
        type="file"
        accept="image/*"
        class="visually-hidden"
        :aria-label="UI.pricing.optionImage(name)"
        :disabled="disabled || busy"
        @change="onPick"
      >
    </label>
    <button
      v-if="url"
      type="button"
      class="secondary inline"
      :aria-label="UI.pricing.imageRemoveLabel(name)"
      :disabled="disabled || busy"
      @click="remove"
    >
      {{ UI.pricing.imageRemove }}
    </button>
    <span
      v-if="failed"
      role="alert"
      class="field-error"
    >{{ UI.pricing.imageFailed }}</span>
  </span>
</template>

<style scoped>
.option-image {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-top: 4px;
}

img {
  width: 40px;
  height: 40px;
  object-fit: cover;
  border-radius: 6px;
  border: 1px solid var(--edge);
}

.pick {
  min-height: 44px;
  display: inline-flex;
  align-items: center;
  padding: 0 12px;
  border: 1px solid var(--edge);
  border-radius: 10px;
  cursor: pointer;
}

.pick:focus-within {
  outline: 2px solid var(--ink);
}
</style>
