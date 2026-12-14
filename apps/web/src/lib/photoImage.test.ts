import { describe, expect, it, vi } from 'vitest'
import { fitWithin, prepareImage, UnsupportedImageError } from './photoImage'

describe('fitWithin', () => {
  it('긴 변을 맞추고 비율을 지킨다', () => {
    expect(fitWithin(4000, 3000, 2000)).toEqual({ width: 2000, height: 1500 })
    expect(fitWithin(3000, 4000, 400)).toEqual({ width: 300, height: 400 })
  })
  it('작은 그림은 키우지 않는다', () => expect(fitWithin(800, 600, 2000)).toEqual({ width: 800, height: 600 }))
  it('아주 긴 그림도 짧은 변이 1 이상', () => expect(fitWithin(10000, 1, 2000)).toEqual({ width: 2000, height: 1 }))
})

describe('prepareImage', () => {
  it('읽을 수 없는 파일은 UnsupportedImageError', async () => {
    vi.stubGlobal('createImageBitmap', vi.fn().mockRejectedValue(new Error('decode')))
    await expect(prepareImage(new Blob(['x']))).rejects.toBeInstanceOf(UnsupportedImageError)
    vi.unstubAllGlobals()
  })
})
