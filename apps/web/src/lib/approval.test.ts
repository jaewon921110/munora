import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ERROR_MESSAGES, UI } from '../messages'
import {
  approvalErrorText,
  approvalLink,
  approvalPhase,
  approveApproval,
  cancelApproval,
  createApproval,
  lockReason,
  PUBLIC_TIMEOUT_MS,
  type ApprovalInfo,
  readApproval,
  readToken,
  reissueApproval,
  reviseApproval,
  smsHref,
  viewApproval,
} from './approval'

const h = vi.hoisted(() => {
  const maybeSingle = vi.fn()
  const limit = vi.fn(() => ({ maybeSingle }))
  const order = vi.fn(() => ({ limit }))
  const eq = vi.fn(() => ({ order }))
  const select = vi.fn(() => ({ eq }))
  return { invoke: vi.fn(), rpc: vi.fn(), from: vi.fn(() => ({ select })), maybeSingle, limit, order, eq, select }
})

vi.mock('./supabase', () => ({
  supabase: { functions: { invoke: h.invoke }, rpc: h.rpc, from: h.from },
}))

const TOKEN = 'A'.repeat(43)
const SIGNATURE = 'data:image/png;base64,iVBORw0KGgo='

// 서버 응답 오류 모양: FunctionsHttpError.context는 Response이고 json()으로 본문을 읽는다
function httpError(body: unknown): FunctionsHttpError {
  return new FunctionsHttpError({ json: async () => body } as unknown as Response)
}

function networkError(): FunctionsFetchError {
  return new FunctionsFetchError(new TypeError('fetch failed'))
}

// 고객 조회 응답은 200 본문으로 온다
function viewOk(body: Record<string, unknown>): void {
  h.invoke.mockResolvedValueOnce({ data: body, error: null })
}

function viewFails(): void {
  h.invoke.mockResolvedValueOnce({ data: null, error: networkError() })
}

beforeEach(() => {
  h.invoke.mockReset()
  h.rpc.mockReset()
  h.from.mockClear()
  h.select.mockClear()
  h.eq.mockClear()
  h.order.mockClear()
  h.limit.mockClear()
  h.maybeSingle.mockReset().mockResolvedValue({ data: null, error: null })
})

describe('readToken', () => {
  it.each(['', '#', `#${'A'.repeat(42)}`, `#${'A'.repeat(44)}`, `#${'A'.repeat(43)})`, `#${'A'.repeat(42)}+`])(
    '잘못된 해시 %j는 null',
    (hash) => {
      expect(readToken(hash)).toBeNull()
    },
  )

  it('43자 base64url 토큰만 돌려준다', () => {
    expect(readToken(`#${TOKEN}`)).toBe(TOKEN)
    expect(readToken(`#${'-_'.repeat(21)}a`)).toBe(`${'-_'.repeat(21)}a`)
  })
})

describe('approvalLink와 smsHref', () => {
  it('승인 링크는 해시에 토큰을 싣는다(쿼리 문자열은 쓰지 않는다)', () => {
    expect(approvalLink('https://doorflow.example', 'T')).toBe('https://doorflow.example/approve#T')
  })

  it('문자 메시지 링크는 숫자만 남기고 본문을 인코딩한다', () => {
    expect(smsHref('010-1234-5678', '가 나')).toBe('sms:01012345678?&body=%EA%B0%80%20%EB%82%98')
  })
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

describe('viewApproval', () => {
  it('대기 중이면 상태와 문서, 기한을 돌려준다', async () => {
    viewOk({ state: 'pending', docHtml: '<html>견적</html>', expiresAt: '2026-12-20T00:00:00.123456+00:00' })
    expect(await viewApproval(TOKEN)).toEqual({
      state: 'pending',
      docHtml: '<html>견적</html>',
      expiresAt: '2026-12-20T00:00:00.123456+00:00',
    })
    expect(h.invoke).toHaveBeenCalledWith('sign-quote', expect.objectContaining({ body: { action: 'approval_view', token: TOKEN } }))
  })

  it('대기가 아닌 상태는 문서 없이 상태만 돌려준다', async () => {
    viewOk({ state: 'approved' })
    expect(await viewApproval(TOKEN)).toEqual({ state: 'approved' })
  })

  it('승인됨에 서명본이 있으면 문서와 기한을 함께 돌려준다', async () => {
    viewOk({ state: 'approved', docHtml: '<html>서명본</html>', expiresAt: '2027-01-20T00:00:00+00:00' })
    expect(await viewApproval(TOKEN)).toEqual({
      state: 'approved',
      docHtml: '<html>서명본</html>',
      expiresAt: '2027-01-20T00:00:00+00:00',
    })
  })

  it('알 수 없는 상태는 오류로 본다', async () => {
    viewOk({ state: 'surprise' })
    expect(await viewApproval(TOKEN)).toEqual({ state: 'error', code: 'internal' })
  })

  it('대기인데 문서가 없으면 오류로 본다', async () => {
    viewOk({ state: 'pending' })
    expect(await viewApproval(TOKEN)).toEqual({ state: 'error', code: 'internal' })
  })

  it('연결이 끊기면 network 오류', async () => {
    viewFails()
    expect(await viewApproval(TOKEN)).toEqual({ state: 'error', code: 'network' })
  })
})

describe('approveApproval', () => {
  const BODY = { action: 'approval_approve', token: TOKEN, signerName: '김고객', signaturePng: SIGNATURE, agreed: true }

  it('200이면 done이고 본문에 토큰과 서명만 싣는다', async () => {
    h.invoke.mockResolvedValueOnce({ data: { ok: true }, error: null })
    expect(await approveApproval(TOKEN, '김고객', SIGNATURE)).toEqual({ kind: 'done' })
    expect(h.invoke).toHaveBeenCalledWith('sign-quote', expect.objectContaining({ body: BODY }))
  })

  it('conflict 뒤 조회가 approved면 done', async () => {
    h.invoke.mockResolvedValueOnce({ data: null, error: httpError({ code: 'conflict' }) })
    viewOk({ state: 'approved' })
    expect(await approveApproval(TOKEN, '김고객', SIGNATURE)).toEqual({ kind: 'done' })
  })

  it('네트워크 오류 뒤 조회가 expired면 state expired', async () => {
    h.invoke.mockResolvedValueOnce({ data: null, error: networkError() })
    viewOk({ state: 'expired' })
    expect(await approveApproval(TOKEN, '김고객', SIGNATURE)).toEqual({ kind: 'state', state: 'expired' })
  })

  it('conflict 뒤 조회가 아직 대기면 원래 오류', async () => {
    h.invoke.mockResolvedValueOnce({ data: null, error: httpError({ code: 'conflict' }) })
    viewOk({ state: 'pending', docHtml: '<html/>', expiresAt: '2026-12-20T00:00:00Z' })
    expect(await approveApproval(TOKEN, '김고객', SIGNATURE)).toEqual({ kind: 'error', code: 'conflict' })
  })

  it('expired 응답은 조회 없이 state expired', async () => {
    h.invoke.mockResolvedValueOnce({ data: null, error: httpError({ code: 'expired' }) })
    expect(await approveApproval(TOKEN, '김고객', SIGNATURE)).toEqual({ kind: 'state', state: 'expired' })
    expect(h.invoke).toHaveBeenCalledTimes(1)
  })

  it('forbidden은 state unavailable', async () => {
    h.invoke.mockResolvedValueOnce({ data: null, error: httpError({ code: 'forbidden' }) })
    expect(await approveApproval(TOKEN, '김고객', SIGNATURE)).toEqual({ kind: 'state', state: 'unavailable' })
  })

  it('not_found는 state not_found', async () => {
    h.invoke.mockResolvedValueOnce({ data: null, error: httpError({ code: 'not_found' }) })
    expect(await approveApproval(TOKEN, '김고객', SIGNATURE)).toEqual({ kind: 'state', state: 'not_found' })
  })

  it('입력 오류는 그대로 error', async () => {
    h.invoke.mockResolvedValueOnce({ data: null, error: httpError({ code: 'invalid_input' }) })
    expect(await approveApproval(TOKEN, '김고객', SIGNATURE)).toEqual({ kind: 'error', code: 'invalid_input' })
  })
})

describe('reviseApproval', () => {
  it('200이면 done이고 수정 요청 본문을 보낸다', async () => {
    h.invoke.mockResolvedValueOnce({ data: { ok: true }, error: null })
    expect(await reviseApproval(TOKEN, '글자 크기를 키워 주세요')).toEqual({ kind: 'done' })
    expect(h.invoke).toHaveBeenCalledWith('sign-quote', expect.objectContaining({
      body: { action: 'approval_revise', token: TOKEN, note: '글자 크기를 키워 주세요' },
    }))
  })

  it('conflict 뒤 조회가 revision이면 done', async () => {
    h.invoke.mockResolvedValueOnce({ data: null, error: httpError({ code: 'conflict' }) })
    viewOk({ state: 'revision' })
    expect(await reviseApproval(TOKEN, '수정')).toEqual({ kind: 'done' })
  })

  it('네트워크 오류 뒤 조회가 approved면 state approved', async () => {
    h.invoke.mockResolvedValueOnce({ data: null, error: networkError() })
    viewOk({ state: 'approved' })
    expect(await reviseApproval(TOKEN, '수정')).toEqual({ kind: 'state', state: 'approved' })
  })
})

describe('createApproval', () => {
  const ARGS = { quoteId: '11111111-1111-4111-8111-111111111111', version: 2, total: 1_100_000 }

  it('200이면 토큰과 기한을 돌려준다', async () => {
    h.invoke.mockResolvedValueOnce({ data: { token: TOKEN, expiresAt: '2027-01-13T05:00:00.123456+00:00' }, error: null })
    expect(await createApproval(ARGS)).toEqual({ kind: 'created', token: TOKEN, expiresAt: '2027-01-13T05:00:00.123456+00:00' })
    expect(h.invoke).toHaveBeenCalledWith('sign-quote', expect.objectContaining({ body: { action: 'approval_create', ...ARGS } }))
  })

  it('합계가 다르면 서버 합계를 돌려준다', async () => {
    h.invoke.mockResolvedValueOnce({ data: null, error: httpError({ code: 'amount_mismatch', serverTotal: 1_234_000 }) })
    expect(await createApproval(ARGS)).toEqual({ kind: 'amount', serverTotal: 1_234_000 })
  })

  it('시공 완료 상담의 거부 코드를 그대로 돌려준다', async () => {
    h.invoke.mockResolvedValueOnce({ data: null, error: httpError({ code: 'consult_done' }) })
    expect(await createApproval(ARGS)).toEqual({ kind: 'error', code: 'consult_done' })
  })

  it('그 밖의 오류는 코드를 돌려준다', async () => {
    h.invoke.mockResolvedValueOnce({ data: null, error: httpError({ code: 'consult_closed' }) })
    expect(await createApproval(ARGS)).toEqual({ kind: 'error', code: 'consult_closed' })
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

  it('재발급은 새 토큰과 기한을 돌려준다', async () => {
    h.rpc.mockResolvedValueOnce({ data: { token: TOKEN, expiresAt: '2027-01-13T05:00:00.123456+00:00' }, error: null })
    expect(await reissueApproval(QUOTE)).toEqual({ token: TOKEN, expiresAt: '2027-01-13T05:00:00.123456+00:00' })
    expect(h.rpc).toHaveBeenCalledWith('quote_approval_reissue', { p_quote_id: QUOTE })
  })

  it('재발급 실패는 던진다', async () => {
    h.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'x' } })
    await expect(reissueApproval(QUOTE)).rejects.toThrow()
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

describe('approvalErrorText', () => {
  it('충돌과 종료 상담은 고객용 문구를 쓴다(직원용 ERROR_MESSAGES를 쓰지 않는다)', () => {
    expect(approvalErrorText('conflict')).toBe(UI.approve.errors.conflict)
    expect(approvalErrorText('consult_closed')).toBe(UI.approve.errors.consultClosed)
    expect(approvalErrorText('conflict')).not.toBe(ERROR_MESSAGES.conflict)
    expect(approvalErrorText('consult_closed')).not.toBe(ERROR_MESSAGES.consult_closed)
  })

  it('연결 끊김은 오프라인 문구, 그 밖은 ERROR_MESSAGES를 쓴다', () => {
    expect(approvalErrorText('network')).toBe(UI.approve.offline)
    expect(approvalErrorText('invalid_input')).toBe(ERROR_MESSAGES.invalid_input)
  })
})

describe('응답 시간 제한', () => {
  it('승인 요청에 시간 제한을 걸고, 멈추면 네트워크 오류로 보고 링크를 다시 읽는다', async () => {
    vi.useFakeTimers()
    try {
      h.invoke.mockImplementationOnce(
        (_name: string, opts: { timeout: number }) =>
          new Promise((_resolve, reject) => {
            setTimeout(() => reject(new FunctionsFetchError(new Error('aborted'))), opts.timeout)
          }),
      )
      viewOk({ state: 'approved' })
      const pending = approveApproval(TOKEN, '김고객', SIGNATURE)
      await vi.advanceTimersByTimeAsync(PUBLIC_TIMEOUT_MS)
      expect(await pending).toEqual({ kind: 'done' })
      expect(h.invoke).toHaveBeenNthCalledWith(1, 'sign-quote', expect.objectContaining({ timeout: PUBLIC_TIMEOUT_MS }))
      expect(h.invoke).toHaveBeenNthCalledWith(2, 'sign-quote', expect.objectContaining({ body: { action: 'approval_view', token: TOKEN } }))
    } finally {
      vi.useRealTimers()
    }
  })
})
