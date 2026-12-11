// E2E 환경 변수 검사. 값은 출력하지 않고 이름만 알린다.
// 세 변수 중 하나라도 비었거나 주소가 로컬이 아니면 건너뛰지 않고 실패한다.
export const E2E_ENV_NAMES = ['E2E_SUPABASE_URL', 'E2E_PUBLISHABLE_KEY', 'E2E_SECRET_KEY'] as const

const LOCAL_HOSTS: readonly string[] = ['127.0.0.1', 'localhost']

export function checkE2eEnv(env: NodeJS.ProcessEnv = process.env): void {
  const empty = E2E_ENV_NAMES.filter((name) => (env[name] ?? '') === '')
  if (empty.length > 0) {
    throw new Error(`E2E 환경 변수가 비었다: ${empty.join(', ')}`)
  }
  const host = new URL(env.E2E_SUPABASE_URL ?? '').hostname
  if (!LOCAL_HOSTS.includes(host)) {
    throw new Error('E2E_SUPABASE_URL의 호스트는 127.0.0.1 또는 localhost여야 한다(원격 프로젝트에는 쓰지 않는다)')
  }
}

// 서버 키 이름(비밀 값이 들어 있을 수 있는 이름)
const SECRET_NAME = /SECRET|SERVICE_ROLE/i

// 자식 프로세스(웹 빌드·미리보기)와 브라우저에 넘길 환경.
// Playwright는 webServer 환경에 process.env를 합친다. 이름을 빼기만 하면 남으므로
// 서버 키 이름은 빈 값으로 덮는다. 빈 값이면 서버 키가 자식에 전달되지 않는다.
// 테스트 워커(이 파일을 읽는 프로세스)는 process.env를 그대로 쓰므로 준비 코드가 키를 읽을 수 있다.
export function childEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined) continue
    out[name] = SECRET_NAME.test(name) ? '' : value
  }
  return out
}

// 웹 빌드·미리보기 환경: 서버 키는 비우고, 공개 값만 VITE_ 이름으로 건넨다.
export function webServerEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  return {
    ...childEnv(env),
    VITE_SUPABASE_URL: env.E2E_SUPABASE_URL ?? '',
    VITE_SUPABASE_ANON_KEY: env.E2E_PUBLISHABLE_KEY ?? '',
  }
}
