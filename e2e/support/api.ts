// 시험 데이터 준비. 공개 API(fetch)로만 만든다. sign.integration.test.ts와 같은 순서다.
// 서버 키(E2E_SECRET_KEY)는 여기의 사용자 생성과 업체 생성에만 쓴다. 브라우저·파일·로그에 넘기지 않는다.
// 오류는 HTTP 상태와 code만 담는다. 요청 헤더와 본문은 싣지 않는다.
import { randomUUID } from 'node:crypto'

export interface Owner {
  email: string
  password: string
  userId: string
  token: string
  productId: string
  areaId: string
  // 사장 권한으로 읽는다(RLS). 서버 키는 쓰지 않는다.
  get(path: string): Promise<unknown>
  rpc(name: string, args?: Record<string, unknown>): Promise<unknown>
  // 화면 밖에서 다른 사람이 고친 상황을 만든다
  patch(path: string, body: Record<string, unknown>): Promise<unknown>
}

interface RequestOptions {
  key: string
  token?: string
  method?: 'GET' | 'POST' | 'PATCH'
  body?: unknown
  prefer?: string
}

function requireEnv(name: 'E2E_SUPABASE_URL' | 'E2E_PUBLISHABLE_KEY' | 'E2E_SECRET_KEY'): string {
  const value = process.env[name] ?? ''
  if (value === '') throw new Error(`${name}가 비었다`)
  return value
}

function codeOf(json: unknown): string {
  if (json === null || typeof json !== 'object') return ''
  const record = json as Record<string, unknown>
  const code = record.code ?? record.error_code
  return typeof code === 'string' ? code : ''
}

async function call(label: string, path: string, opts: RequestOptions): Promise<unknown> {
  const base = requireEnv('E2E_SUPABASE_URL')
  // supabase-js와 같은 머리글을 보낸다: apikey와 Authorization에 같은 키(또는 사용자 토큰)
  const res = await fetch(`${base}${path}`, {
    method: opts.method ?? 'GET',
    headers: {
      apikey: opts.key,
      authorization: `Bearer ${opts.token ?? opts.key}`,
      'content-type': 'application/json',
      ...(opts.prefer === undefined ? {} : { prefer: opts.prefer }),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  })
  const text = await res.text()
  let json: unknown = null
  if (text !== '') {
    try {
      json = JSON.parse(text)
    } catch {
      json = null
    }
  }
  if (!res.ok) {
    const code = codeOf(json)
    throw new Error(`${label} 실패: HTTP ${res.status}${code === '' ? '' : ` (${code})`}`)
  }
  return json
}

function firstId(rows: unknown, label: string): string {
  if (!Array.isArray(rows) || rows.length !== 1) throw new Error(`${label}: 한 행이 와야 한다`)
  const id = (rows[0] as { id?: unknown }).id
  if (typeof id !== 'string') throw new Error(`${label}: id가 없다`)
  return id
}

// 사용자 → 업체 → 로그인 → 초대 수락 → 이름 → 상품·옵션·프로모션·출장 지역 → 게시 → 업체 정보
export async function prepareOwner(): Promise<Owner> {
  const publishable = requireEnv('E2E_PUBLISHABLE_KEY')
  const secret = requireEnv('E2E_SECRET_KEY')

  const email = `e2e-${randomUUID()}@example.test`
  const password = randomUUID()
  const slug = `e2e-${randomUUID().slice(0, 8)}`

  const created = (await call('사용자 생성', '/auth/v1/admin/users', {
    key: secret,
    method: 'POST',
    body: { email, password, email_confirm: true },
  })) as { id?: unknown }
  if (typeof created.id !== 'string') throw new Error('사용자 생성 응답에 id가 없다')

  const inviteToken = await call('업체 생성', '/rest/v1/rpc/tenant_create', {
    key: secret,
    method: 'POST',
    body: { p_name: 'E2E 시험 업체', p_slug: slug, p_owner_email: email },
  })
  if (typeof inviteToken !== 'string') throw new Error('업체 생성 응답이 문자열이 아니다')

  const session = (await call('로그인', '/auth/v1/token?grant_type=password', {
    key: publishable,
    method: 'POST',
    body: { email, password },
  })) as { access_token?: unknown }
  if (typeof session.access_token !== 'string') throw new Error('로그인 응답에 토큰이 없다')
  const token = session.access_token

  await call('초대 수락', '/rest/v1/rpc/invite_accept', {
    key: publishable,
    token,
    method: 'POST',
    body: { p_token: inviteToken },
  })

  // 화면 이름 관문: 표시 이름이 비어 있으면 모든 업무 화면이 내 이름 화면으로 간다
  await call('표시 이름', `/rest/v1/profiles?id=eq.${created.id}`, {
    key: publishable,
    token,
    method: 'PATCH',
    body: { display_name: 'E2E 사장' },
    prefer: 'return=minimal',
  })

  const product = await call('상품', '/rest/v1/products', {
    key: publishable,
    token,
    method: 'POST',
    // auto는 자동문 여부다. 자동문 상품도 문 추가에서 골라지는지 함께 본다
    body: { name: 'E2E 시험 문', price: 1_000_000, cost: 600_000, leaves: 1, auto: true },
    prefer: 'return=representation',
  })
  const productId = firstId(product, '상품')

  // 옵션 그룹은 고르지 않아도 되는 선택 항목이라 견적 합계에 들어가지 않는다
  const group = await call('옵션 그룹', '/rest/v1/option_groups', {
    key: publishable,
    token,
    method: 'POST',
    body: { name: 'E2E 마감', select_mode: 'single', required: false, unit: 'fixed' },
    prefer: 'return=representation',
  })
  const groupId = firstId(group, '옵션 그룹')
  await call('옵션', '/rest/v1/options', {
    key: publishable,
    token,
    method: 'POST',
    body: { group_id: groupId, name: 'E2E 고급 마감', price: 30_000 },
    prefer: 'return=minimal',
  })
  await call('상품 옵션 연결', '/rest/v1/product_option_groups', {
    key: publishable,
    token,
    method: 'POST',
    body: { product_id: productId, group_id: groupId },
    prefer: 'return=minimal',
  })

  // 프로모션: 조건 없음(항상 적용), 정액 50,000원
  await call('프로모션', '/rest/v1/promo_rules', {
    key: publishable,
    token,
    method: 'POST',
    body: {
      name: 'E2E 할인',
      kind: 'amount',
      amount_won: 50_000,
      when: { match: 'all', conds: [{ type: 'always' }] },
    },
    prefer: 'return=minimal',
  })

  const area = await call('출장 지역', '/rest/v1/service_areas', {
    key: publishable,
    token,
    method: 'POST',
    body: { name: 'E2E 출장 지역', fee: 30_000, keywords: ['E2E'] },
    prefer: 'return=representation',
  })
  const areaId = firstId(area, '출장 지역')

  await call('가격표 게시', '/rest/v1/rpc/price_list_publish', {
    key: publishable,
    token,
    method: 'POST',
    body: {},
  })

  await call('업체 정보', '/rest/v1/tenant_profiles', {
    key: publishable,
    token,
    method: 'POST',
    body: {
      name: 'E2E 시험 업체',
      owner_name: 'E2E 사장',
      biz_no: '000-00-00000',
      address: '서울시 E2E구',
      phone: '02-000-0000',
      footer: '',
    },
    prefer: 'return=minimal',
  })

  return {
    email,
    password,
    userId: created.id,
    token,
    productId,
    areaId,
    get: (path) => call('조회', path, { key: publishable, token }),
    rpc: (name, args = {}) => call(`호출 ${name}`, `/rest/v1/rpc/${name}`, { key: publishable, token, method: 'POST', body: args }),
    patch: (path, body) => call('고치기', path, { key: publishable, token, method: 'PATCH', body, prefer: 'return=minimal' }),
  }
}

// 문 모양을 함께 게시하기 전(0045 전)의 가격표를 최신 버전으로 얹는다. 화면으로는 만들 수 없어 서버 키로 넣는다.
export async function publishWithoutLooks(owner: Owner): Promise<void> {
  const [last] = (await owner.get('/rest/v1/price_list_versions?select=tenant_id,seq,doc&order=seq.desc&limit=1')) as [
    { tenant_id: string; seq: number; doc: { looks?: boolean; products: { template?: string }[]; options: { look?: unknown }[] } },
  ]
  delete last.doc.looks
  for (const p of last.doc.products) delete p.template
  for (const o of last.doc.options) delete o.look
  await call('옛 모양 가격표', '/rest/v1/price_list_versions', {
    key: requireEnv('E2E_SECRET_KEY'),
    method: 'POST',
    body: { tenant_id: last.tenant_id, seq: last.seq + 1, doc: last.doc },
    prefer: 'return=minimal',
  })
}

export interface Member {
  email: string
  password: string
  userId: string
  token: string
  // 그 사람의 권한으로 읽는다(RLS)
  get(path: string): Promise<unknown>
}

// 사장의 초대 → 사용자 → 로그인 → 초대 수락 → 표시 이름
export async function addMember(owner: Owner, role: 'staff' | 'counselor', displayName: string): Promise<Member> {
  const publishable = requireEnv('E2E_PUBLISHABLE_KEY')
  const secret = requireEnv('E2E_SECRET_KEY')
  const email = `e2e-${randomUUID()}@example.test`
  const password = randomUUID()

  const inviteToken = await owner.rpc('invite_create', { p_email: email, p_role: role })
  if (typeof inviteToken !== 'string') throw new Error('초대 생성 응답이 문자열이 아니다')

  const created = (await call('구성원 생성', '/auth/v1/admin/users', {
    key: secret,
    method: 'POST',
    body: { email, password, email_confirm: true },
  })) as { id?: unknown }
  if (typeof created.id !== 'string') throw new Error('구성원 생성 응답에 id가 없다')

  const session = (await call('구성원 로그인', '/auth/v1/token?grant_type=password', {
    key: publishable,
    method: 'POST',
    body: { email, password },
  })) as { access_token?: unknown }
  if (typeof session.access_token !== 'string') throw new Error('구성원 로그인 응답에 토큰이 없다')
  const token = session.access_token

  await call('구성원 초대 수락', '/rest/v1/rpc/invite_accept', {
    key: publishable,
    token,
    method: 'POST',
    body: { p_token: inviteToken },
  })
  await call('구성원 이름', `/rest/v1/profiles?id=eq.${created.id}`, {
    key: publishable,
    token,
    method: 'PATCH',
    body: { display_name: displayName },
    prefer: 'return=minimal',
  })

  return { email, password, userId: created.id, token, get: (path) => call('구성원 조회', path, { key: publishable, token }) }
}
