<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ask } from '../../lib/ask'
import { addService, listServices, removeService, type Service } from '../../lib/services'
import { UI, errorText } from '../../messages'
import { useConsultPhotos } from '../../stores/consultPhotos'
import { usePhotoUploads } from '../../stores/photoUploads'

// 시공을 마친 상담의 AS 이력: 일자·내용·사진. 사진 목록은 위의 사진 영역이 읽은 것을 같이 쓴다.
const props = defineProps<{ consultId: string; canWrite: boolean }>()

const photos = useConsultPhotos()
const uploads = usePhotoUploads()
const items = ref<Service[]>([])
const error = ref('')
const busy = ref(false)
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: photos.timezone }).format(new Date())
const day = ref(today())
const content = ref('')

async function load(): Promise<void> {
  error.value = ''
  try {
    items.value = await listServices(props.consultId)
  } catch (e) {
    error.value = errorText(e)
  }
}

async function run(action: () => Promise<void>): Promise<void> {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await action()
    await load()
  } catch (e) {
    error.value = errorText(e)
  } finally {
    busy.value = false
  }
}

function save(): void {
  if (!content.value.trim() || !day.value) return
  void run(async () => {
    await addService(props.consultId, day.value, content.value)
    content.value = ''
  })
}

async function remove(item: Service): Promise<void> {
  if (!(await ask(UI.service.confirmRemove))) return
  void run(async () => {
    await removeService(item.id)
    await photos.load()
  })
}

function thumbsOf(id: string): { id: string; url: string | undefined }[] {
  return photos.photos.filter((p) => p.serviceId === id).map((p) => ({ id: p.id, url: photos.urlOf(photos.pathOf(p.id, true)) }))
}

function onPick(serviceId: string, e: Event): void {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  input.value = ''
  if (files.length === 0) return
  // 고른 즉시 지금 계정의 대기열에 넣는다. 만료 확인은 올리기 직전에 대기열이 한다
  uploads.add(props.consultId, files, serviceId)
}

onMounted(load)
</script>

<template>
  <section
    class="block"
    aria-labelledby="consult-service-title"
  >
    <div class="block-head">
      <h2 id="consult-service-title">
        {{ UI.service.title }}
      </h2>
    </div>
    <p
      role="alert"
      class="alert"
    >
      {{ error }}
    </p>
    <p v-if="items.length === 0">
      {{ UI.service.empty }}
    </p>
    <ul class="list">
      <li
        v-for="item in items"
        :key="item.id"
      >
        <p><strong>{{ item.servedOn }}</strong></p>
        <p class="content">
          {{ item.content }}
        </p>
        <ul class="thumbs">
          <li
            v-for="photo in thumbsOf(item.id)"
            :key="photo.id"
          >
            <img
              v-if="photo.url"
              :src="photo.url"
              :alt="UI.service.photoAlt(item.servedOn)"
            >
          </li>
        </ul>
        <template v-if="canWrite">
          <label class="pick add-photo">
            <span>{{ UI.service.addPhoto }}</span>
            <input
              type="file"
              accept="image/*"
              multiple
              class="visually-hidden"
              @change="onPick(item.id, $event)"
            >
          </label>
          <button
            type="button"
            class="secondary"
            :disabled="busy"
            @click="remove(item)"
          >
            {{ UI.service.remove }}
          </button>
        </template>
      </li>
    </ul>
    <form
      v-if="canWrite"
      @submit.prevent="save"
    >
      <div class="field">
        <label for="service-day">{{ UI.service.day }}</label>
        <input
          id="service-day"
          v-model="day"
          type="date"
          min="2020-01-01"
          :max="today()"
          required
        >
      </div>
      <div class="field">
        <label for="service-content">{{ UI.service.content }}</label>
        <textarea
          id="service-content"
          v-model="content"
          maxlength="2000"
          rows="3"
          required
        />
      </div>
      <button
        type="submit"
        class="primary"
        :disabled="busy || !content.trim()"
      >
        {{ UI.service.save }}
      </button>
    </form>
  </section>
</template>

<style scoped>
.list,
.thumbs {
  padding: 0;
  list-style: none;
}

.list > li {
  padding: 8px 0;
  border-bottom: 1px solid var(--line);
}

.content {
  white-space: pre-wrap;
}

.thumbs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.thumbs img {
  width: 76px;
  height: 76px;
  border-radius: 12px;
  object-fit: cover;
}

.add-photo {
  margin: 0 8px 8px 0;
}

.field textarea {
  box-sizing: border-box;
  min-height: 96px;
  padding: 10px 12px;
  font: inherit;
  font-size: 16px;
  border: 1px solid var(--edge);
  border-radius: 14px;
  color: var(--ink);
  background: var(--card);
  resize: vertical;
}
</style>
