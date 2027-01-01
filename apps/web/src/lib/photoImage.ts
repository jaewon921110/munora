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
  // 투명 배경(PNG 등)이 JPEG에서 검게 나오지 않도록 흰색으로 먼저 채운다.
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  ctx.drawImage(bitmap, 0, 0, width, height)
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.8 })
  return { blob, width, height }
}

export async function prepareImage(file: Blob): Promise<{ full: Blob; thumb: Blob; width: number; height: number }> {
  let bitmap: ImageBitmap
  // 디코드는 메모리 부족 따위로 한 번씩 실패한다. 한 번 더 해 본다.
  const decode = () => createImageBitmap(file, { imageOrientation: 'from-image' })
  try {
    // ponytail: 원본을 전체 해상도로 디코드한다. 4800만 화소급 사진은 저사양 폰에서 메모리가 모자라 실패하고 UnsupportedImageError로 보인다. 크기를 디코드 전에 알 수 없어 두 번째 경로는 만들지 않았다. 올릴 때는 createImageBitmap의 resizeWidth/resizeHeight 옵션으로 디코드 단계에서 줄인다.
    bitmap = await decode().catch(decode)
  } catch {
    // 파일을 못 읽는 것(일시적)과 못 푸는 형식은 다르다. 못 읽으면 그 오류가 그대로 나가 다시 시도할 수 있다.
    await file.slice(0, 1).arrayBuffer()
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
