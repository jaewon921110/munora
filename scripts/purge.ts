// 보존 기간이 지난 상담과 남은 사진 파일을 지운다. 절차는 docs/retention.md.
// 사용: pnpm purge [--apply] [--local] [--workdir <supabase 프로젝트 폴더>]
// --apply 없이 부르면 대상 수만 센다. 지운 것은 되돌릴 수 없으니 먼저 pnpm backup.
import { execSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: { apply: { type: 'boolean' }, local: { type: 'boolean' }, workdir: { type: 'string' } },
})
const root = resolve(import.meta.dirname, '..')
const where = values.local ? '' : '--remote'
const workdir = values.workdir === undefined ? '' : ` --workdir "${resolve(values.workdir)}"`
// 원격 대상은 --yes 없이는 SQL을 돌리지 않는다. --read-only의 읽기 역할은 private 함수를 부를 수 없다
const yes = '--yes'
const supabase = (args: string) =>
  execSync(`pnpm exec supabase${workdir} ${args}`, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })

// Windows 셸의 따옴표를 피하려고 SQL은 파일로 넘긴다
const dir = mkdtempSync(join(tmpdir(), 'munora-purge-'))
function query(sql: string): Record<string, unknown>[] {
  const file = join(dir, 'q.sql')
  writeFileSync(file, sql)
  return JSON.parse(supabase(`db query ${where} ${yes} --agent no -o json -f "${file}"`))
}

try {
  console.log(query(`select private.retention_purge(${values.apply === true}) as result`)[0]?.result)

  const files = query('select f as name from private.retention_orphan_files() f').map((r) => String(r.name))
  console.log(`행이 없는 사진 파일: ${files.length}개`)
  if (values.apply) {
    const safe = files.filter((f) => /^[0-9a-f-]+\/[0-9a-f-]+\/[0-9a-f-]+(\.thumb)?\.jpg$/.test(f))
    for (let i = 0; i < safe.length; i += 50) {
      const paths = safe.slice(i, i + 50).map((f) => `ss:///consult-photos/${f}`)
      supabase(`storage rm ${paths.join(' ')} ${where} ${yes} --experimental`)
    }
    console.log(`파일 ${safe.length}개 삭제, 이름이 규칙과 달라 남긴 파일 ${files.length - safe.length}개`)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
