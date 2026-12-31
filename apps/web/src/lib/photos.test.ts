import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BUCKET,
  createPhotoUpload,
  deletePhoto,
  groupByDay,
  listPhotos,
  type DayNote,
  PhotoError,
  type Photo,
  photoPath,
  saveDayNote,
  signedUrls,
  type UploadArgs,
} from './photos'

type TusOpts = {
  endpoint?: string
  chunkSize?: number
  uploadDataDuringCreation?: boolean
  storeFingerprintForResuming?: boolean
  metadata?: Record<string, string>
  headers?: Record<string, string>
  onBeforeRequest?: (req: { setHeader: (k: string, v: string) => void }) => Promise<void>
  onProgress?: (sent: number, total: number) => void
  onSuccess?: () => void
  onError?: (e: unknown) => void
  onShouldRetry?: (e: unknown, attempt: number, opts: unknown) => boolean
}

// 실제 HTTP 없이 TUS 호출을 가짜로 바꾼다. tusStart가 성공·실패를 정한다.
const h = vi.hoisted(() => {
  const calls: string[] = []
  const uploads: FakeUpload[] = []
  const tusStart = vi.fn<(u: FakeUpload) => void>()
  const tusAbort = vi.fn<(u: FakeUpload, terminate?: boolean) => Promise<void>>(async () => undefined)

  class FakeUpload {
    file: unknown
    options: TusOpts
    constructor(file: unknown, options: TusOpts) {
      this.file = file
      this.options = options
      uploads.push(this)
    }
    start() {
      calls.push('tus')
      tusStart(this)
    }
    abort(terminate?: boolean) {
      return tusAbort(this, terminate)
    }
  }

  type Op = [string, unknown[]]
  const log: { table: string; ops: Op[] }[] = []
  const reply = vi.fn<(table: string, ops: Op[]) => unknown>(() => ({ data: [{}], error: null }))
  const upload = vi.fn<(path: string, body: unknown, opts: unknown) => Promise<unknown>>(async () => {
    calls.push('thumb')
    return { data: {}, error: null }
  })
  const remove = vi.fn<(paths: string[]) => Promise<unknown>>(async () => {
    calls.push('remove')
    return { data: [], error: null }
  })
  const createSignedUrls = vi.fn<(paths: string[], ttl: number) => Promise<unknown>>(async () => ({ data: [], error: null }))
  const getSession = vi.fn(async (): Promise<unknown> => ({ data: { session: { access_token: 'TOKEN', user: { id: 'a' } } }, error: null }))

  // 표 호출은 체인으로 기록하고, await하면 reply가 정한 결과를 준다
  function builder(table: string) {
    const ops: Op[] = []
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'insert', 'update', 'delete', 'setHeader']) {
      b[m] = (...args: unknown[]) => {
        ops.push([m, args])
        if (m === 'insert' || m === 'update' || m === 'delete') calls.push(`${table}:${m}`)
        return b
      }
    }
    b.then = (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) => {
      log.push({ table, ops })
      return Promise.resolve(reply(table, ops)).then(ok, fail)
    }
    return b
  }

  const from = vi.fn((table: string) => builder(table))
  const storageHeader = vi.fn<(name: string, value: string) => void>()
  const storageFrom = vi.fn(() => ({ upload, remove, createSignedUrls, setHeader: storageHeader }))
  return { storageHeader, calls, uploads, tusStart, tusAbort, FakeUpload, log, reply, upload, remove, createSignedUrls, getSession, from, storageFrom }
})

vi.mock('tus-js-client', () => ({ Upload: h.FakeUpload }))
vi.mock('./supabase', () => ({
  supabase: { auth: { getSession: h.getSession }, from: h.from, storage: { from: h.storageFrom } },
}))

const ARGS: UploadArgs = {
  userId: 'a',
  tenantId: 't',
  consultId: 'c',
  id: 'p',
  full: new Blob(['full']),
  thumb: new Blob(['thumb']),
  width: 2000,
  height: 1500,
  onProgress: vi.fn(),
}
const FULL = 't/c/p.jpg'
const THUMB = 't/c/p.thumb.jpg'

// TUS 오류 모양: originalResponse.getStatus()로 상태를 본다
function tusError(status: number): Error {
  return Object.assign(new Error(`response code: ${status}`), { originalResponse: { getStatus: () => status } })
}

// 마지막으로 넣은 사진 행
function insertedRow(): { id: string } {
  const op = h.log.flatMap((l) => l.ops).filter(([name]) => name === 'insert').at(-1)
  return op?.[1][0] as { id: string }
}

// 표 응답 한 번 설정(표 이름으로 나눈다)
// 표 응답 기본값: 조회(select)는 행 없음, 넣기·고치기·지우기는 성공
function defaultReply(ops: [string, unknown[]][]): unknown {
  return ops[0]?.[0] === 'select' ? { data: [], error: null } : { data: [{}], error: null }
}

// 표 응답 한 번 설정(조회는 기본값 그대로)
function dbReply(table: string, result: unknown): void {
  h.reply.mockImplementation((t, ops) => (t === table && ops[0]?.[0] !== 'select' ? result : defaultReply(ops)))
}

beforeEach(() => {
  h.calls.length = 0
  h.uploads.length = 0
  h.log.length = 0
  h.storageHeader.mockReset()
  h.tusStart.mockReset().mockImplementation((u) => u.options.onSuccess?.())
  h.tusAbort.mockReset().mockResolvedValue(undefined)
  h.reply.mockReset().mockImplementation((_t, ops) => defaultReply(ops))
  h.upload.mockReset().mockImplementation(async () => {
    h.calls.push('thumb')
    return { data: {}, error: null }
  })
  h.remove.mockReset().mockImplementation(async () => {
    h.calls.push('remove')
    return { data: [], error: null }
  })
  h.createSignedUrls.mockReset().mockResolvedValue({ data: [], error: null })
  h.getSession.mockReset().mockResolvedValue({ data: { session: { access_token: 'TOKEN', user: { id: 'a' } } }, error: null })
  vi.mocked(ARGS.onProgress).mockClear()
})

describe('photoPath', () => {
  it('원본은 .jpg, 작은 그림은 .thumb.jpg', () => {
    expect(photoPath('t', 'c', 'p')).toBe('t/c/p.jpg')
    expect(photoPath('t', 'c', 'p', true)).toBe('t/c/p.thumb.jpg')
  })
})

describe('createPhotoUpload 올리기', () => {
  it('큰 그림(TUS) → 작은 그림 → 행 넣기 순서로 올린다', async () => {
    await createPhotoUpload(ARGS).start()

    expect(h.calls).toEqual(['tus', 'thumb', 'consult_photos:insert'])
    expect(h.uploads[0].file).toBe(ARGS.full)
    expect(h.upload).toHaveBeenCalledWith(THUMB, ARGS.thumb, { contentType: 'image/jpeg', upsert: false, headers: { Authorization: 'Bearer TOKEN' } })
    const row = h.log.find((l) => l.table === 'consult_photos')?.ops[0]
    expect(row).toEqual(['insert', [{ id: 'p', consult_id: 'c', width: 2000, height: 1500 }]])
  })

  it('TUS 설정: 6MB 조각, 만들 때 데이터 함께, 지문 저장 안 함, 메타데이터', async () => {
    await createPhotoUpload(ARGS).start()

    const opts = h.uploads[0].options
    expect(opts.endpoint).toMatch(/\/storage\/v1\/upload\/resumable$/)
    expect(opts.chunkSize).toBe(6291456)
    expect(opts.uploadDataDuringCreation).toBe(true)
    expect(opts.storeFingerprintForResuming).toBe(false)
    expect(opts.metadata).toEqual({ bucketName: BUCKET, objectName: FULL, contentType: 'image/jpeg' })
    expect(opts.headers?.['x-upsert']).toBeUndefined()
  })

  it('요청 직전에 현재 세션 토큰을 authorization에 넣는다', async () => {
    h.tusStart.mockImplementationOnce(() => undefined)
    const running = createPhotoUpload(ARGS).start()
    const setHeader = vi.fn()
    await h.uploads[0].options.onBeforeRequest?.({ setHeader })
    expect(setHeader).toHaveBeenCalledWith('authorization', 'Bearer TOKEN')

    h.getSession.mockResolvedValueOnce({ data: { session: { access_token: 'NEW', user: { id: 'a' } } }, error: null })
    await h.uploads[0].options.onBeforeRequest?.({ setHeader })
    expect(setHeader).toHaveBeenLastCalledWith('authorization', 'Bearer NEW')
    h.uploads[0].options.onSuccess?.()
    await running
  })

  it('진행률은 큰 그림 올리기의 백분율로 알린다', async () => {
    h.tusStart.mockImplementationOnce((u) => {
      u.options.onProgress?.(50, 200)
      u.options.onSuccess?.()
    })
    await createPhotoUpload(ARGS).start()
    expect(ARGS.onProgress).toHaveBeenCalledWith(25)
  })

  it('큰 그림이 실패한 뒤 start를 다시 부르면 같은 TUS 객체의 start를 부른다', async () => {
    h.tusStart.mockImplementationOnce((u) => u.options.onError?.(new Error('net')))
    const handle = createPhotoUpload(ARGS)

    await expect(handle.start()).rejects.toMatchObject({ code: 'network', retryable: true })
    await handle.start()

    expect(h.uploads).toHaveLength(1)
    expect(h.tusStart).toHaveBeenCalledTimes(2)
    expect(h.tusStart.mock.calls[0][0]).toBe(h.tusStart.mock.calls[1][0])
    expect(h.log.some((l) => l.table === 'consult_photos')).toBe(true)
  })

  it('큰 그림이 이미 있으면(TUS 409) 성공으로 보고 계속한다', async () => {
    h.tusStart.mockImplementationOnce((u) => u.options.onError?.(tusError(409)))
    await createPhotoUpload(ARGS).start()
    expect(h.upload).toHaveBeenCalled()
    expect(h.log.some((l) => l.table === 'consult_photos')).toBe(true)
  })

  it('작은 그림이 이미 있으면(statusCode 409) 성공으로 보고 계속한다', async () => {
    h.upload.mockResolvedValueOnce({ data: null, error: { statusCode: '409', message: 'The resource already exists' } })
    await createPhotoUpload(ARGS).start()
    expect(h.log.some((l) => l.table === 'consult_photos')).toBe(true)
  })

  it('행이 이미 있으면(23505) 성공이다', async () => {
    dbReply('consult_photos', { data: null, error: { code: '23505', message: 'duplicate key' } })
    await expect(createPhotoUpload(ARGS).start()).resolves.toBeUndefined()
  })

  it('이미 올린 큰 그림과 작은 그림은 다시 시도할 때 다시 올리지 않는다', async () => {
    dbReply('consult_photos', { data: null, error: { message: 'TypeError: fetch failed' } })
    const handle = createPhotoUpload(ARGS)
    await expect(handle.start()).rejects.toMatchObject({ code: 'network' })
    dbReply('consult_photos', { data: [{}], error: null })
    await handle.start()
    expect(h.tusStart).toHaveBeenCalledTimes(1)
    expect(h.upload).toHaveBeenCalledTimes(1)
  })

  it('종료된 상담이면 consult_closed, 두 파일을 지우고 다시 시도하지 않는다', async () => {
    dbReply('consult_photos', { data: null, error: { code: 'P0001', message: 'consult_closed' } })
    const err = await createPhotoUpload(ARGS).start().catch((e: unknown) => e)

    expect(err).toBeInstanceOf(PhotoError)
    expect(err).toMatchObject({ code: 'consult_closed', retryable: false })
    expect(h.remove).toHaveBeenCalledWith([FULL, THUMB])
  })

  it('보존 기간이 지난 상담의 AS 사진은 retention_expired, 두 파일을 지우고 다시 시도하지 않는다', async () => {
    dbReply('consult_photos', { data: null, error: { code: 'P0001', message: 'retention_expired' } })
    await expect(createPhotoUpload(ARGS).start()).rejects.toMatchObject({ code: 'retention_expired', retryable: false })
    expect(h.remove).toHaveBeenCalledWith([FULL, THUMB])
  })

  it('100장을 넘으면 photo_limit, 권한이 없으면 42501: 파일을 지우고 다시 시도하지 않는다', async () => {
    dbReply('consult_photos', { data: null, error: { code: 'P0001', message: 'photo_limit' } })
    await expect(createPhotoUpload(ARGS).start()).rejects.toMatchObject({ code: 'photo_limit', retryable: false })
    expect(h.remove).toHaveBeenCalledWith([FULL, THUMB])

    h.remove.mockClear()
    dbReply('consult_photos', { data: null, error: { code: '42501', message: 'new row violates row-level security policy' } })
    await expect(createPhotoUpload(ARGS).start()).rejects.toMatchObject({ code: 'forbidden', retryable: false })
    expect(h.remove).toHaveBeenCalledWith([FULL, THUMB])
  })

  it('큰 그림 올리기가 정책 거부(403)면 forbidden이고 파일을 지운다', async () => {
    h.tusStart.mockImplementationOnce((u) => u.options.onError?.(tusError(403)))
    await expect(createPhotoUpload(ARGS).start()).rejects.toMatchObject({ code: 'forbidden', retryable: false })
    expect(h.remove).toHaveBeenCalledWith([FULL, THUMB])
  })

  it('작은 그림 올리기가 정책 거부(statusCode 403)면 forbidden이고 먼저 올라간 파일을 지운다', async () => {
    h.upload.mockResolvedValueOnce({ data: null, error: { statusCode: '403', message: 'new row violates row-level security policy' } })
    await expect(createPhotoUpload(ARGS).start()).rejects.toMatchObject({ code: 'forbidden', retryable: false })
    expect(h.remove).toHaveBeenCalledWith([FULL, THUMB])
  })

  it('연결이 끊기면(코드 없는 오류) network이고 재시도 가능하며 파일을 지우지 않는다', async () => {
    h.tusStart.mockImplementationOnce((u) => u.options.onError?.(new Error('network')))
    await expect(createPhotoUpload(ARGS).start()).rejects.toMatchObject({ code: 'network', retryable: true })
    expect(h.remove).not.toHaveBeenCalled()
  })

  it('abort하면 진행 중인 start가 재시도 가능한 aborted로 끝난다', async () => {
    h.tusStart.mockImplementationOnce(() => undefined)
    const handle = createPhotoUpload(ARGS)
    const running = handle.start()
    await handle.abort()
    await expect(running).rejects.toMatchObject({ code: 'aborted', retryable: true })
    expect(h.tusAbort).toHaveBeenCalledWith(h.uploads[0], false)
  })
})

describe('최종 실패의 파일 보존과 재시도 판정 (검토 1차)', () => {
  it('행 넣기가 장수 초과로 실패해도 행이 이미 있으면(응답을 잃은 첫 넣기) 성공이고 파일을 지우지 않는다', async () => {
    h.reply.mockImplementation((_t, ops) =>
      ops[0]?.[0] === 'select' ? { data: [{ id: 'p' }], error: null } : { data: null, error: { code: 'P0001', message: 'photo_limit' } },
    )
    await expect(createPhotoUpload(ARGS).start()).resolves.toBeUndefined()
    expect(h.remove).not.toHaveBeenCalled()
  })

  it('최종 행 오류 뒤 조회가 실패하면 재시도 가능한 오류이고 파일을 지우지 않는다', async () => {
    h.reply.mockImplementation((_t, ops) =>
      ops[0]?.[0] === 'select' ? { data: null, error: { code: '57014', message: 'timeout' } } : { data: null, error: { code: 'P0001', message: 'photo_limit' } },
    )
    await expect(createPhotoUpload(ARGS).start()).rejects.toMatchObject({ retryable: true })
    expect(h.remove).not.toHaveBeenCalled()
  })

  it.each(['55P03', '40P01', '40001', '57014'])('행 넣기 오류 %s(잠금·교착·직렬화·시간 초과)는 재시도 가능이고 파일을 지우지 않는다', async (code) => {
    dbReply('consult_photos', { data: null, error: { code, message: 'retryable' } })
    await expect(createPhotoUpload(ARGS).start()).rejects.toMatchObject({ retryable: true })
    expect(h.remove).not.toHaveBeenCalled()
  })

  it.each([401, 408, 423, 429, 500])('큰 그림 TUS %i는 재시도 가능한 network이고 파일을 지우지 않는다', async (status) => {
    h.tusStart.mockImplementationOnce((u) => u.options.onError?.(tusError(status)))
    await expect(createPhotoUpload(ARGS).start()).rejects.toMatchObject({ code: 'network', retryable: true })
    expect(h.remove).not.toHaveBeenCalled()
  })

  it.each([413, 415])('큰 그림 TUS %i는 unsupported_image 최종 오류이고 파일을 지운다', async (status) => {
    h.tusStart.mockImplementationOnce((u) => u.options.onError?.(tusError(status)))
    await expect(createPhotoUpload(ARGS).start()).rejects.toMatchObject({ code: 'unsupported_image', retryable: false })
    expect(h.remove).toHaveBeenCalledWith([FULL, THUMB])
  })

  it('작은 그림 statusCode 415는 unsupported_image 최종 오류다', async () => {
    h.upload.mockResolvedValueOnce({ data: null, error: { statusCode: '415', message: 'mime' } })
    await expect(createPhotoUpload(ARGS).start()).rejects.toMatchObject({ code: 'unsupported_image', retryable: false })
    expect(h.remove).toHaveBeenCalledWith([FULL, THUMB])
  })

  it('작은 그림 statusCode 500은 재시도 가능한 network이다', async () => {
    h.upload.mockResolvedValueOnce({ data: null, error: { statusCode: '500', message: 'boom' } })
    await expect(createPhotoUpload(ARGS).start()).rejects.toMatchObject({ code: 'network', retryable: true })
    expect(h.remove).not.toHaveBeenCalled()
  })

  describe('onShouldRetry', () => {
    // 판정은 올리는 중의 것을 본다(실행이 끝난 뒤에는 무조건 재시도하지 않는다)
    async function opts(): Promise<TusOpts> {
      h.tusStart.mockImplementationOnce(() => undefined)
      void createPhotoUpload(ARGS).start()
      return h.uploads[0].options
    }

    it('취소가 끝난 뒤에는 재시도하지 않는다', async () => {
      h.tusStart.mockImplementationOnce(() => undefined)
      const handle = createPhotoUpload(ARGS)
      const running = handle.start().catch((e: unknown) => e)
      await handle.discard()
      await running
      expect(h.uploads[0].options.onShouldRetry?.(tusError(500), 0, {})).toBe(false)
    })

    it.each([409, 403, 413, 415])('최종 상태 %i는 재시도하지 않는다', async (status) => {
      expect((await opts()).onShouldRetry?.(tusError(status), 0, {})).toBe(false)
    })

    it.each([423, 500])('서버 재시도 대상 %i는 라이브러리 기본대로 재시도한다', async (status) => {
      expect((await opts()).onShouldRetry?.(tusError(status), 0, {})).toBe(true)
    })

    it.each([401, 408, 429])('그 밖의 4xx %i는 라이브러리 기본대로 재시도하지 않는다(화면에는 재시도 가능한 network로 나온다)', async (status) => {
      expect((await opts()).onShouldRetry?.(tusError(status), 0, {})).toBe(false)
    })

    it('오프라인이면 재시도하지 않는다(기본 동작 유지)', async () => {
      vi.stubGlobal('navigator', { onLine: false })
      try {
        expect((await opts()).onShouldRetry?.(tusError(500), 0, {})).toBe(false)
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })

  it('start가 도는 중에 다시 부르면 같은 실행을 기다리고, 새 체인을 시작하지 않는다', async () => {
    h.tusStart.mockImplementationOnce(() => undefined)
    const handle = createPhotoUpload(ARGS)
    const first = handle.start()
    const second = handle.start()
    expect(h.tusStart).toHaveBeenCalledTimes(1)

    h.uploads[0].options.onSuccess?.()
    await expect(Promise.all([first, second])).resolves.toEqual([undefined, undefined])
    expect(h.log.filter((l) => l.table === 'consult_photos')).toHaveLength(1)
  })

  it('작은 그림 올리는 중에 abort하면 행을 넣지 않고, 다시 start하면 이어서 넣는다', async () => {
    const handle = createPhotoUpload(ARGS)
    h.upload.mockImplementationOnce(async () => {
      h.calls.push('thumb')
      await handle.abort()
      return { data: {}, error: null }
    })
    await expect(handle.start()).rejects.toMatchObject({ code: 'aborted', retryable: true })
    expect(h.log.some((l) => l.table === 'consult_photos')).toBe(false)

    await expect(handle.start()).resolves.toBeUndefined()
    expect(h.log.some((l) => l.table === 'consult_photos')).toBe(true)
  })
})

describe('중단 직후 다시 시작과 저장소 취소 실패 (검토 2차)', () => {
  it('전체 올리기 중 abort한 뒤 바로 start하면, 이전 실행이 끝난 뒤 새로 올려 행을 한 번 넣는다', async () => {
    h.tusStart.mockImplementationOnce(() => undefined)
    const handle = createPhotoUpload(ARGS)
    const first = handle.start().catch((e: unknown) => e)
    await handle.abort()
    const second = handle.start()

    await expect(first).resolves.toMatchObject({ code: 'aborted', retryable: true })
    await expect(second).resolves.toBeUndefined()
    expect(h.tusStart).toHaveBeenCalledTimes(2)
    expect(h.log.filter((l) => l.table === 'consult_photos')).toHaveLength(1)
  })

  it('작은 그림 올리는 중 abort한 뒤 바로 start하면, 이전 실행이 끝난 뒤 행을 한 번 넣는다', async () => {
    const handle = createPhotoUpload(ARGS)
    let second: Promise<void> | undefined
    h.upload.mockImplementationOnce(async () => {
      h.calls.push('thumb')
      await handle.abort()
      second = handle.start()
      return { data: {}, error: null }
    })
    const first = handle.start().catch((e: unknown) => e)

    await expect(first).resolves.toMatchObject({ code: 'aborted', retryable: true })
    await expect(second).resolves.toBeUndefined()
    expect(h.log.filter((l) => l.table === 'consult_photos')).toHaveLength(1)
  })

  it('저장소 취소가 실패해도 대기 중인 start는 aborted로 끝나고 abort도 실패하지 않는다', async () => {
    h.tusStart.mockImplementationOnce(() => undefined)
    h.tusAbort.mockRejectedValueOnce(new Error('cancel failed'))
    const handle = createPhotoUpload(ARGS)
    const first = handle.start().catch((e: unknown) => e)

    await expect(handle.abort()).resolves.toBeUndefined()
    await expect(first).resolves.toMatchObject({ code: 'aborted', retryable: true })
  })
})

describe('discard 취소한 사진의 파일 정리', () => {
  it('작은 그림을 올리는 중이면 그 요청이 끝난 뒤에 두 파일을 지우고 행은 넣지 않는다', async () => {
    let finishThumb = (): void => undefined
    h.upload.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishThumb = () => resolve({ data: {}, error: null })
        }),
    )
    const handle = createPhotoUpload(ARGS)
    const first = handle.start().catch((e: unknown) => e)
    await vi.waitFor(() => expect(h.upload).toHaveBeenCalled())

    const discarded = handle.discard()
    await new Promise((r) => setTimeout(r, 0))
    expect(h.remove).not.toHaveBeenCalled()

    finishThumb()
    await discarded
    await expect(first).resolves.toMatchObject({ code: 'aborted' })
    expect(h.remove).toHaveBeenCalledWith([FULL, THUMB])
    expect(h.log.filter((l) => l.table === 'consult_photos')).toHaveLength(0)
  })

  it('한 번도 시작하지 않았으면 저장소를 부르지 않는다', async () => {
    await createPhotoUpload(ARGS).discard()
    expect(h.remove).not.toHaveBeenCalled()
  })
})

describe('deletePhoto 지우기', () => {
  it('행을 먼저 지우고 두 파일을 지운다', async () => {
    await deletePhoto('t', 'c', 'p')
    expect(h.calls).toEqual(['consult_photos:delete', 'remove'])
    expect(h.remove).toHaveBeenCalledWith([FULL, THUMB])
  })

  it('행이 0개면 forbidden이고 파일을 지우지 않는다', async () => {
    dbReply('consult_photos', { data: [], error: null })
    await expect(deletePhoto('t', 'c', 'p')).rejects.toMatchObject({ code: 'forbidden', retryable: false })
    expect(h.remove).not.toHaveBeenCalled()
  })

  it('종료된 상담이면 consult_closed이고 파일을 지우지 않는다', async () => {
    dbReply('consult_photos', { data: null, error: { code: 'P0001', message: 'consult_closed' } })
    await expect(deletePhoto('t', 'c', 'p')).rejects.toMatchObject({ code: 'consult_closed' })
    expect(h.remove).not.toHaveBeenCalled()
  })

  it('파일 지우기가 실패해도 무시한다', async () => {
    h.remove.mockResolvedValueOnce({ data: null, error: { message: 'boom' } })
    await expect(deletePhoto('t', 'c', 'p')).resolves.toBeUndefined()
  })
})

describe('saveDayNote 메모', () => {
  it('이전 메모가 없으면 넣고, 앞뒤 공백을 지운다', async () => {
    const result = await saveDayNote('c', '2026-12-14', '  \n메모 \t', null)
    expect(result).toBe('ok')
    expect(h.log.find((l) => l.table === 'consult_photo_notes')?.ops[0]).toEqual([
      'insert',
      [{ consult_id: 'c', day: '2026-12-14', memo: '메모' }],
    ])
  })

  it('이전 메모가 있으면 버전을 맞춰 고친다', async () => {
    await saveDayNote('c', '2026-12-14', '고침', { day: '2026-12-14', memo: '이전', version: 3 })
    const ops = h.log.find((l) => l.table === 'consult_photo_notes')?.ops ?? []
    expect(ops).toContainEqual(['update', [{ memo: '고침' }]])
    expect(ops).toContainEqual(['eq', ['version', 3]])
  })

  it('빈 글이면 버전을 맞춰 지운다', async () => {
    const result = await saveDayNote('c', '2026-12-14', ' \n ', { day: '2026-12-14', memo: '이전', version: 2 })
    expect(result).toBe('ok')
    const ops = h.log.find((l) => l.table === 'consult_photo_notes')?.ops ?? []
    expect(ops[0][0]).toBe('delete')
    expect(ops).toContainEqual(['eq', ['version', 2]])
  })

  it('빈 글이고 이전 메모도 없으면 아무 것도 보내지 않는다', async () => {
    expect(await saveDayNote('c', '2026-12-14', '  ', null)).toBe('ok')
    expect(h.log).toHaveLength(0)
  })

  it('0행이면 conflict', async () => {
    dbReply('consult_photo_notes', { data: [], error: null })
    expect(await saveDayNote('c', '2026-12-14', '고침', { day: '2026-12-14', memo: '이전', version: 1 })).toBe('conflict')
  })

  it('넣기에서 23505면 conflict', async () => {
    dbReply('consult_photo_notes', { data: null, error: { code: '23505', message: 'duplicate key' } })
    expect(await saveDayNote('c', '2026-12-14', '글', null)).toBe('conflict')
  })

  it('DB가 conflict를 알리면 conflict', async () => {
    dbReply('consult_photo_notes', { data: null, error: { code: 'P0001', message: 'conflict' } })
    expect(await saveDayNote('c', '2026-12-14', '글', { day: '2026-12-14', memo: '이전', version: 1 })).toBe('conflict')
  })
})

describe('groupByDay 묶기', () => {
  const photo = (id: string, day: string, createdAt: string): Photo => ({ id, day, width: 1, height: 1, createdBy: 'u', createdAt })

  it('날짜는 최신 먼저, 날짜 안은 올린 순, 메모는 맞는 날짜에 붙는다', () => {
    const photos = [
      photo('a', '2026-12-13', '2026-12-13T10:00:00+09:00'),
      photo('b', '2026-12-14', '2026-12-14T09:00:00+09:00'),
      photo('c', '2026-12-13', '2026-12-13T09:00:00+09:00'),
    ]
    const notes: DayNote[] = [{ day: '2026-12-13', memo: '메모', version: 2 }]

    const groups = groupByDay(photos, notes)

    expect(groups.map((g) => g.day)).toEqual(['2026-12-14', '2026-12-13'])
    expect(groups[0].note).toBeNull()
    expect(groups[0].photos.map((p) => p.id)).toEqual(['b'])
    expect(groups[1].note).toEqual({ day: '2026-12-13', memo: '메모', version: 2 })
    expect(groups[1].photos.map((p) => p.id)).toEqual(['c', 'a'])
  })
})

describe('listPhotos와 signedUrls', () => {
  it('사진과 메모를 읽어 화면용 이름으로 바꾼다', async () => {
    h.reply.mockImplementation((table: string) =>
      table === 'consult_photos'
        ? { data: [{ id: 'p', day: '2026-12-14', width: 2000, height: 1500, created_by: 'u', created_at: '2026-12-14T00:00:00Z' }], error: null }
        : { data: [{ day: '2026-12-14', memo: '메모', version: 1 }], error: null },
    )
    const result = await listPhotos('c')
    expect(result.photos).toEqual([{ id: 'p', day: '2026-12-14', width: 2000, height: 1500, createdBy: 'u', createdAt: '2026-12-14T00:00:00Z' }])
    expect(result.notes).toEqual([{ day: '2026-12-14', memo: '메모', version: 1 }])
  })

  it('서명 주소는 3600초로 만든다', async () => {
    h.createSignedUrls.mockResolvedValueOnce({ data: [{ path: FULL, signedUrl: 'U1', error: null }], error: null })
    const urls = await signedUrls([FULL])
    expect(h.createSignedUrls).toHaveBeenCalledWith([FULL], 3600)
    expect(urls.get(FULL)).toBe('U1')
  })
})

describe('createPhotoUpload 오래된 파일', () => {
  it('올린 지 오래된 파일은 지우고 새로 올린 뒤 행을 넣는다(파기가 지웠을 수 있다)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    h.reply.mockImplementationOnce(() => ({ data: null, error: { message: 'offline' } }))
    const handle = createPhotoUpload(ARGS)
    await expect(handle.start()).rejects.toMatchObject({ retryable: true })
    vi.setSystemTime(Date.now() + 21 * 3_600_000)
    h.calls.length = 0
    await handle.start()
    expect(h.calls).toEqual(['remove', 'tus', 'thumb', 'consult_photos:insert'])
    // 파기가 앞서 뽑은 옛 경로와 겹치지 않게 새 id·경로를 쓴다
    const row = insertedRow()
    expect(row.id).not.toBe(ARGS.id)
    expect(h.upload.mock.calls.at(-1)?.[0]).toContain(String(row.id))
    vi.useRealTimers()
  })

  it('응답을 잃은 넣기가 이미 들어갔으면 오래돼도 새로 올리지 않고 성공이다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    h.reply.mockImplementationOnce(() => ({ data: null, error: { message: 'offline' } }))
    const handle = createPhotoUpload(ARGS)
    await expect(handle.start()).rejects.toMatchObject({ retryable: true })
    vi.setSystemTime(Date.now() + 21 * 3_600_000)
    h.calls.length = 0
    h.reply.mockImplementation(() => ({ data: [{ id: ARGS.id }], error: null }))
    await handle.start()
    expect(h.calls).toEqual([])
    vi.useRealTimers()
  })

  it('오래된 파일을 버리는 사이 중단되면 지우거나 새로 올리지 않는다(다음 계정의 세션으로 보내지 않는다)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    h.reply.mockImplementationOnce(() => ({ data: null, error: { message: 'offline' } }))
    const handle = createPhotoUpload(ARGS)
    await expect(handle.start()).rejects.toMatchObject({ retryable: true })
    vi.setSystemTime(Date.now() + 21 * 3_600_000)
    h.calls.length = 0
    // 행이 있는지 묻는 동안 로그아웃이 올리기를 중단한다
    h.reply.mockImplementationOnce(() => {
      void handle.abort()
      return { data: [], error: null }
    })
    await expect(handle.start()).rejects.toMatchObject({ code: 'aborted' })
    expect(h.calls).toEqual([])
    vi.useRealTimers()
  })

  it('앱이 알기 전에 로그인 계정이 바뀌었으면 지우거나 새로 올리지 않는다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const as = (id: string) => ({ data: { session: { access_token: 'TOKEN', user: { id } } }, error: null })
    h.getSession.mockResolvedValue(as('a'))
    h.reply.mockImplementationOnce(() => ({ data: null, error: { message: 'offline' } }))
    const handle = createPhotoUpload(ARGS)
    await expect(handle.start()).rejects.toMatchObject({ retryable: true })
    vi.setSystemTime(Date.now() + 21 * 3_600_000)
    h.calls.length = 0
    h.reply.mockImplementationOnce(() => {
      h.getSession.mockResolvedValue(as('b'))
      return { data: [], error: null }
    })
    await expect(handle.start()).rejects.toMatchObject({ code: 'aborted' })
    expect(h.calls).toEqual([])
    vi.useRealTimers()
  })

  it('확인한 세션의 토큰을 요청마다 직접 싣는다(SDK가 그 사이 바뀐 계정의 토큰을 꺼내지 못한다)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    h.getSession.mockResolvedValue({ data: { session: { access_token: 'A', user: { id: 'a' } } }, error: null })
    h.reply.mockImplementationOnce(() => ({ data: null, error: { message: 'offline' } }))
    const handle = createPhotoUpload(ARGS)
    await expect(handle.start()).rejects.toMatchObject({ retryable: true })
    vi.setSystemTime(Date.now() + 21 * 3_600_000)
    await handle.start() // 조회 → 옛 파일 삭제 → 새로 올리기 → 행 넣기

    const sent = h.upload.mock.calls.map((c) => (c[2] as { headers?: Record<string, string> }).headers?.Authorization)
    expect(sent).toEqual(['Bearer A', 'Bearer A'])
    expect(h.log.map((l) => l.ops.find(([name]) => name === 'setHeader')?.[1])).toEqual(h.log.map(() => ['Authorization', 'Bearer A']))
    expect(h.storageHeader).toHaveBeenCalledWith('Authorization', 'Bearer A')
    vi.useRealTimers()
  })

  it('사진을 고른 계정의 세션이 아니면 처음부터 보내지 않는다(줄이는 사이 계정이 바뀜)', async () => {
    h.getSession.mockResolvedValue({ data: { session: { access_token: 'B', user: { id: 'b' } } }, error: null })
    await expect(createPhotoUpload(ARGS).start()).rejects.toMatchObject({ code: 'aborted' })
    await expect(h.uploads[0].options.onBeforeRequest?.({ setHeader: vi.fn() })).rejects.toMatchObject({ code: 'aborted' })
    expect(h.upload).not.toHaveBeenCalled()
    expect(h.log).toEqual([])
  })

  it('세션을 잠깐 못 읽으면 연결 오류이고, 돌아오면 같은 작업으로 올린다', async () => {
    h.getSession.mockResolvedValueOnce({ data: { session: null }, error: { message: 'offline' } })
    const handle = createPhotoUpload(ARGS)
    await expect(handle.start()).rejects.toMatchObject({ code: 'network', retryable: true })
    await expect(handle.start()).resolves.toBeUndefined()
    expect(h.upload).toHaveBeenCalledTimes(1)
  })

  it('세션을 기다리는 사이 취소하면 큰 그림을 보내지 않는다', async () => {
    h.tusStart.mockImplementationOnce(() => undefined)
    let release: (v: unknown) => void = () => undefined
    h.getSession.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
    const handle = createPhotoUpload(ARGS)
    const running = handle.start().catch((e: unknown) => e)
    const setHeader = vi.fn()
    const sending = h.uploads[0].options.onBeforeRequest?.({ setHeader })
    await handle.discard()
    release({ data: { session: { access_token: 'TOKEN', user: { id: 'a' } } }, error: null })

    await expect(sending).rejects.toMatchObject({ code: 'aborted' })
    expect(setHeader).not.toHaveBeenCalled()
    await expect(running).resolves.toMatchObject({ code: 'aborted' })
  })

  it('취소가 끝난 뒤 늦게 불린 요청은 보내지 않는다(첫 조각을 읽는 중 취소)', async () => {
    h.tusStart.mockImplementationOnce(() => undefined)
    const handle = createPhotoUpload(ARGS)
    const running = handle.start().catch((e: unknown) => e)
    await handle.discard()
    await running
    const setHeader = vi.fn()

    await expect(h.uploads[0].options.onBeforeRequest?.({ setHeader })).rejects.toMatchObject({ code: 'aborted' })
    expect(setHeader).not.toHaveBeenCalled()
  })

  it('큰 그림을 보내는 중에 계정이 바뀌면 다음 조각을 보내지 않는다', async () => {
    const as = (id: string) => ({ data: { session: { access_token: 'TOKEN', user: { id } } }, error: null })
    h.getSession.mockResolvedValue(as('a'))
    h.tusStart.mockImplementationOnce(() => undefined)
    const running = createPhotoUpload(ARGS).start().catch((e: unknown) => e)
    const setHeader = vi.fn()
    await h.uploads[0].options.onBeforeRequest?.({ setHeader })
    expect(setHeader).toHaveBeenCalledTimes(1)
    h.getSession.mockResolvedValue(as('b'))
    await expect(h.uploads[0].options.onBeforeRequest?.({ setHeader })).rejects.toMatchObject({ code: 'aborted' })
    expect(setHeader).toHaveBeenCalledTimes(1)
    h.uploads[0].options.onError?.(new Error('aborted'))
    await running
  })

  it('서버가 파일이 오래됐다고 거절하면 지우고, 다시 시도할 때 새로 올린다', async () => {
    h.reply.mockImplementationOnce(() => ({ data: null, error: { code: 'P0001', message: 'photo_file_stale' } }))
    const handle = createPhotoUpload(ARGS)
    await expect(handle.start()).rejects.toMatchObject({ retryable: true })
    expect(h.calls.at(-1)).toBe('remove')
    h.calls.length = 0
    await handle.start()
    expect(h.calls).toEqual(['tus', 'thumb', 'consult_photos:insert'])
    expect(insertedRow().id).not.toBe(ARGS.id)
  })
})
