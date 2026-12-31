<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { downloadCases, listCases, type Case } from '../lib/cases'
import { loadMaps, locate, mapKey } from '../lib/kakaoMap'
import { photoPath, signedUrls } from '../lib/photos'
import { downloadErrorText, useCaseDownload } from '../lib/useCaseDownload'
import { UI, errorText } from '../messages'
import { useSession } from '../stores/session'

// 시공 사례(직원 전용): 완료하고 사진이 있는 상담을 단지·동별로 묶어 지도와 목록에 보인다.
const session = useSession()
const cases = ref<Case[]>([])
const loading = ref(true)
const error = ref('')
const mapError = ref('')
const picked = ref<string | null>(null)
const search = ref('')
const thumbs = ref(new Map<string, string>())
const progress = ref('')
const mapEl = ref<HTMLElement | null>(null)
const startDownload = useCaseDownload()

const groups = computed(() => {
  const out = new Map<string, Case[]>()
  const word = search.value.trim()
  for (const item of cases.value) {
    if (word && !`${item.place.label} ${item.doorTypes.join(' ')}`.includes(word)) continue
    out.set(item.place.label, [...(out.get(item.place.label) ?? []), item])
  }
  return out
})
const shown = computed(() => (picked.value === null ? [...groups.value] : [...groups.value].filter(([label]) => label === picked.value)))
const shownCases = computed(() => shown.value.flatMap(([, list]) => list))

// 대표 사진: AS가 아닌 마지막 사진 4장(시공 뒤 모습이 보통 마지막이다)
function preview(item: Case): string[] {
  const own = item.photos.filter((p) => !p.serviceId)
  return own.slice(-4).map((p) => photoPath(session.membership?.tenantId ?? '', item.consultId, p.id, true))
}

watch(shownCases, async (list) => {
  const missing = list.flatMap(preview).filter((p) => !thumbs.value.has(p)).slice(0, 200)
  if (missing.length === 0) return
  try {
    const signed = await signedUrls(missing)
    thumbs.value = new Map([...thumbs.value, ...signed])
  } catch {
    // 그림만 비워 둔다
  }
})

async function drawMap(): Promise<void> {
  if (!mapKey || cases.value.length === 0) return
  mapError.value = ''
  try {
    const maps = await loadMaps()
    await nextTick()
    if (mapEl.value === null) return
    const map = new maps.Map(mapEl.value, { center: new maps.LatLng(37.5665, 126.978), level: 8 })
    const bounds = new maps.LatLngBounds()
    let count = 0
    for (const [label, list] of groups.value) {
      const first = list[0]
      const point = first ? await locate(maps, first.place) : null
      if (!point) continue
      const position = new maps.LatLng(Number(point.lat), Number(point.lng))
      const marker = new maps.Marker({ map, position, title: `${label} (${list.length})` })
      maps.event.addListener(marker, 'click', () => (picked.value = label))
      bounds.extend(position)
      count++
    }
    if (count > 0) map.setBounds(bounds)
  } catch {
    mapError.value = UI.cases.mapFailed
  }
}

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    cases.value = await listCases()
    loading.value = false
    await drawMap()
  } catch (e) {
    error.value = errorText(e)
    loading.value = false
  }
}

async function download(list: Case[]): Promise<void> {
  if (progress.value) return
  const job = startDownload()
  if (!job) return
  error.value = ''
  progress.value = UI.cases.downloading(0, list.reduce((n, c) => n + c.photos.length, 0))
  try {
    await downloadCases(job.tenantId, list, (done, total) => (progress.value = UI.cases.downloading(done, total)), job)
  } catch (e) {
    if (!job.signal.aborted && (e as Error).name !== 'AbortError') error.value = downloadErrorText(e)
  } finally {
    progress.value = ''
  }
}

onMounted(load)
</script>

<template>
  <main class="quote-page">
    <h1 tabindex="-1">
      {{ UI.cases.heading }}
    </h1>
    <p class="hint">
      {{ UI.cases.intro }}
    </p>
    <p
      role="alert"
      class="alert"
    >
      {{ error }}
    </p>
    <button
      v-if="error && cases.length === 0"
      type="button"
      class="secondary"
      @click="load"
    >
      {{ UI.cases.retry }}
    </button>
    <p v-if="loading">
      {{ UI.cases.loading }}
    </p>
    <p v-else-if="cases.length === 0 && !error">
      {{ UI.cases.empty }}
    </p>
    <template v-else>
      <p
        v-if="!mapKey"
        class="hint"
      >
        {{ UI.cases.noMapKey }}
      </p>
      <p
        v-else-if="mapError"
        role="alert"
        class="alert"
      >
        {{ mapError }}
      </p>
      <div
        v-if="mapKey"
        ref="mapEl"
        class="map"
      />
      <div class="field search">
        <label for="case-search">{{ UI.cases.search }}</label>
        <input
          id="case-search"
          v-model="search"
          type="search"
          @input="picked = null"
        >
      </div>
      <button
        v-if="picked !== null"
        type="button"
        class="secondary"
        @click="picked = null"
      >
        {{ UI.cases.showAll }}
      </button>
      <button
        v-if="session.membership?.can.download && shownCases.length > 1"
        type="button"
        class="secondary"
        :disabled="progress !== ''"
        @click="download(shownCases)"
      >
        {{ UI.cases.downloadAll(shownCases.length) }}
      </button>
      <p role="status">
        {{ progress }}
      </p>
      <section
        v-for="[label, list] in shown"
        :key="label"
        class="block"
      >
        <h2>{{ label }} · {{ UI.cases.count(list.length) }}</h2>
        <article
          v-for="item in list"
          :key="item.consultId"
          class="case"
        >
          <p>
            {{ item.doneOn }} · {{ item.doorTypes.join(', ') || UI.cases.noDoorType }} ·
            <RouterLink :to="`/consults/${item.consultId}`">
              {{ UI.cases.openConsult(item.customerName) }}
            </RouterLink>
          </p>
          <ul class="thumbs">
            <li
              v-for="path in preview(item)"
              :key="path"
            >
              <img
                v-if="thumbs.get(path)"
                :src="thumbs.get(path)"
                :alt="`${label} ${UI.cases.photo}`"
                loading="lazy"
              >
            </li>
          </ul>
          <button
            v-if="session.membership?.can.download"
            type="button"
            class="secondary"
            :disabled="progress !== ''"
            @click="download([item])"
          >
            {{ UI.cases.download(item.photos.length) }}
          </button>
        </article>
      </section>
    </template>
  </main>
</template>

<style scoped>
.map {
  height: 360px;
  border: 1px solid var(--line);
  border-radius: 20px;
}

.search {
  margin-top: 16px;
}

.hint {
  color: var(--mut);
}

.case {
  margin-bottom: 16px;
}

.thumbs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 0 0 8px;
  padding: 0;
  list-style: none;
}

.thumbs img {
  width: 76px;
  height: 76px;
  border-radius: 12px;
  object-fit: cover;
}
</style>
