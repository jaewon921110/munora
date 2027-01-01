// 서명 그림에 획이 있는지 본다. Deno(Edge)와 Node(시험) 모두에서 도는 웹 표준 API만 쓴다.
const PNG_HEAD = 'data:image/png;base64,'
const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]
const MAX_WIDTH = 1200
const MAX_HEIGHT = 600

// PNG Paeth 예측자(필터 4).
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

// PNG 필터(0~4)를 줄마다 되돌린다. 줄 머리 바이트가 필터 종류다. 알 수 없는 필터면 null.
function unfilter(data: Uint8Array, width: number, height: number, bpp: number): Uint8Array | null {
  const stride = width * bpp
  const out = new Uint8Array(height * stride)
  for (let y = 0; y < height; y++) {
    const type = data[y * (stride + 1)]
    if (type > 4) return null
    const src = y * (stride + 1) + 1
    const dst = y * stride
    for (let i = 0; i < stride; i++) {
      const x = data[src + i]
      const a = i >= bpp ? out[dst + i - bpp] : 0
      const b = y > 0 ? out[dst - stride + i] : 0
      const c = i >= bpp && y > 0 ? out[dst - stride + i - bpp] : 0
      const pred = type === 0 ? 0 : type === 1 ? a : type === 2 ? b : type === 3 ? (a + b) >> 1 : paeth(a, b, c)
      out[dst + i] = (x + pred) & 255
    }
  }
  return out
}

// 청크를 차례로 읽어 IHDR 값과 IDAT 본문을 모은다. 모양이 틀리면 null.
function readChunks(bytes: Uint8Array): { ihdr: DataView; idat: Uint8Array[] } | null {
  for (let i = 0; i < PNG_SIGNATURE.length; i++) if (bytes[i] !== PNG_SIGNATURE[i]) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let ihdr: DataView | null = null
  const idat: Uint8Array[] = []
  let pos = PNG_SIGNATURE.length
  while (pos + 8 <= bytes.length) {
    const len = view.getUint32(pos)
    const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8))
    const start = pos + 8
    if (start + len + 4 > bytes.length) return null
    if (type === 'IHDR') ihdr = new DataView(bytes.buffer, bytes.byteOffset + start, len)
    // 투명색 지정(tRNS)은 화면에서 안 보이는 색을 만든다. 서명 캔버스는 쓰지 않으므로 받지 않는다.
    if (type === 'tRNS') return null
    if (type === 'IDAT') idat.push(bytes.subarray(start, start + len))
    pos = start + len + 4
    if (type === 'IEND') break
  }
  return ihdr === null || idat.length === 0 ? null : { ihdr, idat }
}

// zlib 압축을 풀되 기대 크기를 넘으면 멈춘다(압축 폭탄 방지). 크기가 정확히 맞지 않으면 null.
async function inflateLimited(chunks: Uint8Array[], limit: number): Promise<Uint8Array | null> {
  const body = new Blob(chunks as BlobPart[]).stream().pipeThrough(new DecompressionStream('deflate'))
  const reader = body.getReader()
  const out = new Uint8Array(limit)
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (size + value.length > limit) {
      await reader.cancel()
      return null
    }
    out.set(value, size)
    size += value.length
  }
  return size === limit ? out : null
}

// 획이 있는 서명인지 본다. 8비트 RGB/RGBA, 비인터레이스, 1200x600 이하만 받는다. 어떤 실패든 거짓이다.
export async function hasInk(dataUrl: string): Promise<boolean> {
  try {
    if (!dataUrl.startsWith(PNG_HEAD)) return false
    const bytes = Uint8Array.from(atob(dataUrl.slice(PNG_HEAD.length)), (ch) => ch.charCodeAt(0))
    const chunks = readChunks(bytes)
    if (chunks === null) return false
    const { ihdr, idat } = chunks
    const width = ihdr.getUint32(0)
    const height = ihdr.getUint32(4)
    const depth = ihdr.getUint8(8)
    const colorType = ihdr.getUint8(9)
    const interlace = ihdr.getUint8(12)
    if (depth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) return false
    if (width < 1 || height < 1 || width > MAX_WIDTH || height > MAX_HEIGHT) return false
    const bpp = colorType === 6 ? 4 : 3
    const inflated = await inflateLimited(idat, height * (1 + width * bpp))
    if (inflated === null) return false
    const pixels = unfilter(inflated, width, height, bpp)
    if (pixels === null) return false
    // 화면에 보이는 색(흰 바탕에 얹은 값)이 첫 픽셀과 다르면 획이 있다. 완전히 투명한 픽셀의 색은 보이지 않는다.
    const shown = (i: number, ch: number) =>
      bpp === 3 ? pixels[i + ch] : Math.round((pixels[i + ch] * pixels[i + 3] + 255 * (255 - pixels[i + 3])) / 255)
    for (let i = bpp; i < pixels.length; i += bpp) {
      for (let ch = 0; ch < 3; ch++) if (shown(i, ch) !== shown(0, ch)) return true
    }
    return false
  } catch {
    return false
  }
}
