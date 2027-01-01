<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { exportSize, isSigned, toPoint, type Stroke } from '../../lib/signature'
import { UI } from '../../messages'

// 서명 패드. 획은 패드 크기에 대한 0~1 좌표로 보관하고, 크기가 바뀌면 같은 획을 다시 그린다(회전·창 크기 변경).
// 포인터는 한 번에 하나만 받는다. 펜·손가락 모두 같은 경로이고, 스크롤은 touch-action으로 막는다.
// 내보내기는 흰 바탕 캔버스(가로 600, 패드 비율의 높이)에 다시 그린 PNG라서 기기 해상도와 무관하다.
const props = defineProps<{ disabled: boolean; label?: string }>()
const emit = defineEmits<{ change: [signed: boolean] }>()

const SCREEN_LINE = 2.5
const OUT_LINE = 4
const MAX_DPR = 2

const canvas = ref<HTMLCanvasElement | null>(null)
// 화면 상태는 이 배열과 크기만 따른다. 구성요소가 다시 만들어지면 모두 비어서 시작한다.
let strokes: Stroke[] = []
let current: Stroke | null = null
let activeId: number | null = null
let cssW = 0
let cssH = 0
let dpr = 1
let observer: ResizeObserver | null = null
// 키보드 입력(WCAG 2.1.1): 화살표로 펜을 옮기고 스페이스·Enter로 펜을 대거나 뗀다. 만드는 것은 같은 획이다.
const KEY_STEP = 0.03
const KEY_MOVES: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
let pen = { x: 0.2, y: 0.5 }
let penDown = false
let focused = false
// 낭독기에 알리는 말(펜 상태, 남은 획 수)
const status = ref('')

// 획을 ctx에 그린다. 좌표가 0~1이라 w·h만 바꾸면 같은 모양이다.
function paint(ctx: CanvasRenderingContext2D, list: Stroke[], w: number, h: number, lineWidth: number): void {
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.lineWidth = lineWidth
  ctx.strokeStyle = '#101c2e'
  for (const s of list) {
    if (s.length === 0) continue
    ctx.beginPath()
    ctx.moveTo(s[0].x * w, s[0].y * h)
    // 점 하나짜리 획도 점으로 남긴다
    if (s.length === 1) ctx.lineTo(s[0].x * w + 0.5, s[0].y * h)
    for (const p of s.slice(1)) ctx.lineTo(p.x * w, p.y * h)
    ctx.stroke()
  }
}

function redraw(): void {
  const el = canvas.value
  const ctx = el?.getContext('2d')
  if (!el || !ctx) return
  ctx.setTransform(1, 0, 0, 1, 0, 0)
  ctx.clearRect(0, 0, el.width, el.height)
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  paint(ctx, strokes, cssW, cssH, SCREEN_LINE)
  // 키보드 펜 위치(화면에만 보이고 그림에는 담기지 않는다). 대고 있으면 채운 점이다.
  if (focused) {
    ctx.beginPath()
    ctx.arc(pen.x * cssW, pen.y * cssH, 5, 0, Math.PI * 2)
    ctx.fillStyle = '#101c2e'
    ctx.lineWidth = 1.5
    if (penDown) ctx.fill()
    else ctx.stroke()
  }
}

function onKey(e: KeyboardEvent): void {
  if (props.disabled || activeId !== null || e.ctrlKey || e.metaKey || e.altKey) return
  const move = KEY_MOVES[e.key]
  if (e.key === ' ' || e.key === 'Enter') {
    e.preventDefault()
    if (e.repeat) return
    penDown = !penDown
    if (penDown) strokes.push([{ ...pen }])
    status.value = penDown ? UI.quote.sign.penDown : UI.quote.sign.penUp
  } else if (move) {
    e.preventDefault()
    const clamp = (v: number) => Math.min(1, Math.max(0, v))
    pen = { x: clamp(pen.x + move[0] * KEY_STEP), y: clamp(pen.y + move[1] * KEY_STEP) }
    if (penDown) strokes[strokes.length - 1].push({ ...pen })
  } else {
    return
  }
  redraw()
  emitChange()
}

// 펜이 저절로 올라가는 때(초점 이탈, 잠금, 손가락 입력)도 알린다
function liftPen(): void {
  if (!penDown) return
  penDown = false
  status.value = UI.quote.sign.penUp
}

function onFocus(e: FocusEvent): void {
  // 손가락·마우스로 누른 초점에는 펜 표시를 띄우지 않는다
  focused = (e.target as HTMLElement).matches(':focus-visible')
  redraw()
}

function onBlur(): void {
  focused = false
  liftPen()
  redraw()
}

function emitChange(): void {
  emit('change', isSigned(strokes, cssW, cssH))
}

// 패드의 실제 크기에 맞춰 캔버스 해상도를 정하고 획을 다시 그린다. DPR은 최대 2까지만 쓴다.
function fit(): void {
  const el = canvas.value
  if (!el) return
  cssW = el.clientWidth
  cssH = el.clientHeight
  dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR)
  el.width = Math.round(cssW * dpr)
  el.height = Math.round(cssH * dpr)
  redraw()
  emitChange()
}

// 획을 끝낸다. 포인터를 놓거나, 취소되거나, 캡처를 잃거나, 패드가 잠기면 여기로 온다.
function finish(): void {
  if (activeId === null) return
  const el = canvas.value
  if (el?.hasPointerCapture(activeId)) el.releasePointerCapture(activeId)
  activeId = null
  current = null
  emitChange()
}

function onDown(e: PointerEvent): void {
  const el = canvas.value
  if (!el || props.disabled || activeId !== null || e.button !== 0) return
  const box = el.getBoundingClientRect()
  // 크기가 0이면 좌표를 나눌 수 없으므로 무시한다
  if (box.width === 0 || box.height === 0) return
  activeId = e.pointerId
  liftPen()
  focused = false
  el.setPointerCapture(e.pointerId)
  current = [toPoint(e.clientX, e.clientY, box)]
  strokes.push(current)
  redraw()
}

function onMove(e: PointerEvent): void {
  const el = canvas.value
  if (!el || e.pointerId !== activeId || current === null) return
  current.push(toPoint(e.clientX, e.clientY, el.getBoundingClientRect()))
  redraw()
}

function onUp(e: PointerEvent): void {
  if (e.pointerId === activeId) finish()
}

// 한 획 되돌리기. 그리는 중이거나 잠겨 있으면 하지 않는다.
function undo(): void {
  if (props.disabled || activeId !== null || strokes.length === 0) return
  penDown = false
  strokes.pop()
  status.value = UI.quote.sign.strokesLeft(strokes.length)
  redraw()
  emitChange()
}

function clear(): void {
  if (props.disabled || activeId !== null) return
  penDown = false
  strokes = []
  status.value = UI.quote.sign.strokesLeft(0)
  redraw()
  emitChange()
}

// 문서가 바뀌어 처음부터 다시 서명받을 때 쓴다. 잠겨 있어도 비운다.
function discard(): void {
  finish()
  penDown = false
  strokes = []
  status.value = UI.quote.sign.strokesLeft(0)
  redraw()
  emitChange()
}

// 내보내기: 흰 바탕, 짙은 남색 선. 가로 600, 높이는 패드 비율(exportSize)이라 화면에서 그린 모양이 찌그러지지 않는다.
function toPng(): string {
  const { w, h } = exportSize(cssW, cssH)
  const out = document.createElement('canvas')
  out.width = w
  out.height = h
  const ctx = out.getContext('2d')
  if (!ctx) return ''
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, w, h)
  paint(ctx, strokes, w, h, OUT_LINE)
  return out.toDataURL('image/png')
}

// 잠기면 그리던 획을 끝낸다. 잠긴 뒤에는 포인터를 받지 않는다.
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) {
      finish()
      liftPen()
    }
  },
)

onMounted(() => {
  observer = new ResizeObserver(() => fit())
  if (canvas.value) observer.observe(canvas.value)
})
onBeforeUnmount(() => observer?.disconnect())

defineExpose({ toPng, undo, clear, discard })
</script>

<template>
  <canvas
    ref="canvas"
    class="pad"
    role="application"
    tabindex="0"
    :aria-label="label ?? UI.quote.sign.pad"
    aria-describedby="signature-pad-keys"
    @keydown="onKey"
    @focus="onFocus"
    @blur="onBlur"
    @pointerdown="onDown"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
    @lostpointercapture="onUp"
  />
  <p
    id="signature-pad-keys"
    class="keys"
  >
    {{ UI.quote.sign.padKeys }}
  </p>
  <p
    class="said"
    aria-live="polite"
  >
    {{ status }}
  </p>
</template>

<style scoped>
/* 손가락으로 그릴 때 페이지가 스크롤되지 않도록 이 캔버스에만 touch-action을 건다 */
.pad {
  display: block;
  box-sizing: border-box;
  width: 100%;
  height: 200px;
  touch-action: none;
  user-select: none;
  background: var(--card);
  cursor: crosshair;
}

/* 키보드 안내는 낭독기에는 늘(aria-describedby), 눈에는 키보드 초점일 때만 보인다.
   자리는 늘 차지한다. 초점이 옮겨 갈 때 아래가 밀리면 누르려던 칸을 놓친다. */
.keys {
  visibility: hidden;
  margin: 4px 8px;
  font-size: 0.875rem;
}

.pad:focus-visible + .keys {
  visibility: visible;
}

/* 낭독기에만 들린다 */
.said {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  overflow: hidden;
  clip-path: inset(50%);
}

@media (min-width: 768px) {
  .pad {
    height: 220px;
  }
}
</style>
