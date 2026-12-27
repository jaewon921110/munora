import { describe, expect, it, vi } from 'vitest'
import { drawDoor, type ImageDoor } from './compositeImage'

const DOOR: ImageDoor = {
  corners: [[0.25, 0.1], [0.75, 0.2], [0.75, 0.8], [0.25, 0.9]],
  look: { template: 'swing', frame: '#111111', glass: 'clear', bars: 'none', handle: 'bar' },
  open: 0,
  handleAt: [0.5, 0.5],
}

function draw(door: ImageDoor) {
  const ctx = { beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), closePath: vi.fn(), fill: vi.fn(), stroke: vi.fn() }
  drawDoor(ctx as unknown as CanvasRenderingContext2D, door, 1000, 2000)
  return ctx
}

const near = (calls: unknown[][], x: number, y: number) => calls.some(([a, b]) => Math.abs(Number(a) - x) < 1 && Math.abs(Number(b) - y) < 1)

describe('drawDoor', () => {
  it('문의 네 꼭짓점이 사진의 모서리에 놓인다', () => {
    const ctx = draw(DOOR)
    const calls = [...ctx.moveTo.mock.calls, ...ctx.lineTo.mock.calls]
    for (const [x, y] of DOOR.corners) expect(near(calls, x * 1000, y * 2000)).toBe(true)
  })

  it('닫힌 문은 어두운 틈을 칠하지 않고, 열린 문은 칠한다', () => {
    expect(draw(DOOR).fill).not.toHaveBeenCalledWith('evenodd')
    expect(draw({ ...DOOR, open: 1 }).fill).toHaveBeenCalledWith('evenodd')
  })
})
