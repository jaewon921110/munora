// DB와 현장 사진을 저장소 밖 폴더에 내려받는다. 복원 방법은 docs/backup.md.
// 사용: pnpm backup <폴더> [--local] [--workdir <supabase 프로젝트 폴더>]
// 기본 대상은 `supabase link`한 원격 프로젝트다. 결과에는 고객 개인정보가 들어 있다.
import { execSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import { missingPhotos } from './backup-check.ts'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { local: { type: 'boolean' }, workdir: { type: 'string' } },
})
const root = resolve(import.meta.dirname, '..')
const [target] = positionals
if (target === undefined) throw new Error('사용: pnpm backup <저장소 밖 폴더> [--local]')

const rel = relative(root, resolve(target))
if (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)) {
  throw new Error('백업에는 개인정보가 있습니다. 저장소 밖 폴더를 지정하세요.')
}

const out = join(resolve(target), new Date().toISOString().replace(/[:.]/g, '-'))
mkdirSync(out, { recursive: true })

const where = values.local ? '--local' : '--remote'
const workdir = values.workdir === undefined ? '' : ` --workdir "${resolve(values.workdir)}"`
const supabase = (args: string) =>
  execSync(`pnpm exec supabase${workdir} ${args}`, { cwd: root, stdio: ['ignore', 'inherit', 'inherit'] })

const data = join(out, 'data.sql')
supabase(`db dump ${where} --role-only -f "${join(out, 'roles.sql')}"`)
supabase(`db dump ${where} -f "${join(out, 'schema.sql')}"`)
supabase(`db dump ${where} --data-only --use-copy -x storage.buckets_vectors -x storage.vector_indexes -f "${data}"`)

// 로그인 계정이 빠진 백업은 복원해도 아무도 들어올 수 없다
if (!/COPY "?auth"?\."?users"? [^\n]*\n(?!\\\.)/.test(readFileSync(data, 'utf8'))) {
  throw new Error('data.sql에 auth.users가 없습니다. 이 백업은 쓰지 마세요.')
}

// CLI는 `C:\…`를 URL로 읽어 거절하므로 저장소 기준 상대 경로를 넘긴다
const photos = relative(root, join(out, 'consult-photos')).replaceAll(sep, '/')
if (isAbsolute(photos)) throw new Error('사진 백업은 저장소와 같은 드라이브의 폴더를 지정하세요.')
supabase(`storage cp -r ss:///consult-photos "${photos}" ${where} --experimental`)
const missing = missingPhotos(readFileSync(data, 'utf8'), (path) => existsSync(join(out, 'consult-photos', path)))
if (missing.length > 0) {
  throw new Error(`사진 ${missing.length}개가 빠졌습니다(예: ${missing[0]}). 백업 중에 사진이 지워졌을 수 있으니 다시 백업하세요.`)
}
console.log(`백업 완료: ${out}`)
