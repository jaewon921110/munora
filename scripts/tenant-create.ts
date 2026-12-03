// 업체 생성과 사장 초대 링크 출력 (로컬 운영 도구).
// 사용: pnpm tenant:create -- --name <이름> --slug <slug> --owner <이메일>
// 환경 변수:
//   SUPABASE_SERVICE_ROLE_KEY  필수. 저장하거나 출력하지 않는다(오류 메시지에도 넣지 않는다).
//   SUPABASE_URL               기본 http://127.0.0.1:54321
//   APP_URL                    기본 http://localhost:5173
// 출력되는 링크의 토큰은 한 번만 보이며, 데이터베이스에는 해시만 남는다.
import { parseArgs } from 'node:util'

const DEFAULT_SUPABASE_URL = 'http://127.0.0.1:54321'
const DEFAULT_APP_URL = 'http://localhost:5173'
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/

function trimTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '')
}

function parseOptions(): { name: string; slug: string; owner: string } {
  // pnpm은 `--` 구분자를 그대로 넘기므로 맨 앞의 것 하나를 떼어낸다
  const raw = process.argv.slice(2)
  const args = raw[0] === '--' ? raw.slice(1) : raw
  const { values } = parseArgs({
    args,
    options: {
      name: { type: 'string' },
      slug: { type: 'string' },
      owner: { type: 'string' },
    },
    strict: true,
  })
  const name = values.name?.trim() ?? ''
  const slug = values.slug?.trim() ?? ''
  const owner = values.owner?.trim() ?? ''
  if (!name || !slug || !owner) {
    throw new Error('사용법: pnpm tenant:create -- --name <이름> --slug <slug> --owner <이메일>')
  }
  return { name, slug, owner }
}

async function createTenant(
  key: string,
  supabaseUrl: string,
  options: { name: string; slug: string; owner: string },
): Promise<string> {
  let response: Response
  try {
    response = await fetch(`${supabaseUrl}/rest/v1/rpc/tenant_create`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({
        p_name: options.name,
        p_slug: options.slug,
        p_owner_email: options.owner,
      }),
    })
  } catch {
    throw new Error(`Supabase에 연결하지 못했다: ${supabaseUrl} (로컬 스택이 켜져 있는지 확인)`)
  }

  if (!response.ok) {
    let message = ''
    try {
      const body: unknown = await response.json()
      if (typeof body === 'object' && body !== null && 'message' in body && typeof body.message === 'string') {
        message = body.message
      }
    } catch {
      message = ''
    }
    throw new Error(`업체 생성 실패 (HTTP ${response.status})${message ? `: ${message}` : ''}`)
  }

  const token: unknown = await response.json()
  if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
    throw new Error('예상하지 못한 응답 형식이다(토큰을 찾지 못했다)')
  }
  return token
}

async function main(): Promise<void> {
  const options = parseOptions()

  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) {
    throw new Error('SUPABASE_SERVICE_ROLE_KEY 환경 변수가 필요하다')
  }
  const supabaseUrl = trimTrailingSlashes(process.env.SUPABASE_URL ?? DEFAULT_SUPABASE_URL)
  const appUrl = trimTrailingSlashes(process.env.APP_URL ?? DEFAULT_APP_URL)

  const token = await createTenant(key, supabaseUrl, options)
  console.log(`업체 "${options.name}"(${options.slug})이 만들어졌다. 사장 가입 링크:`)
  console.log(`${appUrl}/invite/${token}`)
}

try {
  await main()
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
}
