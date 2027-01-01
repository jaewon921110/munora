// 보존 기간이 지난 상담과 남은 사진 파일을 지운다. 절차는 docs/retention.md.
// 사용: pnpm purge [--apply --project <ref>] [--local] [--workdir <supabase 프로젝트 폴더>]
// --apply 없이 부르면 대상 수만 센다. 지운 것은 되돌릴 수 없으니 먼저 pnpm backup.
import { execSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    apply: { type: 'boolean' },
    local: { type: 'boolean' },
    workdir: { type: 'string' },
    project: { type: 'string' },
  },
})
const root = resolve(import.meta.dirname, '..')

// 복원 연습 뒤에도 link는 남는다. 원격을 지울 때는 연결된 프로젝트를 직접 적게 한다
if (!values.local) {
  const ref = readFileSync(join(values.workdir ?? root, 'supabase/.temp/project-ref'), 'utf8').trim()
  console.log(`대상 프로젝트: ${ref}`)
  if (values.apply && values.project !== ref) throw new Error(`지우려면 --project ${ref} 를 붙이세요`)
}
const where = values.local ? '' : '--remote'
const workdir = values.workdir === undefined ? '' : ` --workdir "${resolve(values.workdir)}"`
// 원격 대상은 --yes 없이는 SQL을 돌리지 않는다. --read-only의 읽기 역할은 private 함수를 부를 수 없다
const yes = '--yes'
const supabase = (args: string) =>
  execSync(`pnpm exec supabase${workdir} ${args}`, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] })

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
    let removed = 0
    // 하루가 지난 파일에는 새 사진 행이 달리지 않는다(0042의 consult_photos_stale_file)
    for (let i = 0; i < safe.length; i += 50) {
      const paths = safe.slice(i, i + 50).map((f) => `ss:///consult-photos/${f}`)
      supabase(`storage rm ${paths.join(' ')} ${where} ${yes} --experimental`)
      removed += paths.length
    }
    console.log(`파일 ${removed}개 삭제, 이름이 규칙과 달라 남긴 파일 ${files.length - removed}개`)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
