// 현장 사진을 업로드 전에 줄인다. 캔버스로 다시 그려 내보내야 EXIF(위치 정보)가 빠진다.
// 원본 바이트는 어떤 경우에도 반환하지 않는다.

export class UnsupportedImageError extends Error {
  constructor() {
    super('지원하지 않는 사진 형식입니다.')
    this.name = 'UnsupportedImageError'
  }
}

// 긴 변이 maxEdge를 넘을 때만 줄인다. 짧은 변은 1 아래로 내리지 않는다.
export function fitWithin(width: number, height: number, maxEdge: number): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

const FULL_EDGE = 2000
const THUMB_EDGE = 400

async function encode(bitmap: ImageBitmap, edge: number): Promise<{ blob: Blob; width: number; height: number }> {
  const { width, height } = fitWithin(bitmap.width, bitmap.height, edge)
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new UnsupportedImageError()
  ctx.drawImage(bitmap, 0, 0, width, height)
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })
  return { blob, width, height }
}

export async function prepareImage(file: Blob): Promise<{ full: Blob; thumb: Blob; width: number; height: number }> {
  let bitmap: ImageBitmap
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  } catch {
    throw new UnsupportedImageError()
  }
  try {
    const full = await encode(bitmap, FULL_EDGE)
    const thumb = await encode(bitmap, THUMB_EDGE)
    return { full: full.blob, thumb: thumb.blob, width: full.width, height: full.height }
  } finally {
    bitmap.close()
  }
}
