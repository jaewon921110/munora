<script setup lang="ts">
import { computed, useId } from 'vue'
import type { Look } from '../../lib/doorLook'
import { BAR_RATIO, FRAME_RATIO, KNOB_RADIUS, doorPaint } from '../../lib/doorPaint'
import type { Point } from '../../lib/perspective'

// 문 그림. 그리는 것은 doorPaint가 정하고, 여기서는 값을 SVG로 옮기기만 한다.
const props = defineProps<{
  look: Look
  open: number
  handleAt: Point
}>()

const paint = computed(() => doorPaint(props.look, props.open, props.handleAt))
const maskId = useId()
const frameWidth = computed(() => paint.value.w * FRAME_RATIO)
const barWidth = computed(() => paint.value.w * BAR_RATIO)
// 손잡이는 밝은 금속색에 어두운 테를 둘러, 흰 틀과 검은 틀 위에서 모두 보이게 한다
const handleEdge = computed(() => paint.value.w * 0.006)

const points = (ps: Point[]): string => ps.map((p) => p.join(',')).join(' ')
</script>

<template>
  <svg
    :viewBox="`0 0 ${paint.w} ${paint.h}`"
    :width="paint.w"
    :height="paint.h"
    overflow="visible"
    aria-hidden="true"
  >
    <template v-if="paint.dark">
      <defs>
        <mask
          :id="maskId"
          maskUnits="userSpaceOnUse"
          x="0"
          y="0"
          :width="paint.w"
          :height="paint.h"
        >
          <rect
            x="0"
            y="0"
            :width="paint.w"
            :height="paint.h"
            fill="#fff"
          />
          <polygon
            v-for="(leaf, i) in paint.leaves"
            :key="i"
            :points="points(leaf.outline)"
            fill="#000"
          />
        </mask>
      </defs>
      <rect
        data-dark
        x="0"
        y="0"
        :width="paint.w"
        :height="paint.h"
        fill="#000"
        opacity=".78"
        :mask="`url(#${maskId})`"
      />
    </template>

    <g
      v-for="(leaf, i) in paint.leaves"
      :key="i"
    >
      <polygon
        data-leaf
        :points="points(leaf.outline)"
        :fill="leaf.glass"
        :fill-opacity="leaf.glassOpacity"
      />
      <line
        v-for="(bar, j) in leaf.bars"
        :key="j"
        :x1="bar[0][0]"
        :y1="bar[0][1]"
        :x2="bar[1][0]"
        :y2="bar[1][1]"
        :stroke="leaf.frame"
        :stroke-width="barWidth"
      />
      <polygon
        :points="points(leaf.outline)"
        fill="none"
        :stroke="leaf.frame"
        :stroke-width="frameWidth"
        stroke-linejoin="miter"
      />
    </g>

    <circle
      v-if="paint.handle.kind === 'knob'"
      data-handle="knob"
      :cx="paint.handle.points[0][0]"
      :cy="paint.handle.points[0][1]"
      :r="KNOB_RADIUS"
      fill="#d9dde3"
      stroke="#2b2f36"
      :stroke-width="handleEdge"
    />
    <polygon
      v-else
      :data-handle="paint.handle.kind"
      :points="points(paint.handle.points)"
      fill="#d9dde3"
      stroke="#2b2f36"
      :stroke-width="handleEdge"
    />
  </svg>
</template>

<style scoped>
svg {
  display: block;
}
</style>
