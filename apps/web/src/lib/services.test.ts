import { describe, expect, it, vi } from 'vitest'
import { ERROR_MESSAGES, errorText } from '../messages'
import { addService, removeService, retentionClosed } from './services'

const h = vi.hoisted(() => ({ result: { data: [] as unknown[], error: null as unknown } }))
vi.mock('./supabase', () => ({
  supabase: {
    rpc: () => ({ abortSignal: async () => h.result }),
    from: () => ({
      insert: async () => h.result,
      delete: () => ({ eq: () => ({ select: async () => h.result }) }),
    }),
  },
}))

// 화면은 errorText로 보여 주므로 안내 문구로 바꾼 Error를 던져야 한다
const shown = (action: Promise<void>) => action.then(() => null, errorText)

describe('AS 이력 오류', () => {
  it('보존 기간이 지난 상담은 이유를 알린다', async () => {
    h.result = { data: [], error: { code: 'P0001', message: 'retention_expired' } }
    expect(await shown(addService('c', '2026-12-30', '점검'))).toBe(ERROR_MESSAGES.retention_expired)
  })

  it.each([true, false])('사진을 올리기 전에 만료를 묻는다: %s', async (closed) => {
    h.result = { data: closed as never, error: null }
    expect(await retentionClosed('c', new AbortController().signal)).toBe(closed)
  })

  // 모르는 채로 올리면 행이 거절돼 저장소에 파일이 남을 수 있다
  it('만료를 확인하지 못하면 던진다', async () => {
    h.result = { data: [], error: { message: 'offline' } }
    await expect(retentionClosed('c', new AbortController().signal)).rejects.toMatchObject({ message: 'offline' })
  })

  it('지울 권한이 없으면 코드가 아니라 안내 문구를 보인다', async () => {
    h.result = { data: [], error: null }
    expect(await shown(removeService('s'))).toBe(ERROR_MESSAGES.forbidden)
  })
})
