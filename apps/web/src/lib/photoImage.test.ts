import { afterEach, describe, expect, it, vi } from 'vitest'
import { fitWithin, prepareImage, UnsupportedImageError } from './photoImage'

afterEach(() => vi.unstubAllGlobals())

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
  })
  it('투명 배경을 흰색으로 채운 뒤 그린다(원본 EXIF 없이 검은 배경 방지)', async () => {
    const log: string[] = []
    vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValue({ width: 4000, height: 3000, close: vi.fn() }))
    class FakeCanvas {
      constructor(
        public width: number,
        public height: number,
      ) {}
      getContext() {
        return {
          fillStyle: '',
          fillRect() {
            log.push(`fill:${this.fillStyle}`)
          },
          drawImage() {
            log.push('draw')
          },
        }
      }
      convertToBlob() {
        log.push('encode')
        return Promise.resolve(new Blob(['j']))
      }
    }
    vi.stubGlobal('OffscreenCanvas', FakeCanvas)
    await prepareImage(new Blob(['x']))
    // 원본 2000 한 번, 썸네일 400 한 번: 둘 다 채우기 → 그리기 → 내보내기 순서여야 한다.
    expect(log).toEqual(['fill:#ffffff', 'draw', 'encode', 'fill:#ffffff', 'draw', 'encode'])
  })
})
