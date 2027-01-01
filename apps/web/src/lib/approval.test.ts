import { beforeEach, describe, expect, it, vi } from 'vitest'
import { approvalPhase, cancelApproval, lockReason, type ApprovalInfo, readApproval } from './approval'

const h = vi.hoisted(() => {
  const maybeSingle = vi.fn()
  const limit = vi.fn(() => ({ maybeSingle }))
  const order = vi.fn(() => ({ limit }))
  const eq = vi.fn(() => ({ order }))
  const select = vi.fn(() => ({ eq }))
  return { rpc: vi.fn(), from: vi.fn(() => ({ select })), maybeSingle, limit, order, eq, select }
})

vi.mock('./supabase', () => ({
  supabase: { rpc: h.rpc, from: h.from },
}))

beforeEach(() => {
  h.rpc.mockReset()
  h.from.mockClear()
  h.select.mockClear()
  h.eq.mockClear()
  h.order.mockClear()
  h.limit.mockClear()
  h.maybeSingle.mockReset().mockResolvedValue({ data: null, error: null })
})

describe('approvalPhase', () => {
  const NOW = new Date('2026-12-14T00:00:00Z')
  const FUTURE: ApprovalInfo = { status: 'pending', expiresAt: '2026-12-20T00:00:00.123456+00:00', note: null }
  const PAST: ApprovalInfo = { status: 'pending', expiresAt: '2026-12-01T00:00:00.123456+00:00', note: null }

  it('sent이고 기한 전 대기면 sent', () => {
    expect(approvalPhase('sent', FUTURE, NOW)).toBe('sent')
  })

  it('sent이고 기한이 지났으면 expired', () => {
    expect(approvalPhase('sent', PAST, NOW)).toBe('expired')
  })

  it('revision_requested는 revision', () => {
    expect(approvalPhase('revision_requested', null, NOW)).toBe('revision')
  })

  it('draft는 null', () => {
    expect(approvalPhase('draft', null, NOW)).toBeNull()
  })
})

describe('lockReason', () => {
  it('승인 요청 중인 견적은 고칠 수 없다고 알린다', () => {
    expect(lockReason('sent')).toBe('승인 요청 중이라 고칠 수 없습니다.')
  })

  it('수정 요청이 온 견적은 수정 시작을 안내한다', () => {
    expect(lockReason('revision_requested')).toBe('수정 요청이 왔습니다. 수정 시작을 누르면 고칠 수 있습니다.')
  })

  it('그 밖의 상태는 잠금 이유가 없다', () => {
    expect(lockReason('draft')).toBeNull()
  })
})

describe('상담자 쪽 RPC', () => {
  const QUOTE = '11111111-1111-4111-8111-111111111111'

  it('취소는 quote_approval_cancel을 부른다', async () => {
    h.rpc.mockResolvedValueOnce({ data: null, error: null })
    await cancelApproval(QUOTE)
    expect(h.rpc).toHaveBeenCalledWith('quote_approval_cancel', { p_quote_id: QUOTE })
  })

  it('취소 실패는 안내 문구를 담아 던진다', async () => {
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'conflict' } })
    await expect(cancelApproval(QUOTE)).rejects.toThrow('다른 사람이 먼저 고쳤습니다. 새로 불러와 주세요.')
  })

  it('최신 승인 행은 필요한 열만 읽는다(*를 쓰지 않는다)', async () => {
    h.maybeSingle.mockResolvedValueOnce({
      data: { status: 'revision', expires_at: '2027-01-13T05:00:00.123456+00:00', note: '글자 크기' },
      error: null,
    })
    expect(await readApproval(QUOTE)).toEqual({
      status: 'revision',
      expiresAt: '2027-01-13T05:00:00.123456+00:00',
      note: '글자 크기',
    })
    expect(h.from).toHaveBeenCalledWith('quote_approvals')
    expect(h.select).toHaveBeenCalledWith('status, expires_at, note')
    expect(h.eq).toHaveBeenCalledWith('quote_id', QUOTE)
    expect(h.order).toHaveBeenCalledWith('created_at', { ascending: false })
    expect(h.limit).toHaveBeenCalledWith(1)
  })

  it('승인 행이 없으면 null', async () => {
    expect(await readApproval(QUOTE)).toBeNull()
  })
})
