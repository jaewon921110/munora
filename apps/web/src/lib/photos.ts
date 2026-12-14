import { Upload } from 'tus-js-client'
import { supabase } from './supabase'

// 현장 사진 저장소·표 호출. 올리기는 브라우저가 저장소에 직접 보내고, 행 넣기가 마지막이다. 권한은 RLS와 저장소 정책이 막는다.

export const BUCKET = 'consult-photos'
const CHUNK_SIZE = 6291456 // 6MB 고정 조각(TUS 이어받기 실측 기준)
const RETRY_DELAYS = [0, 3000, 5000, 10000, 20000]
const URL_TTL = 3600

export interface Photo { id: string; day: string; width: number; height: number; createdBy: string; createdAt: string }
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
  tenantId: string
  consultId: string
  id: string
  full: Blob
  thumb: Blob
  width: number
  height: number
  onProgress: (percent: number) => void
}
export interface UploadHandle {
  start(): Promise<void> // 다시 부르면 이어 올린다
  abort(): Promise<void>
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
  if (error.code === '42501') return new PhotoError('forbidden', false)
  if (error.code === undefined) return new PhotoError('network', true)
  return new PhotoError('internal', false)
}

// 저장소 오류의 statusCode("409", "403" 같은 문자열)
function storageCode(error: unknown): string {
  return String((error as { statusCode?: unknown }).statusCode)
}

// 사진 파일 두 개를 지운다. 올린 본인은 행 없는 파일을 지울 수 있다. 실패는 무시한다.
async function removeFiles(tenantId: string, consultId: string, id: string): Promise<void> {
  try {
    await supabase.storage.from(BUCKET).remove([photoPath(tenantId, consultId, id), photoPath(tenantId, consultId, id, true)])
  } catch {
    // 지우지 못한 파일은 올린 본인이 나중에 다시 지울 수 있다
  }
}

// 사진 한 장을 올린다: 큰 그림(TUS) → 작은 그림 → 행. 끝난 단계는 다시 시도할 때 건너뛴다.
export function createPhotoUpload(args: UploadArgs): UploadHandle {
  const fullPath = photoPath(args.tenantId, args.consultId, args.id)
  let tus: Upload | null = null
  let pending: { resolve: () => void; reject: (e: unknown) => void } | null = null
  let fullDone = false
  let thumbDone = false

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
          metadata: { bucketName: BUCKET, objectName: fullPath, contentType: 'image/jpeg' },
          // 긴 재시도 중에 로그인 토큰이 바뀌어도 요청 직전의 토큰을 쓴다
          onBeforeRequest: async (req) => {
            const { data } = await supabase.auth.getSession()
            req.setHeader('authorization', `Bearer ${data.session?.access_token ?? ''}`)
          },
          onProgress: (sent, total) => args.onProgress(total > 0 ? Math.floor((sent * 100) / total) : 0),
          onSuccess: () => pending?.resolve(),
          onError: (e) => pending?.reject(e),
        })
      }
      tus.start()
    })
  }

  async function uploadFull(): Promise<void> {
    try {
      await sendFull()
    } catch (e) {
      if (e instanceof PhotoError) throw e
      const status = tusStatus(e)
      if (status === 409) return // 이미 있는 파일
      if (status === 403) {
        await removeFiles(args.tenantId, args.consultId, args.id)
        throw new PhotoError('forbidden', false)
      }
      throw new PhotoError('network', true)
    }
  }

  async function uploadThumb(): Promise<void> {
    const { error } = await supabase.storage
      .from(BUCKET)
      .upload(photoPath(args.tenantId, args.consultId, args.id, true), args.thumb, { contentType: 'image/jpeg', upsert: false })
      .catch((e: unknown) => ({ error: e }))
    if (!error) return
    const code = storageCode(error)
    if (code === '409') return // 이미 있는 파일
    if (code === '403') {
      await removeFiles(args.tenantId, args.consultId, args.id)
      throw new PhotoError('forbidden', false)
    }
    throw new PhotoError('network', true)
  }

  async function insertRow(): Promise<void> {
    const error = await supabase
      .from('consult_photos')
      .insert({ id: args.id, consult_id: args.consultId, width: args.width, height: args.height })
      .then(
        (r) => r.error,
        (e: unknown) => e as { code?: string; message?: string },
      )
    if (!error || error.code === '23505') return // 이미 있는 행
    const mapped = dbError(error)
    // 행이 들어가지 못했으니 올린 파일을 지운다. 재시도할 수 있는 오류는 파일을 남긴다.
    if (!mapped.retryable) await removeFiles(args.tenantId, args.consultId, args.id)
    throw mapped
  }

  return {
    async start() {
      if (!fullDone) {
        await uploadFull()
        fullDone = true
      }
      if (!thumbDone) {
        await uploadThumb()
        thumbDone = true
      }
      await insertRow()
    },
    async abort() {
      await tus?.abort(false)
      pending?.reject(new PhotoError('aborted', true))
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
    supabase.from('consult_photos').select('id, day, width, height, created_by, created_at').eq('consult_id', consultId).order('created_at'),
    supabase.from('consult_photo_notes').select('day, memo, version').eq('consult_id', consultId),
  ])
  if (photos.error) throw dbError(photos.error)
  if (notes.error) throw dbError(notes.error)
  const photoRows = (photos.data ?? []) as { id: string; day: string; width: number; height: number; created_by: string; created_at: string }[]
  const noteRows = (notes.data ?? []) as { day: string; memo: string; version: number }[]
  return {
    photos: photoRows.map((r) => ({ id: r.id, day: r.day, width: r.width, height: r.height, createdBy: r.created_by, createdAt: r.created_at })),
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
