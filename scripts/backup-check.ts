// data.sql의 사진 행이 가리키는 파일 가운데 내려받지 못한 것을 찾는다.
// 덤프와 사진 복사는 시점이 달라, 그 사이에 지운 사진은 행만 남고 파일이 빠질 수 있다.
export function missingPhotos(dump: string, has: (path: string) => boolean): string[] {
  const block = /^COPY "?public"?\."?consult_photos"? \(([^)]*)\) FROM stdin;\r?\n([\s\S]*?)^\\\./m.exec(dump)
  if (block === null) throw new Error('data.sql에 consult_photos가 없습니다. 이 백업은 쓰지 마세요.')
  const cols = block[1].split(',').map((c) => c.trim().replaceAll('"', ''))
  const at = ['tenant_id', 'consult_id', 'id'].map((name) => cols.indexOf(name))
  if (at.includes(-1)) throw new Error('consult_photos의 열 이름이 달라 사진을 확인할 수 없습니다.')
  return block[2]
    .split(/\r?\n/)
    .filter((line) => line !== '')
    .flatMap((line) => {
      const values = line.split('\t')
      const base = at.map((i) => values[i]).join('/')
      return [`${base}.jpg`, `${base}.thumb.jpg`]
    })
    .filter((path) => !has(path))
}
