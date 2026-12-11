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

// 웹 빌드·미리보기에 넘길 환경. 서버 키는 빼고, 공개 값만 VITE_ 이름으로 건넨다.
export function webServerEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined && name !== 'E2E_SECRET_KEY') out[name] = value
  }
  out.VITE_SUPABASE_URL = env.E2E_SUPABASE_URL ?? ''
  out.VITE_SUPABASE_ANON_KEY = env.E2E_PUBLISHABLE_KEY ?? ''
  return out
}
