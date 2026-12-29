// 압축하지 않는 ZIP. 사진(JPEG)은 더 줄지 않으므로 묶기만 한다. 이름은 UTF-8(한글 폴더).
const TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (const b of data) c = (TABLE[(c ^ b) & 0xff] ?? 0) ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

export interface ZipEntry {
  // '폴더/파일.jpg'
  name: string
  data: Uint8Array<ArrayBuffer>
}

function header(size: number, fields: [number, number, 2 | 4][]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size)
  const view = new DataView(out.buffer)
  for (const [at, value, bytes] of fields) {
    if (bytes === 2) view.setUint16(at, value, true)
    else view.setUint32(at, value, true)
  }
  return out
}

// shortcut: 4GB·65535개까지(ZIP64 없음). 사진 2천 장 안에서는 넉넉하다.
export function zip(entries: ZipEntry[]): Blob {
  const encoder = new TextEncoder()
  const parts: Uint8Array<ArrayBuffer>[] = []
  const central: Uint8Array<ArrayBuffer>[] = []
  let offset = 0
  for (const entry of entries) {
    const name = encoder.encode(entry.name)
    const crc = crc32(entry.data)
    const size = entry.data.length
    const local = header(30, [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [12, 0x21, 2], [14, crc, 4], [18, size, 4], [22, size, 4], [26, name.length, 2]])
    parts.push(local, name, entry.data)
    central.push(header(46, [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [14, 0x21, 2], [16, crc, 4], [20, size, 4], [24, size, 4], [28, name.length, 2], [42, offset, 4]]), name)
    offset += local.length + name.length + size
  }
  const centralSize = central.reduce((sum, p) => sum + p.length, 0)
  const end = header(22, [[0, 0x06054b50, 4], [8, entries.length, 2], [10, entries.length, 2], [12, centralSize, 4], [16, offset, 4]])
  return new Blob([...parts, ...central, end], { type: 'application/zip' })
}
