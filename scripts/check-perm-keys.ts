// 권한 키 순서 검사: TS PERMISSION_KEYS와 마이그레이션의 perm-keys 구간이 같은지 확인한다.
// 구간을 못 찾거나 키가 하나도 안 잡히면 실패한다(잘못된 파싱이 조용히 통과하지 않도록).
import { readdirSync, readFileSync } from 'node:fs'
import { PERMISSION_KEYS } from '../packages/schema/src/permissions'

const MIGRATIONS = new URL('../supabase/migrations/', import.meta.url)
const BEGIN = '-- perm-keys:begin'
const END = '-- perm-keys:end'

function sqlKeys(): string[] {
  // 키를 다시 정의한 마이그레이션 가운데 마지막 것이 지금 값이다
  const text = readdirSync(MIGRATIONS).sort().map((name) => readFileSync(new URL(name, MIGRATIONS), 'utf8'))
    .filter((sql) => sql.includes(BEGIN)).at(-1) ?? ''
  const start = text.indexOf(BEGIN)
  const end = text.indexOf(END)
  if (start < 0 || end < 0 || end < start) {
    throw new Error(`perm-keys 구간을 찾을 수 없다: ${BEGIN} ... ${END}`)
  }
  const region = text.slice(start + BEGIN.length, end)
  const keys = [...region.matchAll(/'([a-z_]+)'/g)].map((match) => match[1])
  if (keys.length === 0) {
    throw new Error('perm-keys 구간에서 키를 하나도 읽지 못했다')
  }
  return keys
}

function main(): void {
  const sql = sqlKeys()
  const ts: string[] = [...PERMISSION_KEYS]
  const same = sql.length === ts.length && sql.every((key, index) => key === ts[index])
  if (!same) {
    console.error('권한 키 불일치 (마이그레이션 순서 기준):')
    console.error(`  SQL: ${sql.join(', ')}`)
    console.error(`  TS : ${ts.join(', ')}`)
    process.exitCode = 1
    return
  }
  console.log(`권한 키 ${ts.length}개: TS와 마이그레이션 순서가 같다`)
}

try {
  main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
