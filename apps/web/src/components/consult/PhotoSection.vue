<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { fitWithin } from '../../lib/photoImage'
import type { Photo } from '../../lib/photos'
import { canEditMemo, closesEditor, daysWithEditor, dayTitle, memoDirty, memoDirtyFor, pendingControls, photoErrorText } from '../../lib/photoView'
import { UI } from '../../messages'
import { useConsultPhotos } from '../../stores/consultPhotos'
import { usePhotoUploads } from '../../stores/photoUploads'
import { useSession } from '../../stores/session'
import CompositeEditor from './CompositeEditor.vue'
import PhotoViewer, { type ViewerItem } from './PhotoViewer.vue'

// 상담 상세의 사진 영역. 날짜 묶음마다 메모와 썸네일 격자를 보이고, 올리기·메모 쓰기·크게 보기를 연다.
const props = defineProps<{
  consultId: string
  canWrite: boolean
  // 서명한 견적 id(합성 화면이 기본으로 고를 견적)
  signedQuoteId: string | null
}>()

const store = useConsultPhotos()
const uploads = usePhotoUploads()
const session = useSession()

// 메모 편집 중인 날짜와 적던 글. 다시 읽어도 이 글은 남는다.
const editingDay = ref<string | null>(null)
const draft = ref('')
// 편집을 시작할 때의 저장본 글
const base = ref('')
const saving = ref(false)
const conflict = ref(false)
const noteError = ref('')
// v-for 안의 ref는 배열이다(열린 입력칸은 하나)
const memoEl = ref<HTMLTextAreaElement[]>([])

// 편집 중인 날짜에 저장된 사진이 없는가(다른 사람이 마지막 사진을 지움). 이때는 저장할 수 없다.
const noSavedPhotos = computed(() => {
  if (editingDay.value === null) return false
  const view = store.days.find((d) => d.day === editingDay.value)
  return view === undefined || view.photos.length === 0
})

// 메모 글이 저장본과 다르면 참
const memoEditDirty = computed(() => {
  if (editingDay.value === null) return false
  if (noSavedPhotos.value) return !closesEditor(draft.value, base.value)
  return memoDirtyFor(editingDay.value, draft.value, store.days)
})
// 합성 편집 화면에서 저장하지 않은 변경이 있는가(편집 화면이 알린다)
const compositeDirty = ref(false)
// 적던 글 또는 합성 편집이 저장본과 다르면 참. 상담 화면이 나가기 전에 이 값을 본다.
const dirty = computed(() => memoEditDirty.value || compositeDirty.value)
// 저장하지 않은 변경이 있는 날짜(크게 보기에서 마지막 사진을 지울 때 경고에 쓴다)
const dirtyDay = computed(() => (memoEditDirty.value ? editingDay.value : null))
defineExpose({ dirty })

// 문 올려 보기: 편집 화면이 열린 사진 id. 닫으면 뷰어의 "문 올려 보기" 버튼으로 포커스를 돌린다.
// 편집 화면에는 연 순간의 사진을 그대로 넘긴다(목록이 잠깐 비어도 편집 중인 값이 사라지지 않게)
const compositing = ref<Photo | null>(null)
const viewerEl = ref<InstanceType<typeof PhotoViewer> | null>(null)
const compositeSrc = computed(() => (compositing.value ? store.urlOf(store.pathOf(compositing.value.id)) : undefined))
const compositeLabel = computed(() => {
  const item = viewerItems.value.find((i) => i.photo.id === compositing.value?.id)
  return item ? UI.photos.tileLabel(dayTitle(item.day), item.ordinal) : ''
})

function openComposite(photoId: string): void {
  const photo = store.photos.find((p) => p.id === photoId)
  if (!photo) return
  compositing.value = photo
  void store.ensure(store.pathOf(photoId))
}

async function onCompositeClose(): Promise<void> {
  compositing.value = null
  compositeDirty.value = false
  await nextTick()
  viewerEl.value?.focusComposite()
}

// 주소를 못 받은 사진은 다시 받고, 주소는 있는데 그림이 안 뜬 사진은 그림을 다시 받는다
const compositeBroken = computed(() => (compositing.value ? store.isBroken(store.pathOf(compositing.value.id)) : false))

function retryCompositeImage(): void {
  if (compositing.value === null) return
  const path = store.pathOf(compositing.value.id)
  if (store.urlOf(path)) void store.imageFailed(path)
  else void store.ensure(path)
}

function onCompositeImageFailed(): void {
  if (compositing.value) void store.imageFailed(store.pathOf(compositing.value.id))
}

// 편집 중인 사진이 목록에서 사라지면(다른 사람이 지움) 닫는다. 저장하지 않은 편집이 있으면 남겨 둔다(값을 잃지 않게).
watch(
  () => store.photos.some((p) => p.id === compositing.value?.id),
  (present) => {
    if (compositing.value !== null && !present && !compositeDirty.value) void onCompositeClose()
  },
)

// 목록에서 사라진 편집 날짜도 글 칸을 보여 준다(적은 글이 안 보이면 안 된다)
const shownDays = computed(() => daysWithEditor(store.days, editingDay.value))

// 편집 중인 날짜의 저장된 사진이 없어졌으면: 글을 안 고쳤으면 닫고, 고쳤으면 글을 남기고 저장만 막는다.
watch(
  () => store.days,
  () => {
    if (editingDay.value === null || !noSavedPhotos.value) return
    if (closesEditor(draft.value, base.value)) cancelEdit()
  },
)

// 올리는 중·실패 개수가 바뀔 때만 읽히는 안내
const announce = computed(() => {
  const mine = uploads.items.filter((i) => i.consultId === props.consultId)
  const failed = mine.filter((i) => i.status === 'failed').length
  const uploading = mine.length - failed
  const parts: string[] = []
  if (uploading > 0) parts.push(UI.photos.uploading(uploading))
  if (failed > 0) parts.push(UI.photos.failed(failed))
  return parts.join(' · ')
})

const titleEl = ref<HTMLElement | null>(null)
const dayHeads = new Map<string, HTMLElement>()
const tiles = new Map<string, HTMLElement>()

function setDayHead(day: string, el: unknown): void {
  if (el instanceof HTMLElement) dayHeads.set(day, el)
  else dayHeads.delete(day)
}

function setTile(id: string, el: unknown): void {
  if (el instanceof HTMLElement) tiles.set(id, el)
  else tiles.delete(id)
}

// 크게 보기: 화면 순서대로 펼친 목록과, 연 사진 정보
const viewing = ref<{ id: string; day: string } | null>(null)
const viewerItems = computed<ViewerItem[]>(() => {
  const out: ViewerItem[] = []
  for (const view of store.days) {
    view.photos.forEach((photo, i) => {
      out.push({ photo, day: view.day, ordinal: i + 1, dayCount: view.photos.length, dayHasNote: view.note !== null })
    })
  }
  return out
})

function openViewer(photo: Photo, day: string): void {
  viewing.value = { id: photo.id, day }
}

// 닫으면 연 썸네일로 돌아간다. 그 사진이 지워졌으면 그 날짜 제목, 날짜도 없으면 섹션 제목.
async function onViewerClose(): Promise<void> {
  const v = viewing.value
  viewing.value = null
  await nextTick()
  if (v === null) return
  const tile = tiles.get(v.id)
  if (tile) {
    tile.focus()
    return
  }
  const head = dayHeads.get(v.day)
  if (head) {
    head.focus()
    return
  }
  titleEl.value?.focus()
}

// 썸네일 주소와 못 불러온 상태
function thumbSrc(id: string): string | undefined {
  return store.urlOf(store.pathOf(id, true))
}

function thumbBroken(id: string): boolean {
  return store.isBroken(store.pathOf(id, true))
}

function onThumbError(id: string): void {
  void store.imageFailed(store.pathOf(id, true))
}

// 올리기: 고른 파일을 먼저 복사하고 입력 칸을 비운다(같은 파일을 다시 고를 수 있게)
function onPick(e: Event): void {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length > 0) uploads.add(props.consultId, files)
}

// 올리기가 한 장 끝나면 목록을 다시 읽는다
watch(
  () => uploads.done[props.consultId] ?? 0,
  () => {
    void store.load()
  },
)

// 메모 편집
function startEdit(day: string, memo: string): void {
  editingDay.value = day
  draft.value = memo
  base.value = memo
  conflict.value = false
  noteError.value = ''
  void nextTick(() => memoEl.value[0]?.focus())
}

function cancelEdit(): void {
  editingDay.value = null
  draft.value = ''
  base.value = ''
  conflict.value = false
  noteError.value = ''
}

async function saveNote(day: string): Promise<void> {
  if (saving.value) return
  const view = store.days.find((d) => d.day === day)
  // 바뀐 글이 없으면 저장 없이 닫는다
  if (!memoDirty(draft.value, view?.note ?? null)) {
    cancelEdit()
    return
  }
  if (!props.canWrite || noSavedPhotos.value) return
  saving.value = true
  conflict.value = false
  noteError.value = ''
  try {
    const result = await store.saveNote(day, draft.value)
    if (result === 'conflict') {
      // 다시 읽은 최신 메모를 보이고, 적던 글은 그대로 둔다
      conflict.value = true
      return
    }
    cancelEdit()
  } catch (e) {
    noteError.value = photoErrorText(e)
  } finally {
    saving.value = false
  }
}

// 올리는 중·실패 항목의 순번: 그날 저장된 사진 뒤에 이어 붙인다
function pendingNumber(photoCount: number, index: number): number {
  return photoCount + index + 1
}

const hasSession = computed(() => session.membership !== null)

onMounted(() => {
  if (hasSession.value) void store.open(props.consultId, session.membership?.tenantId ?? '')
})

onUnmounted(() => {
  store.close()
})
</script>

<template>
  <section
    class="block"
    aria-labelledby="consult-photos-title"
  >
    <div class="block-head">
      <h2
        id="consult-photos-title"
        ref="titleEl"
        tabindex="-1"
      >
        {{ UI.photos.heading }}
      </h2>
      <div
        v-if="canWrite"
        class="photo-actions"
      >
        <label class="pick">
          <span>{{ UI.photos.capture }}</span>
          <input
            type="file"
            accept="image/*"
            capture="environment"
            class="visually-hidden"
            @change="onPick"
          >
        </label>
        <label class="pick">
          <span>{{ UI.photos.pick }}</span>
          <input
            type="file"
            accept="image/*"
            multiple
            class="visually-hidden"
            @change="onPick"
          >
        </label>
      </div>
    </div>

    <p
      class="announce"
      aria-live="polite"
    >
      {{ announce }}
    </p>
    <div
      v-if="store.error"
      class="alert-row"
    >
      <p
        role="alert"
        class="alert"
      >
        {{ store.error || UI.photos.loadFailed }}
      </p>
      <button
        type="button"
        class="secondary inline"
        :disabled="store.loading"
        @click="store.load()"
      >
        {{ UI.photos.reload }}
      </button>
    </div>
    <p
      v-else-if="store.loading && store.days.length === 0"
      class="field-hint"
    >
      {{ UI.photos.loading }}
    </p>
    <p
      v-else-if="store.days.length === 0"
      class="notice"
    >
      {{ UI.photos.empty }}
    </p>

    <div
      v-for="view in shownDays"
      :key="view.day"
      class="day"
    >
      <h3
        :ref="(el) => setDayHead(view.day, el)"
        class="day-title"
        tabindex="-1"
      >
        {{ dayTitle(view.day) }}
      </h3>

      <div class="memo">
        <form
          v-if="editingDay === view.day"
          class="memo-form"
          @submit.prevent="saveNote(view.day)"
        >
          <label
            class="memo-label"
            :for="`memo-${view.day}`"
          >{{ UI.photos.noteLabel(dayTitle(view.day)) }}</label>
          <p
            v-if="noSavedPhotos"
            role="alert"
            class="alert"
          >
            {{ UI.photos.noteNoPhotos }}
          </p>
          <p
            v-if="conflict"
            role="alert"
            class="alert"
          >
            {{ UI.photos.noteConflict }}
          </p>
          <p
            v-if="noteError"
            role="alert"
            class="alert"
          >
            {{ noteError }}
          </p>
          <textarea
            :id="`memo-${view.day}`"
            ref="memoEl"
            v-model="draft"
            class="memo-input"
            maxlength="500"
            :readonly="!canWrite"
            :disabled="saving"
          />
          <div class="memo-actions">
            <button
              v-if="canWrite && !noSavedPhotos"
              type="submit"
              class="primary inline"
              :disabled="saving"
              :aria-busy="saving"
            >
              {{ UI.photos.noteSave }}
            </button>
            <button
              type="button"
              class="secondary inline"
              :disabled="saving"
              @click="cancelEdit"
            >
              {{ UI.photos.noteCancel }}
            </button>
          </div>
        </form>
        <template v-else>
          <p
            v-if="view.note"
            class="memo-text"
          >
            {{ view.note.memo }}
          </p>
          <button
            v-if="canEditMemo(view.photos.length, canWrite)"
            type="button"
            class="secondary inline"
            @click="startEdit(view.day, view.note?.memo ?? '')"
          >
            {{ view.note ? UI.photos.noteEdit : UI.photos.noteWrite }}
          </button>
        </template>
      </div>

      <ul class="grid">
        <li
          v-for="photo in view.photos"
          :key="photo.id"
        >
          <button
            :ref="(el) => setTile(photo.id, el)"
            type="button"
            class="tile"
            @click="openViewer(photo, view.day)"
          >
            <img
              v-if="thumbSrc(photo.id) && !thumbBroken(photo.id)"
              :src="thumbSrc(photo.id)"
              :width="fitWithin(photo.width, photo.height, 400).width"
              :height="fitWithin(photo.width, photo.height, 400).height"
              :alt="UI.photos.tileLabel(dayTitle(view.day), view.photos.indexOf(photo) + 1)"
              loading="lazy"
              @error="onThumbError(photo.id)"
            >
            <span
              v-else
              class="tile-note"
            >{{ thumbBroken(photo.id) ? UI.photos.thumbFailed : UI.photos.loading }}</span>
            <span
              v-if="store.composited.has(photo.id)"
              class="badge"
            >{{ UI.photos.composite }}</span>
          </button>
        </li>

        <li
          v-for="(item, j) in view.pending"
          :key="item.id"
          class="pending-item"
        >
          <div
            class="tile pending"
            :class="{ failed: item.status === 'failed' }"
          >
            <template v-if="item.status === 'failed'">
              <span class="tile-title">{{ UI.photos.failedTitle }}</span>
              <span class="tile-error">{{ item.error }}</span>
            </template>
            <template v-else-if="item.status === 'uploading'">
              <span
                class="chip"
                aria-hidden="true"
              >{{ item.progress }}%</span>
              <progress
                class="bar"
                :value="item.progress"
                max="100"
                :aria-label="UI.photos.progressLabel(pendingNumber(view.photos.length, j))"
              />
            </template>
            <span
              v-else
              class="tile-note"
            >{{ UI.photos.waiting }}</span>
          </div>
          <div class="pending-actions">
            <button
              v-if="pendingControls(item, canWrite).retry"
              type="button"
              class="secondary inline"
              :aria-label="UI.photos.retryLabel(pendingNumber(view.photos.length, j))"
              @click="uploads.retry(item.id)"
            >
              {{ UI.photos.retry }}
            </button>
            <button
              type="button"
              class="secondary inline"
              :aria-label="UI.photos.cancelLabel(pendingNumber(view.photos.length, j))"
              @click="uploads.cancel(item.id)"
            >
              {{ UI.photos.cancel }}
            </button>
          </div>
        </li>
      </ul>
    </div>

    <PhotoViewer
      v-if="viewing"
      ref="viewerEl"
      :items="viewerItems"
      :open-id="viewing.id"
      :can-write="canWrite"
      :dirty-day="dirtyDay"
      @close="onViewerClose"
      @composite="openComposite"
    />

    <!-- 뷰어 밖(형제)에 둔다: 방향키가 사진 넘기기로 가지 않게 -->
    <CompositeEditor
      v-if="compositing !== null"
      :key="compositing.id"
      :photo="compositing"
      :label="compositeLabel"
      :src="compositeSrc"
      :broken="compositeBroken"
      :consult-id="consultId"
      :signed-quote-id="signedQuoteId"
      :can-write="canWrite"
      @close="onCompositeClose"
      @saved="store.refreshComposited()"
      @image-failed="onCompositeImageFailed"
      @retry-image="retryCompositeImage"
      @dirty="(v: boolean) => (compositeDirty = v)"
    />
  </section>
</template>

<style scoped>
h2 {
  margin: 0;
  font-size: 18px;
  line-height: 1.3;
}

.block-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 12px;
}

.photo-actions {
  display: flex;
  gap: 8px;
  width: 100%;
}

@media (min-width: 768px) {
  .photo-actions {
    width: auto;
  }
}

/* 입력 칸은 화면에서만 숨기고 키보드로는 닿게 둔다. 포커스 링은 감싼 칸이 그린다. */
.pick {
  position: relative;
  display: inline-flex;
  flex: 1 1 0;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
  font-weight: 600;
  cursor: pointer;
}

.pick:has(input:focus-visible) {
  outline: 3px solid var(--main);
  outline-offset: 2px;
}

.visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  opacity: 0;
}

.notice,
.field-hint,
.announce {
  margin: 0;
  color: var(--mut);
}

/* 안내 칸은 항상 있고 글이 있을 때만 간격을 준다(빈 칸이 빈 틈으로 보이지 않게) */
.announce:not(:empty) {
  margin-bottom: 8px;
}

.alert-row {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
}

.alert {
  margin: 0;
  color: var(--bad);
}

.day {
  margin-top: 20px;
}

.day:first-of-type {
  margin-top: 0;
}

.day-title {
  margin: 0 0 8px;
  font-size: 15px;
  font-weight: 600;
  line-height: 1.3;
}

.memo {
  margin-bottom: 8px;
}

.memo-text {
  margin: 0 0 8px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.memo-form {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.memo-label {
  color: var(--mut);
}

.memo-input {
  box-sizing: border-box;
  width: 100%;
  min-height: 96px;
  padding: 8px 12px;
  font-size: 16px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
}

.memo-actions {
  display: flex;
  gap: 8px;
}

.inline {
  box-sizing: border-box;
  min-width: 72px;
  min-height: 44px;
  margin-top: 0;
  padding: 0 16px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
  font: inherit;
  font-weight: 600;
}

.primary {
  border-color: var(--main);
  background: var(--main);
  color: #fff;
}

.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: 6px;
  margin: 0;
  padding: 4px;
  list-style: none;
}

.tile,
.pending {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: 100%;
  aspect-ratio: 1;
  padding: 0;
  border: 1px solid var(--line);
  border-radius: 8px;
  overflow: hidden;
  background: var(--wash);
  cursor: pointer;
}

.tile img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.tile:focus-visible {
  outline: 3px solid var(--main);
  outline-offset: 2px;
}

.badge {
  position: absolute;
  left: 6px;
  bottom: 6px;
  padding: 2px 8px;
  border-radius: 999px;
  color: #fff;
  background: rgb(59 43 33 / 0.8);
  font-size: 13px;
}

.tile-note,
.tile-error,
.tile-title {
  padding: 4px 6px;
  font-size: 13px;
  color: var(--mut);
  text-align: center;
  overflow-wrap: anywhere;
}

.pending {
  cursor: default;
}

.pending.failed {
  border: 2px solid var(--bad);
}

.pending.failed .tile-title {
  color: var(--bad);
  font-weight: 600;
}

.chip {
  position: absolute;
  top: 6px;
  left: 6px;
  padding: 2px 8px;
  border-radius: 999px;
  color: #fff;
  background: rgb(59 43 33 / 0.8);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.bar {
  position: absolute;
  right: 6px;
  bottom: 6px;
  left: 6px;
  width: calc(100% - 12px);
  height: 6px;
}

.pending-item {
  min-width: 0;
}

.pending-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 4px;
}
</style>
