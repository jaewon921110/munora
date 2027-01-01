import { describe, expect, it } from 'vitest'
import { missingPhotos } from './backup-check.ts'

const DUMP = [
  'COPY "public"."consult_photos" ("tenant_id", "id", "consult_id", "day") FROM stdin;',
  't1\tp1\tc1\t2026-12-01',
  't1\tp2\tc1\t2026-12-01',
  '\\.',
  '',
].join('\n')

describe('missingPhotos', () => {
  it('행이 가리키는 파일 가운데 없는 것만 돌려준다', () => {
    const have = new Set(['t1/c1/p1.jpg', 't1/c1/p1.thumb.jpg', 't1/c1/p2.jpg'])
    expect(missingPhotos(DUMP, (p) => have.has(p))).toEqual(['t1/c1/p2.thumb.jpg'])
  })

  it('사진 표가 덤프에 없으면 던진다', () => {
    expect(() => missingPhotos('COPY "public"."consults" ("id") FROM stdin;\n\\.\n', () => true)).toThrow('consult_photos')
  })
})
