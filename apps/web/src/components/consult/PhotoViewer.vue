<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import type { Photo } from '../../lib/photos'
import { offline } from '../../lib/connection'
import { dayTitle, photoErrorText, removesDayMemo, timeLabel } from '../../lib/photoView'
import { UI } from '../../messages'
import { useConsults } from '../../stores/consults'
import { useConsultPhotos } from '../../stores/consultPhotos'

// 사진 크게 보기. <dialog>를 연 채로 보인다(PickSheet와 같은 방식). 목록은 화면 순서(최신 날짜 먼저)대로 받는다.
export interface ViewerItem {
  photo: Photo
  day: string
  // 같은 날짜 안의 순번과 그날 사진 수
  ordinal: number
  dayCount: number
  dayHasNote: boolean
}

const props = defineProps<{
  items: ViewerItem[]
  openId: string
  canWrite: boolean
  // 저장하지 않은 메모 변경이 있는 날짜(없으면 null)
  dirtyDay: string | null
}>()
const emit = defineEmits<{
  close: []
  composite: [photoId: string]
}>()

const store = useConsultPhotos()
const consults = useConsults()
const dlg = ref<HTMLDialogElement | null>(null)
const closeBtn = ref<HTMLButtonElement | null>(null)
const compositeBtn = ref<HTMLButtonElement | null>(null)
// 지금 보이는 사진은 id로 붙잡는다. 목록이 다시 읽혀도 같은 사진을 가리킨다.
const currentId = ref(props.openId)
const busy = ref(false)
const error = ref('')

const index = computed(() => props.items.findIndex((i) => i.photo.id === currentId.value))
const cur = computed(() => (index.value >= 0 ? props.items[index.value] : null))
const hasPrev = computed(() => index.value > 0)
const hasNext = computed(() => index.value >= 0 && index.value < props.items.length - 1)
const src = computed(() => (cur.value ? store.urlOf(store.pathOf(cur.value.photo.id)) : undefined))
const broken = computed(() => (cur.value ? store.isBroken(store.pathOf(cur.value.photo.id)) : false))
const uploader = computed(() => {
  if (!cur.value) return ''
  const name = consults.members.find((m) => m.userId === cur.value?.photo.createdBy)?.name
  return name ?? UI.consults.unknownMember
})

// 이 사진을 지우면 날짜 메모도 같이 지워지는지(그날의 마지막 사진이고 메모가 있을 때)
const removesNote = computed(
  () => cur.value !== null && removesDayMemo(cur.value.dayCount, cur.value.dayHasNote, props.dirtyDay === cur.value.day),
)
// 문 올려 보기: 쓸 수 있거나, 이미 합성이 있으면 보인다(읽기 전용이면 합성이 있을 때만)
const canCompose = computed(() => cur.value !== null && (props.canWrite || store.composited.has(cur.value.photo.id)))

// 합성 화면을 닫고 돌아왔을 때 포커스를 버튼에 둔다
function focusComposite(): void {
  compositeBtn.value?.focus()
}

defineExpose({ focusComposite })

function openComposite(): void {
  if (cur.value) emit('composite', cur.value.photo.id)
}

onMounted(() => {
  // 연 사진이 이미 목록에 없으면 빈 창을 열지 않고 바로 닫는다(닫기 버튼도 없으니)
  if (index.value < 0) {
    emit('close')
    return
  }
  dlg.value?.showModal()
  closeBtn.value?.focus()
})

// 그날 사진을 보기 시작할 때 큰 그림 주소를 받는다
watch(
  () => cur.value?.photo.id,
  (id) => {
    if (id) void store.ensure(store.pathOf(id))
  },
  { immediate: true },
)

// 보던 사진이 목록에서 사라졌으면(다른 사람이 지움) 닫는다
watch(index, (i) => {
  if (i < 0) close()
})

function close(): void {
  dlg.value?.close()
}

function prev(): void {
  if (!hasPrev.value) return
  currentId.value = props.items[index.value - 1].photo.id
  error.value = ''
}

function next(): void {
  if (!hasNext.value) return
  currentId.value = props.items[index.value + 1].photo.id
  error.value = ''
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'ArrowLeft') prev()
  else if (e.key === 'ArrowRight') next()
}

function onImageError(): void {
  if (cur.value) void store.imageFailed(store.pathOf(cur.value.photo.id))
}

// 지우기: 확인 뒤 완전 삭제. 실패하면 창을 닫지 않고 문구를 보인다.
async function remove(): Promise<void> {
  const c = cur.value
  if (c === null || busy.value) return
  const message =
    UI.photos.confirmDelete +
    (removesNote.value ? UI.photos.confirmDeleteNote : '') +
    (store.composited.has(c.photo.id) ? UI.photos.confirmDeleteComposite : '')
  if (!window.confirm(message)) return
  // 다음 사진(없으면 이전 사진)을 먼저 골라 두어, 목록이 바뀌어도 창이 닫히지 않게 한다
  const before = currentId.value
  const neighbor = props.items[index.value + 1] ?? props.items[index.value - 1] ?? null
  if (neighbor) currentId.value = neighbor.photo.id
  busy.value = true
  error.value = ''
  try {
    await store.remove(c.photo.id)
    if (neighbor === null) close()
  } catch (e) {
    currentId.value = before
    error.value = photoErrorText(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <dialog
    ref="dlg"
    class="viewer"
    aria-labelledby="photo-viewer-title"
    @close="emit('close')"
    @keydown="onKey"
  >
    <div
      v-if="cur"
      class="viewer-body"
    >
      <div class="top">
        <button
          ref="closeBtn"
          type="button"
          class="secondary inline"
          @click="close"
        >
          {{ UI.photos.viewerClose }}
        </button>
        <p class="who">
          {{ uploader }} · {{ timeLabel(cur.photo.createdAt) }}
        </p>
        <button
          v-if="canWrite"
          type="button"
          class="secondary inline danger"
          :disabled="busy"
          @click="remove"
        >
          {{ UI.photos.viewerDelete }}
        </button>
      </div>
      <h2
        id="photo-viewer-title"
        class="title"
      >
        {{ UI.photos.viewerTitle(dayTitle(cur.day), cur.ordinal, cur.dayCount) }}
      </h2>
      <div class="picture">
        <img
          v-if="src && !broken"
          :src="src"
          :width="cur.photo.width"
          :height="cur.photo.height"
          :alt="UI.photos.tileLabel(dayTitle(cur.day), cur.ordinal)"
          @error="onImageError"
        >
        <p
          v-else
          class="notice"
        >
          {{ broken ? UI.photos.viewerImageFailed : UI.photos.loading }}
        </p>
      </div>
      <p
        v-if="error"
        role="alert"
        class="alert"
      >
        {{ error }}
      </p>
      <button
        v-if="canCompose"
        ref="compositeBtn"
        type="button"
        class="secondary big"
        :disabled="offline"
        @click="openComposite"
      >
        {{ UI.composite.open }}
      </button>
      <p
        v-if="canCompose && offline"
        class="field-hint"
      >
        {{ UI.offline.needConnection }}
      </p>
      <div class="nav">
        <button
          type="button"
          class="secondary big"
          :aria-disabled="!hasPrev"
          @click="prev"
        >
          {{ UI.photos.viewerPrev }}
        </button>
        <button
          type="button"
          class="secondary big"
          :aria-disabled="!hasNext"
          @click="next"
        >
          {{ UI.photos.viewerNext }}
        </button>
      </div>
    </div>
  </dialog>
</template>

<style scoped>
.viewer {
  box-sizing: border-box;
  width: 100vw;
  max-width: 100vw;
  height: 100dvh;
  max-height: 100dvh;
  margin: 0;
  padding: 16px;
  border: 0;
  color: var(--ink);
  background: var(--card);
}

@media (min-width: 768px) {
  .viewer {
    width: 100%;
    max-width: 720px;
    height: auto;
    max-height: 100dvh;
    margin: auto;
    border: 1px solid var(--edge);
    border-radius: 20px;
  }
}

.viewer::backdrop {
  background: rgb(59 43 33 / 0.6);
}

.viewer-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
  height: 100%;
}

.top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

/* 전역 button은 폭을 다 써서 가운데 글이 세 줄로 깨진다 */
.top button {
  flex: none;
  width: auto;
  min-width: 88px;
}

.who {
  flex: 1;
  min-width: 0;
  margin: 0;
  color: var(--mut);
  font-size: 14px;
  text-align: center;
  overflow-wrap: anywhere;
}

.title {
  margin: 0;
  font-size: 16px;
  line-height: 1.3;
}

.picture {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  justify-content: center;
  min-height: 0;
}

.picture img {
  display: block;
  max-width: 100%;
  max-height: 60dvh;
  width: auto;
  height: auto;
  object-fit: contain;
  outline: 1px solid rgb(0 0 0 / 0.1);
  outline-offset: -1px;
}

.notice,
.alert {
  margin: 0;
  color: var(--mut);
}

.alert {
  color: var(--bad);
}

.nav {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}

.inline,
.big {
  box-sizing: border-box;
  min-height: 48px;
  margin-top: 0;
  padding: 0 16px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
  font: inherit;
  font-weight: 600;
}

/* 전역 button의 width: 100%를 되돌린다. 안 그러면 가운데 작성자·시각이 여러 줄로 눌린다 */
.inline {
  width: auto;
  flex: none;
  min-width: 72px;
}

.big[aria-disabled='true'] {
  opacity: 0.4;
}

.danger {
  color: var(--bad);
  border-color: var(--bad);
}

button:focus-visible {
  outline: 3px solid var(--main);
  outline-offset: 2px;
}
</style>
