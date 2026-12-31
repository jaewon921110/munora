import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { useSession, type SessionMembership } from '../stores/session'
import { ERROR_MESSAGES, UI } from '../messages'
import { downloadErrorText, useCaseDownload, type DownloadJob } from './useCaseDownload'

const h = vi.hoisted(() => ({ row: null as unknown, read: [] as string[], hidden: [] as string[], asked: [] as number[] }))
vi.mock('./supabase', () => ({
  supabase: {
    from: (table: string) => ({
      select: () => ({
        // 상담 열람 범위(RLS): 볼 수 없는 상담은 세어지지 않는다
        in: async (_column: string, ids: string[]) => {
          h.read.push(table)
          h.asked.push(ids.length)
          return { count: ids.filter((id) => !h.hidden.includes(id)).length, error: null }
        },
        eq: () => ({
          maybeSingle: async () => {
            h.read.push(table)
            return { data: table === 'memberships' ? h.row : null, error: null }
          },
        }),
      }),
    }),
  },
}))

const membership = (tenantId = 't1', download = true) => ({ tenantId, can: { download } }) as unknown as SessionMembership

function begin() {
  const session = useSession()
  session.user = { id: 'a', email: 'a@example.com' }
  session.membership = membership()
  const scope = effectScope()
  const start = scope.run(() => useCaseDownload()) as ReturnType<typeof useCaseDownload>
  return { session, scope, job: start() as DownloadJob }
}

beforeEach(() => setActivePinia(createPinia()))

describe('useCaseDownload', () => {
  it('시작한 사용자와 업체를 잡는다', () => {
    expect(begin().job).toMatchObject({ userId: 'a', tenantId: 't1' })
  })

  it.each([
    ['로그아웃', (s: ReturnType<typeof useSession>) => (s.user = null)],
    ['계정 전환', (s: ReturnType<typeof useSession>) => (s.user = { id: 'b', email: 'b@example.com' })],
    ['업체 전환', (s: ReturnType<typeof useSession>) => (s.membership = membership('t2'))],
    ['권한 회수', (s: ReturnType<typeof useSession>) => (s.membership = membership('t1', false))],
  ])('%s이면 취소한다', (_name, change) => {
    const { session, job } = begin()
    change(session)
    expect(job.signal.aborted).toBe(true)
  })

  it('같은 값을 다시 읽은 것은 취소하지 않는다', () => {
    const { session, job } = begin()
    session.membership = membership()
    expect(job.signal.aborted).toBe(false)
  })

  it('보는 상담이 바뀌면 취소한다', () => {
    const session = useSession()
    session.user = { id: 'a', email: 'a@example.com' }
    session.membership = membership()
    const consult = ref('c1')
    const start = effectScope().run(() => useCaseDownload(() => consult.value)) as ReturnType<typeof useCaseDownload>
    const job = start() as DownloadJob
    consult.value = 'c2'
    expect(job.signal.aborted).toBe(true)
  })

  it.each([
    ['허용', { download: true }, 't1', true],
    ['회수', {}, 't1', false],
    ['다른 업체', { download: true }, 't2', false],
  ])('서버의 지금 권한을 다시 읽는다: %s', async (_name, perms, tenant, expected) => {
    h.row = { role: 'staff', tenant_id: tenant, perms, perm_sets: null, tenants: { name: '업체', status: 'active' } }
    await expect(begin().job.allowed(['c1'])).resolves.toBe(expected)
  })

  it('권한과 열람 범위만 함께 읽는다. 차례로 읽거나 다른 조회를 끼우면 그사이의 회수를 놓친다', async () => {
    h.row = { role: 'staff', tenant_id: 't1', perms: { download: true }, perm_sets: null, tenants: { name: '업체', status: 'active' } }
    h.read.length = 0
    const pending = begin().job.allowed(['c1'])
    expect([...h.read].sort()).toEqual(['consults', 'memberships'])
    await pending
  })

  it('열람할 수 없게 된 상담이 하나라도 있으면 거절한다. 많으면 나눠 묻는다', async () => {
    h.row = { role: 'staff', tenant_id: 't1', perms: { download: true }, perm_sets: null, tenants: { name: '업체', status: 'active' } }
    const ids = Array.from({ length: 150 }, (_, i) => `c${i}`)
    h.asked.length = 0
    await expect(begin().job.allowed(ids)).resolves.toBe(true)
    expect(h.asked).toEqual([100, 50])
    h.hidden.push('c120')
    await expect(begin().job.allowed(ids)).resolves.toBe(false)
    h.hidden.length = 0
  })

  it('화면을 벗어나면 취소한다', () => {
    const { scope, job } = begin()
    scope.stop()
    expect(job.signal.aborted).toBe(true)
  })
})

describe('downloadErrorText', () => {
  it('권한이 없어 막힌 것은 연결 문제로 안내하지 않는다', () => {
    expect(downloadErrorText(new Error('forbidden'))).toBe(ERROR_MESSAGES.forbidden)
    expect(downloadErrorText(new Error('photo_download_failed'))).toBe(UI.cases.downloadFailed)
  })
})
