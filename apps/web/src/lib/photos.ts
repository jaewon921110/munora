import { Upload } from 'tus-js-client'
import { supabase } from './supabase'

// 현장 사진 저장소·표 호출. 올리기는 브라우저가 저장소에 직접 보내고, 행 넣기가 마지막이다. 권한은 RLS와 저장소 정책이 막는다.

export const BUCKET = 'consult-photos'
const CHUNK_SIZE = 6291456 // 6MB 고정 조각(TUS 이어받기 실측 기준)
const RETRY_DELAYS = [0, 3000, 5000, 10000, 20000]
const URL_TTL = 3600

export interface Photo { id: string; day: string; width: number; height: number; createdBy: string; createdAt: string; serviceId?: string }
export interface DayNote { day: string; memo: string; version: number }
export interface DayGroup { day: string; note: DayNote | null; photos: Photo[] }

// 화면이 messageFor로 안내 문구를 고르도록 code를 메시지로 둔다. retryable이 false면 같은 사진은 다시 올리지 않는다.
export class PhotoError extends Error {
  code: string
  retryable: boolean
  constructor(code: string, retryable: boolean) {
    super(code)
    this.code = code
    this.retryable = retryable
  }
}

export interface UploadArgs {
  // 사진을 고른 사용자. 이 사람의 세션으로만 보낸다
  userId: string
  tenantId: string
  consultId: string
  id: string
  full: Blob
  thumb: Blob
  width: number
  height: number
  // AS 이력에 붙이는 사진
  serviceId?: string
  onProgress: (percent: number) => void
}
export interface UploadHandle {
  start(): Promise<void> // 다시 부르면 이어 올린다
  abort(): Promise<void>
  discard(): Promise<void> // 사용자가 취소: 멈추고 올라간 파일을 지운다
}

// 저장소 경로: {tenant}/{consult}/{id}.jpg, 작은 그림은 .thumb.jpg
export function photoPath(tenantId: string, consultId: string, id: string, thumb = false): string {
  return `${tenantId}/${consultId}/${id}${thumb ? '.thumb' : ''}.jpg`
}

// TUS 오류의 HTTP 상태(없으면 undefined)
function tusStatus(e: unknown): number | undefined {
  return (e as { originalResponse?: { getStatus(): number } | null })?.originalResponse?.getStatus()
}

// 표 오류를 화면용 PhotoError로 옮긴다. 본문 메시지(consult_closed 등)와 SQLSTATE를 본다. 코드 없는 오류는 연결 끊김이다.
function dbError(error: { code?: string; message?: string }): PhotoError {
  if (error.message === 'consult_closed') return new PhotoError('consult_closed', false)
  if (error.message === 'photo_limit') return new PhotoError('photo_limit', false)
  if (error.message === 'retention_expired') return new PhotoError('retention_expired', false)
  if (error.code === '42501') return new PhotoError('forbidden', false)
  if (error.code === undefined) return new PhotoError('network', true)
  // 잠금·교착·직렬화·시간 초과 등은 다시 시도한다. 최종 오류는 위 셋뿐이다.
  return new PhotoError('internal', true)
}

// 저장소 오류의 statusCode("409", "403" 같은 문자열)
function storageCode(error: unknown): string {
  return String((error as { statusCode?: unknown }).statusCode)
}

// 사진 파일 두 개를 지운다. 올린 본인은 행 없는 파일을 지울 수 있다. 실패는 무시한다.
// auth를 주면 SDK의 현재 세션이 아니라 그 토큰으로 지운다.
async function removeFiles(tenantId: string, consultId: string, id: string, auth?: string): Promise<void> {
  try {
    const bucket = supabase.storage.from(BUCKET)
    if (auth !== undefined) bucket.setHeader('Authorization', auth)
    await bucket.remove([photoPath(tenantId, consultId, id), photoPath(tenantId, consultId, id, true)])
  } catch {
    // 지우지 못한 파일은 올린 본인이 나중에 다시 지울 수 있다
  }
}

// 파기(pnpm purge)는 하루 지난 행 없는 파일을 지우고, 서버는 23시간 지난 파일에 행을 달지 않는다. 그 전에 새로 올린다.
const FILE_KEEP_MS = 20 * 60 * 60 * 1000

// 사진 한 장을 올린다: 큰 그림(TUS) → 작은 그림 → 행. 끝난 단계는 다시 시도할 때 건너뛴다.
export function createPhotoUpload(args: UploadArgs): UploadHandle {
  // 행과 파일 경로의 id. 오래된 파일을 버리고 다시 올릴 때 새로 뽑는다
  let id = args.id
  let tus: Upload | null = null
  let pending: { resolve: () => void; reject: (e: unknown) => void } | null = null
  let fullDone = false
  let thumbDone = false
  let touched = false // 저장소에 무언가 보낸 적이 있다(취소 때 지울 것이 있다)
  let uploadedAt = 0
  // 실행 한 번. stop이 서면 다음 단계 앞에서 멈춘다(실행마다 따로 둔다).
  interface Run {
    stop: boolean
    done: Promise<void>
  }
  let current: Run | null = null
  // 중단 뒤 저장소 이어받기 취소가 끝나는 신호. 새 실행은 이 뒤에 시작한다.
  let aborting: Promise<void> | null = null

  function checkStop(r: Run): void {
    if (r.stop) throw new PhotoError('aborted', true)
  }

  // 요청에 실을 토큰. 사진을 고른 계정의 세션이 아니면 null이다(앱이 계정 변경을 알기 전에도 SDK의 세션은 바뀌어 있을 수 있다).
  // 세션을 못 읽으면(토큰 갱신 실패 따위) 연결 오류로 두어 다시 시도할 수 있게 한다.
  // SDK가 보낼 때 꺼내게 두면 확인한 뒤 바뀐 계정의 토큰이 실릴 수 있어, 확인한 그 세션의 토큰을 직접 싣는다.
  async function ownerAuth(): Promise<string | null> {
    const { data } = await supabase.auth.getSession()
    if (!data.session) throw new PhotoError('network', true)
    if (data.session.user.id !== args.userId) return null
    return `Bearer ${data.session.access_token}`
  }

  // 다른 계정의 세션이 됐으면 중단으로 본다. 큰 그림은 조각마다(onBeforeRequest), 나머지는 요청 전에 부른다.
  async function checkOwner(r: Run): Promise<string> {
    const auth = await ownerAuth()
    if (auth === null) r.stop = true
    checkStop(r)
    return auth ?? ''
  }

  async function removeOwn(): Promise<void> {
    const auth = await ownerAuth().catch(() => null)
    if (auth !== null) await removeFiles(args.tenantId, args.consultId, id, auth)
  }

  // 403·413·415는 최종이다: 파일을 지우고 다시 시도하지 않는다. 그 밖(401·408·423·429·5xx·연결 끊김)은 다시 시도한다.
  async function failFile(status: number | undefined): Promise<never> {
    if (status === 403 || status === 413 || status === 415) {
      await removeOwn()
      throw new PhotoError(status === 403 ? 'forbidden' : 'unsupported_image', false)
    }
    throw new PhotoError('network', true)
  }

  // TUS 한 번의 결과를 Promise로 기다린다
  function sendFull(): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      pending = { resolve, reject }
      if (!tus) {
        tus = new Upload(args.full, {
          endpoint: `${import.meta.env.VITE_SUPABASE_URL}/storage/v1/upload/resumable`,
          chunkSize: CHUNK_SIZE,
          retryDelays: RETRY_DELAYS,
          uploadDataDuringCreation: true,
          storeFingerprintForResuming: false,
          metadata: { bucketName: BUCKET, objectName: photoPath(args.tenantId, args.consultId, id), contentType: 'image/jpeg' },
          // 긴 재시도 중에 로그인 토큰이 바뀌어도 요청 직전의 토큰을 쓴다
          onBeforeRequest: async (req) => {
            const run = current
            const auth = await ownerAuth()
            if (auth === null && run) run.stop = true
            // 진행 중인 실행이 없거나(취소가 끝난 뒤 늦게 불림) 그 사이 중단됐으면 보내지 않는다
            if (auth === null || !run || run.stop) throw new PhotoError('aborted', true)
            req.setHeader('authorization', auth)
          },
          onProgress: (sent, total) => args.onProgress(total > 0 ? Math.floor((sent * 100) / total) : 0),
          onSuccess: () => pending?.resolve(),
          onError: (e) => pending?.reject(e),
          // 이미 있는 파일(409)과 최종 상태는 기다리지 않고 바로 알린다. 그 밖의 판정은 라이브러리 기본과 같다(4xx는 423 제외 재시도 안 함, 오프라인이면 재시도 안 함).
          onShouldRetry: (e) => {
            const status = tusStatus(e) ?? 0
            if (!current || current.stop) return false
            if ([403, 409, 413, 415].includes(status)) return false
            const online = typeof navigator === 'undefined' || navigator.onLine !== false
            return (status < 400 || status >= 500 || status === 423) && online
          },
        })
      }
      tus.start()
    })
  }

  async function uploadFull(r: Run): Promise<void> {
    try {
      await sendFull()
    } catch (e) {
      if (e instanceof PhotoError) throw e
      await checkOwner(r)
      const status = tusStatus(e)
      if (status === 409) return // 이미 있는 파일
      await failFile(status)
    }
  }

  async function uploadThumb(auth: string): Promise<void> {
    const { error } = await supabase.storage
      .from(BUCKET)
      .upload(photoPath(args.tenantId, args.consultId, id, true), args.thumb, { contentType: 'image/jpeg', upsert: false, headers: { Authorization: auth } })
      .catch((e: unknown) => ({ error: e }))
    if (!error) return
    const status = Number(storageCode(error))
    if (status === 409) return // 이미 있는 파일
    await failFile(status)
  }

  // 조회가 실패하면 있는지 알 수 없으므로 다시 시도하게 한다
  async function rowExists(auth: string): Promise<boolean> {
    try {
      const { data, error } = await supabase.from('consult_photos').select('id').eq('id', id).setHeader('Authorization', auth)
      if (error) throw error
      return (data ?? []).length > 0
    } catch {
      throw new PhotoError('internal', true)
    }
  }

  // 오래된 파일은 버리고 새 경로로 다시 올린다. 같은 경로를 다시 쓰면 파기(pnpm purge)가 앞서 뽑은 목록에 걸릴 수 있다.
  // 응답을 잃은 넣기가 이미 들어갔으면 false(새로 올리지 않는다).
  // 기다리는 사이 로그아웃으로 중단됐으면 다음 계정의 세션으로 지우거나 올리지 않는다.
  async function resetFiles(r: Run): Promise<boolean> {
    if (await rowExists(await checkOwner(r))) return false
    await removeFiles(args.tenantId, args.consultId, id, await checkOwner(r))
    id = crypto.randomUUID()
    fullDone = false
    thumbDone = false
    tus = null
    await checkOwner(r)
    return true
  }

  async function insertRow(r: Run): Promise<void> {
    const auth = await checkOwner(r)
    const error = await supabase
      .from('consult_photos')
      .insert({ id, consult_id: args.consultId, width: args.width, height: args.height, ...(args.serviceId && { service_id: args.serviceId }) })
      .setHeader('Authorization', auth)
      .then(
        (r) => r.error,
        (e: unknown) => e as { code?: string; message?: string },
      )
    if (!error || error.code === '23505') return // 이미 있는 행
    if (error.message === 'photo_file_stale') {
      if (!(await resetFiles(r))) return
      throw new PhotoError('network', true)
    }
    const mapped = dbError(error)
    if (mapped.retryable) throw mapped
    // 최종 오류여도 행이 이미 있을 수 있다(응답을 잃은 첫 넣기가 들어간 경우). 있으면 성공이고 파일을 지우지 않는다.
    if (await rowExists(auth)) return
    await removeFiles(args.tenantId, args.consultId, id, auth)
    throw mapped
  }

  // 끝난 단계는 건너뛰고, 단계마다 중단 표시를 본다
  async function steps(r: Run): Promise<void> {
    checkStop(r)
    if (fullDone && Date.now() - uploadedAt > FILE_KEEP_MS && !(await resetFiles(r))) return
    if (!fullDone) {
      touched = true
      await uploadFull(r)
      fullDone = true
      uploadedAt = Date.now()
    }
    if (!thumbDone) {
      await uploadThumb(await checkOwner(r))
      thumbDone = true
    }
    await insertRow(r)
  }

  async function abort(): Promise<void> {
    if (current) current.stop = true
    // 대기 중인 요청은 저장소 취소 결과와 상관없이 먼저 푼다
    pending?.reject(new PhotoError('aborted', true))
    aborting = Promise.resolve()
      .then(() => tus?.abort(false))
      .then(
        () => undefined,
        () => undefined,
      )
    await aborting
  }

  return {
    abort,
    // 끊을 수 없는 작은 그림 올리기가 지우기 뒤에 도착하지 않게, 도는 실행이 끝난 다음에 지운다.
    // 그 사이 행이 들어갔다면 지우기 정책(행 없는 파일만)이 막으므로 사진은 깨지지 않는다.
    async discard() {
      const running = current?.done.catch(() => undefined)
      await abort()
      await running
      if (touched) await removeOwn()
    },
    // 도는 중에 다시 부르면 같은 실행을 기다린다. 중단된 실행이 끝나고 저장소 취소도 끝난 뒤에 새 실행을 한다(두 체인이 동시에 돌지 않게).
    start() {
      if (current && !current.stop) return current.done
      const before: Promise<unknown>[] = []
      if (current) before.push(current.done.catch(() => undefined))
      if (aborting) before.push(aborting)
      const r: Run = { stop: false, done: Promise.resolve() }
      current = r // 첫 요청(onBeforeRequest)보다 먼저 둔다
      const body = before.length ? Promise.all(before).then(() => steps(r)) : steps(r)
      r.done = body.finally(() => {
        if (current === r) current = null
      })
      return r.done
    },
  }
}

// 날짜는 최신 먼저, 날짜 안은 올린 순. 메모는 같은 날짜에 붙는다.
export function groupByDay(photos: Photo[], notes: DayNote[]): DayGroup[] {
  const days = [...new Set(photos.map((p) => p.day))].sort().reverse()
  return days.map((day) => ({
    day,
    note: notes.find((n) => n.day === day) ?? null,
    photos: photos
      .filter((p) => p.day === day)
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
  }))
}

// 상담 한 건의 사진과 날짜 메모
export async function listPhotos(consultId: string): Promise<{ photos: Photo[]; notes: DayNote[] }> {
  const [photos, notes] = await Promise.all([
    supabase.from('consult_photos').select('id, day, width, height, created_by, created_at, service_id').eq('consult_id', consultId).order('created_at'),
    supabase.from('consult_photo_notes').select('day, memo, version').eq('consult_id', consultId),
  ])
  if (photos.error) throw dbError(photos.error)
  if (notes.error) throw dbError(notes.error)
  const photoRows = (photos.data ?? []) as { id: string; day: string; width: number; height: number; created_by: string; created_at: string; service_id?: string | null }[]
  const noteRows = (notes.data ?? []) as { day: string; memo: string; version: number }[]
  return {
    photos: photoRows.map((r) => ({ id: r.id, day: r.day, width: r.width, height: r.height, createdBy: r.created_by, createdAt: r.created_at, ...(r.service_id && { serviceId: r.service_id }) })),
    notes: noteRows.map((r) => ({ day: r.day, memo: r.memo, version: r.version })),
  }
}

// 사진 지우기: 행을 먼저 지우고(0행이면 권한 없음), 그다음 파일 두 개를 지운다
export async function deletePhoto(tenantId: string, consultId: string, id: string): Promise<void> {
  const { data, error } = await supabase.from('consult_photos').delete().eq('tenant_id', tenantId).eq('id', id).select('id')
  if (error) throw dbError(error)
  if (!data || data.length === 0) throw new PhotoError('forbidden', false)
  await removeFiles(tenantId, consultId, id)
}

// 메모 저장. 이전 메모가 없으면 넣고, 있으면 버전을 맞춰 고치거나(빈 글이면 지운다).
export async function saveDayNote(consultId: string, day: string, memo: string, prev: DayNote | null): Promise<'ok' | 'conflict'> {
  const text = memo.trim()
  if (prev === null && text === '') return 'ok'

  const table = supabase.from('consult_photo_notes')
  let query
  if (prev === null) query = table.insert({ consult_id: consultId, day, memo: text }).select('day')
  else if (text === '') query = table.delete().eq('consult_id', consultId).eq('day', day).eq('version', prev.version).select('day')
  else query = table.update({ memo: text }).eq('consult_id', consultId).eq('day', day).eq('version', prev.version).select('day')

  const { data, error } = await query
  if (error?.code === '23505' || error?.message === 'conflict') return 'conflict'
  if (error) throw dbError(error)
  return data && data.length > 0 ? 'ok' : 'conflict'
}

// 저장소 파일의 서명 주소(3600초). 이름은 경로, 값은 주소.
export async function signedUrls(paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  if (paths.length === 0) return out
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrls(paths, URL_TTL)
  if (error) throw new PhotoError('network', true)
  for (const item of (data ?? []) as { path: string; signedUrl?: string }[]) {
    if (item.signedUrl) out.set(item.path, item.signedUrl)
  }
  return out
}
