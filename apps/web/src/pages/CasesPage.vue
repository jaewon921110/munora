<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'
import { coverOf, downloadCases, listCases, spread, type Case } from '../lib/cases'
import { loadMaps, locate, mapKey, type Point } from '../lib/kakaoMap'
import { photoPath, signedUrls } from '../lib/photos'
import { downloadErrorText, useCaseDownload } from '../lib/useCaseDownload'
import { dotDate } from '../lib/format'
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
const VIEWS = ['list', 'map'] as const
const view = ref<(typeof VIEWS)[number]>('list')
const startDownload = useCaseDownload()

const groups = computed(() => {
  const out = new Map<string, Case[]>()
  // 찾기는 목록 보기에서만 쓴다. 지도에는 모든 곳의 핀을 놓는다.
  const word = view.value === 'list' ? search.value.trim() : ''
  for (const item of cases.value) {
    if (word && !`${item.place.label} ${item.doorTypes.join(' ')}`.includes(word)) continue
    out.set(item.place.label, [...(out.get(item.place.label) ?? []), item])
  }
  return out
})
// 지도 보기에서는 누른 핀의 사례만 지도 아래에 보인다
const shown = computed(() => (view.value === 'list' ? [...groups.value] : [...groups.value].filter(([label]) => label === picked.value)))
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

// 그리는 도중 다시 열거나 목록으로 가면 앞선 그리기는 그만둔다
let drawing = 0
async function drawMap(): Promise<void> {
  if (!mapKey || cases.value.length === 0) return
  mapError.value = ''
  const mine = ++drawing
  const stale = () => mine !== drawing || mapEl.value === null
  try {
    const maps = await loadMaps()
    await nextTick()
    if (stale() || mapEl.value === null) return
    const map = new maps.Map(mapEl.value, { center: new maps.LatLng(37.5665, 126.978), level: 8 })
    const bounds = new maps.LatLngBounds()
    const pins: { list: Case[]; point: Point; position: object; title: string; pick: () => void; marker: { setMap(map: object | null): void } }[] = []
    for (const [label, list] of groups.value) {
      const first = list[0]
      const point = first ? await locate(maps, first.place) : null
      if (stale()) return
      if (!point) continue
      // 주소를 찾는 대로 기본 핀부터 놓는다. 겹침과 사진은 뒤에 고친다
      const position = new maps.LatLng(Number(point.lat), Number(point.lng))
      const title = `${label} (${list.length})`
      const pick = () => (picked.value = label)
      const marker = new maps.Marker({ map, position, title })
      maps.event.addListener(marker, 'click', pick)
      bounds.extend(position)
      pins.push({ list, point, position, title, pick, marker })
    }
    if (pins.length > 0) map.setBounds(bounds)
    // 지도는 처음 크기로 자리를 잡는다. 사진이 들어오거나 빠져 핀 크기가 달라져도 밀리지 않게 크기가 고정된 칸에 담는다
    const overlay = (position: object, button: HTMLElement) => {
      const content = document.createElement('div')
      content.className = 'pin-box'
      content.append(button)
      return new maps.CustomOverlay({ map, position, content, yAnchor: 1, clickable: true })
    }
    // 기본 핀은 좌표에서 비킬 수 없어, 같은 자리의 핀은 사진 없는 작은 핀으로 바꿔 나란히 놓는다
    const shifts = spread(pins.map(({ point }) => `${point.lat},${point.lng}`), 68)
    const shifted = pins.map(({ list, position, title, pick, marker }, i) => {
      const shift = shifts[i] ?? 0
      if (shift === 0) return null
      marker.setMap(null)
      const button = photoPin(title, list.length, shift, pick)
      overlay(position, button)
      return button
    })
    const paths = pins.map(({ list }) => {
      const cover = coverOf(list)
      return cover ? photoPath(session.membership?.tenantId ?? '', cover.consultId, cover.photoId, true) : ''
    })
    const urls = await signedUrls(paths.filter(Boolean)).catch(() => new Map<string, string>())
    if (stale()) return
    pins.forEach(({ list, position, title, pick, marker }, i) => {
      const url = urls.get(paths[i] ?? '')
      if (!url) return
      // 비켜 놓은 핀은 있던 단추에 사진만 넣는다(초점이 사라지지 않게)
      const own = shifted[i]
      if (own) return showPhoto(own, url)
      marker.setMap(null)
      const button = photoPin(title, list.length, 0, pick)
      const placed = overlay(position, button)
      showPhoto(button, url, () => {
        placed.setMap(null)
        marker.setMap(map)
      })
    })
  } catch {
    if (mine === drawing) mapError.value = UI.cases.mapFailed
  }
}

// 지도에 올리는 사진 핀. 지도 SDK에 요소로 넘기므로 템플릿 대신 직접 만든다. 사진은 지도 회사로 보내지 않는다.
function photoPin(title: string, count: number, shift: number, pick: () => void): HTMLElement {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'photo-pin bare'
  button.title = title
  button.setAttribute('aria-label', title)
  button.style.transform = `translate(${shift}px, -8px)`
  button.addEventListener('click', pick)
  const badge = document.createElement('span')
  badge.textContent = String(count)
  button.append(badge)
  return button
}

// 핀에 사진을 넣는다. 못 불러오면 사진 없는 핀으로 돌아간다
function showPhoto(button: HTMLElement, url: string, broken?: () => void): void {
  const img = document.createElement('img')
  img.alt = ''
  img.addEventListener('error', () => {
    img.remove()
    button.classList.add('bare')
    broken?.()
  }, { once: true })
  img.src = url
  button.classList.remove('bare')
  button.prepend(img)
}

// 지도는 보이는 칸에 그려야 크기가 맞으므로 지도 보기를 열 때마다 새로 그린다
async function show(next: (typeof VIEWS)[number]): Promise<void> {
  if (view.value === next) return
  view.value = next
  picked.value = null
  if (next === 'map') {
    await nextTick()
    await drawMap()
  }
}

async function load(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    cases.value = await listCases()
    loading.value = false
    if (view.value === 'map') {
      await nextTick()
      await drawMap()
    }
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
      <div class="segmented views">
        <button
          v-for="v in VIEWS"
          :key="v"
          type="button"
          :aria-pressed="view === v"
          @click="show(v)"
        >
          {{ UI.cases.views[v] }}
        </button>
      </div>
      <div
        v-if="view === 'list'"
        class="field search"
      >
        <label for="case-search">{{ UI.cases.search }}</label>
        <input
          id="case-search"
          v-model="search"
          type="search"
        >
      </div>
      <template v-else>
        <p
          v-if="!mapKey"
          class="hint"
        >
          {{ UI.cases.noMapKey }}
        </p>
        <template v-else>
          <p
            v-if="mapError"
            role="alert"
            class="alert"
          >
            {{ mapError }}
          </p>
          <div
            ref="mapEl"
            class="map"
          />
          <p
            v-if="picked === null"
            class="hint"
          >
            {{ UI.cases.pickPin }}
          </p>
        </template>
      </template>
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
      <p v-if="view === 'list' && shown.length === 0">
        {{ UI.cases.noMatch }}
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
            {{ dotDate(item.doneOn) }} · {{ item.doorTypes.join(', ') || UI.cases.noDoorType }} ·
            <RouterLink
              class="sub-link"
              :to="`/consults/${item.consultId}`"
            >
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
  margin-bottom: 12px;
  border: 1px solid var(--line);
  border-radius: 20px;
}

/* 사진 핀은 스크립트가 만들어 지도 안에 넣으므로 :deep으로 겨눈다 */
.map :deep(.pin-box) {
  display: flex;
  align-items: flex-end;
  justify-content: center;
  width: 60px;
  height: 60px;
  pointer-events: none;
}

.map :deep(.photo-pin) {
  pointer-events: auto;
  position: relative;
  display: block;
  width: 60px;
  height: 60px;
  min-height: 0;
  margin: 0;
  padding: 0;
  border: 3px solid var(--card);
  border-radius: 14px;
  background: var(--card);
  box-shadow: 0 2px 8px rgb(0 0 0 / 35%);
}

.map :deep(.photo-pin)::after {
  content: '';
  position: absolute;
  top: calc(100% + 3px);
  left: 50%;
  margin-left: -7px;
  border: 7px solid transparent;
  border-top-color: var(--card);
}

.map :deep(.photo-pin.bare) {
  width: 44px;
  height: 44px;
  border-radius: 22px;
  background: var(--main);
}

.map :deep(.photo-pin img) {
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 11px;
  object-fit: cover;
}

.map :deep(.photo-pin span) {
  position: absolute;
  top: -10px;
  right: -10px;
  min-width: 22px;
  height: 22px;
  border-radius: 11px;
  background: var(--main);
  color: #fff;
  font-size: 13px;
  line-height: 22px;
  text-align: center;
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
