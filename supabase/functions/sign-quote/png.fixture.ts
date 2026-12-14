// 시험 전용 PNG 생성기. node:zlib은 이 파일만 쓴다(Edge 코드는 가져가지 않는다).
import { deflateSync } from 'node:zlib'

type Rgba = [number, number, number, number]

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 255] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function u32(n: number): Uint8Array {
  return new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255])
}

function concat(parts: ArrayLike<number>[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let pos = 0
  for (const p of parts) {
    out.set(p, pos)
    pos += p.length
  }
  return out
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const body = concat([Uint8Array.from(type, (ch) => ch.charCodeAt(0)), data])
  return concat([u32(data.length), body, u32(crc32(body))])
}

function toBase64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

// 8비트 RGBA(color type 6), 비인터레이스 PNG를 데이터 URL로 만든다. filter는 모든 줄에 같은 필터를 쓴다.
export function makePng(width: number, height: number, rgba: (x: number, y: number) => Rgba, filter: 0 | 1 | 2 = 0): string {
  const bpp = 4
  const stride = width * bpp
  const raw = new Uint8Array(height * (1 + stride))
  for (let y = 0; y < height; y++) {
    const row = y * (1 + stride)
    raw[row] = filter
    for (let x = 0; x < width; x++) {
      const cur = rgba(x, y)
      const left = x > 0 ? rgba(x - 1, y) : null
      const up = y > 0 ? rgba(x, y - 1) : null
      for (let c = 0; c < bpp; c++) {
        const pred = filter === 1 ? (left?.[c] ?? 0) : filter === 2 ? (up?.[c] ?? 0) : 0
        raw[row + 1 + x * bpp + c] = (cur[c] - pred + 256) & 255
      }
    }
  }
  const ihdr = concat([u32(width), u32(height), new Uint8Array([8, 6, 0, 0, 0])]) // 비트 깊이 8, RGBA, 압축·필터·인터레이스 없음
  const png = concat([
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array(0)),
  ])
  return 'data:image/png;base64,' + toBase64(png)
}
