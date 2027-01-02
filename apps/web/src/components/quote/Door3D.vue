<script setup lang="ts">
import type { DoorInput, PriceList } from '@munora/pricing'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import { offline } from '../../lib/connection'
import { AUTO_HOLD_MS, choose, drives, leaves, press, slides, stageSize, type Side } from '../../lib/door3d'
import { doorCatalog as live, readDoorCatalog as read } from '../../lib/doorCatalog'
import { catalogFor, lookOf } from '../../lib/doorLook'
import type { DoorScene } from '../../lib/doorScene'
import { UI } from '../../messages'

// 3D 문 미리보기. 모양은 상품의 문 모양과 고른 옵션이 정하고, 열고 닫기·돌려 보기는 화면에서만 바뀐다.
// 열림 방향만 견적에 저장한다(page에 올린다).
const props = defineProps<{
  doors: DoorInput[]
  at: number
  customer: boolean
  locked: boolean
  // 자동문 상품의 id(가격표의 auto)
  autos: string[]
  // 견적이 고정한 가격표. 문 모양이 여기 있으면 그것으로 그린다
  priceList: PriceList | null
}>()
type Swing = NonNullable<DoorInput['swing']>
const emit = defineEmits<{ pick: [index: number]; side: [index: number, side: Side]; swing: [index: number, swing: Swing] }>()

// 모양 정보를 못 읽으면(끊김 등) 미리보기만 없고, 연결이 돌아오면 다시 읽는다
onMounted(read)
watch(offline, (down) => {
  if (!down && live.value === null) void read()
})
const catalog = computed(() => catalogFor(props.priceList, live.value))

const looks = computed(() => props.doors.map((d) => (catalog.value ? lookOf(catalog.value, d, null) : null)))
const shown = computed(() => choose(looks.value.map(Boolean), props.at, props.customer))
const door = computed(() => props.doors[shown.value.at])
const look = computed(() => looks.value[shown.value.at] ?? null)
const side = computed<Side>(() => door.value?.openSide ?? 'left')
const open = ref(false)
const auto = computed(() => look.value !== null && drives(look.value.template, props.autos.includes(door.value?.productId ?? '')))
let closer: ReturnType<typeof setTimeout> | undefined
function toggle(): void {
  clearTimeout(closer)
  const next = press(open.value, auto.value)
  open.value = next.open
  if (next.closeAfter !== null) closer = setTimeout(() => (open.value = false), next.closeAfter)
}
const swinging = computed(() => look.value !== null && !slides(look.value.template))
// 비대칭 양개의 작은문은 큰 문과 따로 연다
const small = ref(false)
// 180° 문은 누른 쪽으로 연다. 90° 문은 견적에 고른 방향이다
const picked = ref<'house' | 'hall'>('house')
const toward = computed(() => (door.value?.swing === 'both' ? picked.value : (door.value?.swing ?? 'house')))
// 180° 문의 작은문은 열 때의 방향에 남는다(큰 문의 방향을 바꿔도 따라가지 않는다)
const smallPicked = ref<'house' | 'hall'>('house')
const smallToward = computed(() => (door.value?.swing === 'both' ? smallPicked.value : toward.value))
function toggleSmall(): void {
  small.value = !small.value
  if (small.value) smallPicked.value = toward.value
}
function openToward(way: 'house' | 'hall'): void {
  open.value = !(open.value && picked.value === way)
  picked.value = way
}
// 다른 문을 보면 닫힌 모습에서 시작한다
watch([() => shown.value.at, auto], () => {
  clearTimeout(closer)
  open.value = false
  small.value = false
  picked.value = 'house'
})
onBeforeUnmount(() => clearTimeout(closer))
const size = computed(() => stageSize(look.value?.template ?? 'triple', door.value?.context.widthMm ?? 0, door.value?.context.heightMm ?? 0))
const list = computed(() => (look.value ? leaves(look.value.template, side.value, open.value, size.value.w, small.value, toward.value === 'hall', smallToward.value === 'hall') : []))
const sideName = (s: Side) => (s === 'left' ? UI.quote.preview.left : UI.quote.preview.right)

// 끌거나 화살표 키로 돌려 본다
const yaw = ref(-18)
const turn = (by: number) => (yaw.value = Math.max(-50, Math.min(50, yaw.value + by)))
let lastX: number | null = null
// 끌지 않고 누른 자리. 스위치를 눌렀는지 볼 때 쓴다
let tap: { x: number; y: number } | null = null
function down(e: PointerEvent): void {
  lastX = e.clientX
  tap = { x: e.clientX, y: e.clientY }
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
}
function move(e: PointerEvent): void {
  if (lastX === null) return
  turn((e.clientX - lastX) * 0.4)
  lastX = e.clientX
}
function up(e: PointerEvent): void {
  lastX = null
  const start = tap
  tap = null
  const spot = canvas.value?.dataset.switch
  if (e.type !== 'pointerup' || !start || !spot || !canvas.value || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) return
  const [x, y] = spot.split(',').map(Number)
  const box = canvas.value.getBoundingClientRect()
  // 그림 속 스위치는 작아서 둘레 24px까지 누른 것으로 본다
  if (Math.hypot(e.clientX - box.left - x, e.clientY - box.top - y) <= 24) toggle()
}

// 크게 보기. 문 그림과 단추를 창 안으로 옮긴다(canvas를 다시 만들지 않아 보던 모습이 이어진다)
const big = ref(false)
const dialog = ref<HTMLDialogElement | null>(null)
const bigBody = ref<HTMLDivElement | null>(null)
const enlargeButton = ref<HTMLButtonElement | null>(null)
// 그림이 창으로 옮겨 가면 원래 자리가 비어 화면이 당겨 올라간다. 닫을 때 보던 자리로 돌린다
let scrollAt = 0
async function enlarge(): Promise<void> {
  scrollAt = window.scrollY
  big.value = true
  await nextTick()
  dialog.value?.showModal()
}

async function shrink(): Promise<void> {
  big.value = false
  await nextTick()
  window.scrollTo({ top: scrollAt, behavior: 'instant' })
  enlargeButton.value?.focus({ preventScroll: true })
}

// 그리는 코드(three.js)는 미리보기가 처음 보일 때 받는다. WebGL을 못 쓰면 안내만 보인다
const canvas = ref<HTMLCanvasElement | null>(null)
const failed = ref(false)
let scene: DoorScene | null = null
const resized = new ResizeObserver(() => draw(false))

function draw(animate: boolean): void {
  if (!scene || !look.value) return
  const view = { look: look.value, side: side.value, open: open.value, small: small.value, hall: toward.value === 'hall', smallHall: smallToward.value === 'hall', auto: auto.value, w: size.value.w, h: size.value.h, yaw: yaw.value }
  scene.show(view, animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches)
}

function stop(): void {
  resized.disconnect()
  scene?.dispose()
  scene = null
}

watch(
  canvas,
  async (el) => {
    stop()
    if (!el) return
    try {
      const { createScene } = await import('../../lib/doorScene')
      if (canvas.value !== el) return
      scene = createScene(el)
      resized.observe(el)
      draw(false)
    } catch {
      failed.value = true
    }
  },
  { flush: 'post' },
)
const titleId = useId()
watch([look, side, open, small, toward, smallToward, auto, size, yaw], () => draw(true), { flush: 'post' })
onBeforeUnmount(stop)
</script>

<template>
  <!-- 루트를 여럿 둔다: 문 그림(sticky)이 견적 화면 끝까지 따라오려면 main의 바로 아래에 있어야 한다 -->
  <template v-if="catalog && door">
    <!-- 그림 없는 문 하나뿐이면 제목 없이 안내 한 줄만 둔다. 문 고르기 단추가 있으면 제목을 둔다 -->
    <h2
      v-if="look || shown.list.length > 1"
      :id="titleId"
    >
      {{ UI.quote.preview.title }}
    </h2>
    <div
      v-if="shown.list.length > 1"
      class="row"
      role="group"
      :aria-labelledby="titleId"
    >
      <button
        v-for="i in shown.list"
        :key="i"
        type="button"
        class="secondary inline pick"
        :aria-pressed="i === shown.at ? 'true' : 'false'"
        @click="emit('pick', i)"
      >
        {{ UI.quote.headTitle(i + 1, doors[i].label) }}
      </button>
    </div>
    <p
      v-if="!look"
      class="hint"
    >
      {{ UI.quote.preview.noShape }}
    </p>
    <template v-else>
      <Teleport
        :to="bigBody"
        :disabled="!big"
      >
        <div class="viewer">
          <div
            class="door-stage"
            :tabindex="failed ? undefined : 0"
            role="group"
            :aria-label="failed ? UI.quote.preview.noWebgl : UI.quote.preview.aria(UI.pricing.templateNames[look.template], sideName(side), open || (small && look.template === 'swing_unequal'))"
            :data-leaf-x="list.map((l) => Math.round(l.x)).join(',')"
            :data-leaf-rot="list.map((l) => l.rotate).join(',')"
            @pointerdown="down"
            @pointermove="move"
            @pointerup="up"
            @pointercancel="up"
            @keydown.left.prevent="turn(-10)"
            @keydown.right.prevent="turn(10)"
          >
            <p
              v-if="failed"
              class="hint"
            >
              {{ UI.quote.preview.noWebgl }}
            </p>
            <template v-else>
              <canvas
                ref="canvas"
                aria-hidden="true"
              />
              <button
                v-if="!big"
                ref="enlargeButton"
                type="button"
                class="enlarge"
                @pointerdown.stop
                @click="enlarge"
              >
                {{ UI.quote.preview.enlarge }}
              </button>
            </template>
          </div>

          <div class="controls">
            <div class="acts">
              <template v-if="swinging && door.swing === 'both'">
                <button
                  v-for="way in ['hall', 'house'] as const"
                  :key="way"
                  type="button"
                  class="act"
                  @click="openToward(way)"
                >
                  {{ open && picked === way ? UI.quote.preview.close : UI.quote.preview.openToward[way] }}
                </button>
              </template>
              <button
                v-else
                type="button"
                class="act"
                @click="toggle"
              >
                {{ open && !auto ? UI.quote.preview.close : UI.quote.preview.open }}
              </button>
              <button
                v-if="look.template === 'swing_unequal'"
                type="button"
                class="act"
                @click="toggleSmall"
              >
                {{ small ? UI.quote.preview.closeSmall : UI.quote.preview.openSmall }}
              </button>
            </div>
            <div
              class="seg"
              role="group"
              :aria-label="UI.quote.preview.sideLabel"
            >
              <span aria-hidden="true">{{ UI.quote.preview.sideLabel }}</span>
              <button
                v-for="s in ['left', 'right'] as const"
                :key="s"
                type="button"
                :aria-pressed="door.openSide === s ? 'true' : 'false'"
                :disabled="locked"
                @click="emit('side', shown.at, s)"
              >
                {{ sideName(s) }}
              </button>
            </div>
            <!-- 문 모양이 고정되지 않은 견적은 나중에 미닫이로 바뀔 수 있어 방식을 저장하지 않는다 -->
            <div
              v-if="swinging && priceList?.looks"
              class="seg"
              role="group"
              :aria-label="UI.quote.preview.swingLabel"
            >
              <span aria-hidden="true">{{ UI.quote.preview.swingLabel }}</span>
              <button
                v-for="s in ['hall', 'house', 'both'] as const"
                :key="s"
                type="button"
                :aria-pressed="door.swing === s ? 'true' : 'false'"
                :disabled="locked"
                @click="emit('swing', shown.at, s)"
              >
                {{ UI.quote.preview.swing[s] }}
              </button>
            </div>
          </div>
        </div>
      </Teleport>
      <dialog
        ref="dialog"
        class="big-view"
        :aria-label="UI.quote.preview.title"
        @close="shrink"
      >
        <div class="big-head">
          <h2>{{ UI.quote.preview.title }}</h2>
          <button
            type="button"
            class="secondary inline"
            @click="dialog?.close()"
          >
            {{ UI.quote.sheetClose }}
          </button>
        </div>
        <div
          ref="bigBody"
          class="big-body"
        />
      </dialog>
      <p class="hint">
        {{ UI.quote.preview.note }}
        {{ auto ? UI.quote.preview.autoNote(AUTO_HOLD_MS / 1000) : '' }}
        {{ look.switch && !swinging ? UI.quote.preview.switchNote : '' }}
      </p>
    </template>
  </template>
</template>

<style scoped>
.row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: center;
  margin-top: 8px;
}

.pick[aria-pressed='true'] {
  color: #fff;
  background: var(--main);
}

.hint {
  margin-bottom: 24px;
  color: var(--mut);
  font-size: 13px;
  text-align: center;
}

.viewer {
  display: contents;
}

.door-stage {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 230px;
  overflow: hidden;
  border: 1px solid var(--line);
  border-radius: 20px;
  background: #f3ece2;
  cursor: grab;
  touch-action: pan-y;
  user-select: none;
}

/* 아래에서 옵션을 고르는 동안에도 문이 보이게 머리줄 아래에 붙인다. 낮은 화면에서는 화면을 다 가리므로 붙이지 않는다 */
@media (min-height: 600px) {
  .door-stage {
    position: sticky;
    top: var(--topbar-h, 0px);
    z-index: 6;
  }
}

canvas {
  display: block;
  width: 100%;
  height: 100%;
}

/* 태블릿은 문을 더 크게 */
@media (min-width: 768px) and (min-height: 700px) {
  .door-stage {
    height: 340px;
  }
}

.enlarge {
  position: absolute;
  top: 8px;
  right: 8px;
  width: auto;
  min-height: 44px;
  padding: 0 12px;
  border: 1px solid var(--edge);
  border-radius: 999px;
  color: var(--ink);
  background: var(--card);
  font-size: 13px;
}

.controls {
  display: grid;
  gap: 8px;
  width: 100%;
  max-width: 480px;
  margin: 8px auto 0;
}

.acts {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  gap: 8px;
}

.controls button {
  min-height: 44px;
  margin: 0;
  padding: 4px 6px;
  border: 1px solid var(--edge);
  border-radius: 12px;
  color: var(--ink);
  background: var(--card);
  font-size: 14px;
  word-break: keep-all;
}

.controls .act {
  border-color: var(--main);
  color: #fff;
  background: var(--main);
  font-weight: 700;
}

.seg {
  display: grid;
  grid-template-columns: 5.5em;
  grid-auto-flow: column;
  grid-auto-columns: 1fr;
  align-items: center;
  gap: 6px;
}

.seg span {
  color: var(--mut);
  font-size: 13px;
  word-break: keep-all;
}

.controls .seg button[aria-pressed='true'] {
  border-color: var(--main);
  color: #fff;
  background: var(--main);
}

.controls button:disabled {
  opacity: 0.5;
}

.big-view {
  box-sizing: border-box;
  width: 100%;
  max-width: 100%;
  height: 100%;
  max-height: 100%;
  margin: 0;
  padding: max(12px, env(safe-area-inset-top)) 12px max(12px, env(safe-area-inset-bottom));
  border: 0;
  color: var(--ink);
  background: var(--card);
}

.big-view[open] {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.big-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.big-head h2 {
  margin: 0;
  white-space: nowrap;
}

.big-head button {
  flex: none;
  width: auto;
}

.big-body {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-height: 0;
}

.big-body .door-stage {
  position: relative;
  top: 0;
  flex: 1;
  height: auto;
  min-height: 0;
}
</style>

<style>
/* 초점을 옮길 때 붙어 있는 문 그림 밑에 가려지지 않게 한다(WCAG 2.4.11) */
@media (min-height: 600px) {
  .quote-page:has(.door-stage) .quote-body :is(input, select, textarea, button) {
    scroll-margin-top: calc(var(--topbar-h, 0px) + 240px);
  }
}
</style>
